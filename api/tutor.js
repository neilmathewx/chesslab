// Vercel Serverless Function: POST /api/tutor
// Proxies requests to Google Gemini Free Tier while keeping GEMINI_API_KEY secret.

const RATE_LIMIT_MAX = 20;
const RATE_LIMIT_WINDOW_MS = 60_000;
const buckets = new Map();

function checkRateLimit(ip) {
  const now = Date.now();
  const list = (buckets.get(ip) || []).filter((t) => now - t < RATE_LIMIT_WINDOW_MS);
  if (list.length >= RATE_LIMIT_MAX) {
    buckets.set(ip, list);
    return false;
  }
  list.push(now);
  buckets.set(ip, list);
  return true;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const ip =
    String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() ||
    req.socket?.remoteAddress ||
    'unknown';

  if (!checkRateLimit(ip)) {
    return res.status(429).json({ error: 'Rate limit reached. Please wait a moment.', fallback: true });
  }

  const apiKey = (process.env.GEMINI_API_KEY || '').trim();
  const model = (process.env.GEMINI_MODEL || 'gemini-2.5-flash').trim();
  if (!apiKey) {
    return res.status(503).json({ error: 'GEMINI_API_KEY is not configured.', fallback: true });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const message = String(body.message || '').trim().slice(0, 3000);
    if (!message) {
      return res.status(400).json({ error: 'A message is required.' });
    }

    const puzzle = body.puzzle || {};
    const history = Array.isArray(body.history) ? body.history : [];
    const currentFen = String(body.currentFen || 'not supplied').slice(0, 300);
    const engineAnalysis = String(body.engineAnalysis || 'not available').slice(0, 5000);
    const boardSummary = String(body.boardSummary || '').slice(0, 1500);
    const rawLevel = String(body.skillLevel || 'club').toLowerCase();
    const skillLevel = ['beginner', 'club', 'advanced'].includes(rawLevel) ? rawLevel : 'club';

    const levelGuidance = {
      beginner:
        'Explain in warm, plain English with minimal jargon. Focus on piece safety, hanging pieces, checks, captures, and basic mates.',
      club:
        'Balance clear strategic ideas with plain-language tactical motifs (fork, pin, skewer, deflection, back rank).',
      advanced:
        'Be sharp and concrete. Prioritize candidate moves, prophylaxis, imbalances, and forcing ideas.',
    }[skillLevel];

    const priorHints = history.filter(
      (item) =>
        item &&
        item.role === 'user' &&
        /\b(hint|clue|nudge)\b/i.test(String(item.content || ''))
    ).length;

    const systemPrompt =
      "You are chesslab's warm, conversational chess coach chatting across the board. Teach the idea first, never just dump a move list. " +
      `Student level: ${skillLevel.toUpperCase()}. ${levelGuidance} ` +
      'Treat CURRENT BOARD FEN as the single source of truth; the starting puzzle FEN is background context only. ' +
      'Use ONLY the supplied Stockfish analysis for your understanding — never invent tactics or threats. ' +
      'CRITICAL NO-NOTATION RULE: Do NOT use algebraic move notation (like Qh8+, Nxg6, Rf8, e4) when giving hints, discussing threats, or answering general questions. ' +
      'Instead, speak in natural chess terms: talk about specific pieces (your queen, the bishop, the back-rank rook), king safety, checking options, captures, pins, escape squares, and threats. ' +
      'Only show exact move notation if the user explicitly asks for the exact move or full solution. ' +
      'When a puzzle solution PGN is provided, keep it strictly secret unless the user explicitly asks for the solution. ' +
      `PROGRESSIVE HINT RULE (user has asked for ${priorHints} hint(s) earlier in this chat): ` +
      'On Hint 1, name only the broad tactical theme or threat (zero piece names, zero notation). ' +
      'On Hint 2, point to the piece or area of the board that creates the threat or check — still NO algebraic notation. ' +
      'Keep replies warm and concise: 2–4 natural sentences (under ~90 words), no filler intros or robotic formatting.';

    const contents = [];
    for (const item of history.slice(-10)) {
      if (!item || !['user', 'assistant'].includes(item.role)) continue;
      const text = String(item.content || '').trim().slice(0, 3000);
      if (!text) continue;
      contents.push({
        role: item.role === 'assistant' ? 'model' : 'user',
        parts: [{ text }],
      });
    }

    const expectedLine = puzzle.expectedMove
      ? `EXPECTED PUZZLE SOLUTION MOVE (AUTHORITATIVE — never contradict this move or recommend a wrong move): ${String(puzzle.expectedMove).slice(0, 20)}\n`
      : '';
    const wrongLine = puzzle.lastMoveWrong
      ? `NOTE: The student JUST PLAYED A WRONG MOVE${puzzle.wrongMove ? ` (${String(puzzle.wrongMove).slice(0, 20)})` : ''}. Never call that move good or best — tell them to undo it and guide them toward the expected puzzle solution move above (without naming the move unless explicitly asked).\n`
      : '';
    const contextText =
      `Puzzle title: ${String(puzzle.title || 'general analysis').slice(0, 200)}\n` +
      `Starting/Solve FEN: ${String(puzzle.fen || 'not supplied').slice(0, 300)}\n` +
      expectedLine +
      wrongLine +
      `Solution PGN (keep secret unless explicitly asked): ${String(puzzle.pgn || '').slice(0, 3000)}\n` +
      `CURRENT BOARD FEN: ${currentFen}\n` +
      `Board facts:\n${boardSummary || 'not available'}\n` +
      `Stockfish analysis (SAN):\n${engineAnalysis}\n\n` +
      `User's question: ${message}`;

    contents.push({ role: 'user', parts: [{ text: contextText }] });

    const apiRes = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': apiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents,
          generationConfig: {
            temperature: 0.35,
            maxOutputTokens: 240,
          },
        }),
      }
    );

    if (!apiRes.ok) {
      return res.status(apiRes.status).json({ error: `Gemini HTTP ${apiRes.status}.`, fallback: true });
    }

    const data = await apiRes.json();
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const reply = parts.map((p) => String(p.text || '')).join('').trim();
    if (!reply) {
      return res.status(502).json({ error: 'Gemini returned an empty response.', fallback: true });
    }

    return res.status(200).json({ reply, provider: 'gemini' });
  } catch (err) {
    return res.status(500).json({ error: `Tutor error: ${String(err?.message || err).slice(0, 200)}`, fallback: true });
  }
}
