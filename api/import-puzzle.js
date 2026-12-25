// Vercel Serverless Function: POST /api/import-puzzle
// Imports public Chess.com daily/problem links and Lichess puzzle links.

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const rawUrl = String(body.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ error: 'Please paste a puzzle link.' });
    }

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ error: 'That link is not a valid URL.' });
    }

    if (!['http:', 'https:'].includes(parsed.protocol)) {
      return res.status(400).json({ error: 'That link is not a valid URL.' });
    }

    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname || '';

    if (host.endsWith('chess.com')) {
      if (/^\/(?:puzzle|daily-chess-puzzle)(?:\/|$)/i.test(path)) {
        const apiUrl = path.toLowerCase().includes('random')
          ? 'https://api.chess.com/pub/puzzle/random'
          : 'https://api.chess.com/pub/puzzle';
        const r = await fetch(apiUrl, { headers: { 'User-Agent': 'chesslab/1.0', Accept: 'application/json' } });
        if (!r.ok) return res.status(r.status).json({ error: `Chess.com returned HTTP ${r.status}.` });
        const data = await r.json();
        if (!data.fen) throw new Error('Chess.com did not return a puzzle FEN.');
        return res.status(200).json({
          source: 'chess.com',
          title: data.title || 'Chess.com Daily Puzzle',
          fen: data.fen,
          pgn: data.pgn || '',
          url: data.url || rawUrl,
        });
      }

      const pm = path.match(/^\/puzzles\/problem\/(\d+)/i);
      if (pm) {
        const probId = pm[1];
        const pageUrl = `https://www.chess.com/puzzles/problem/${probId}`;
        const r = await fetch(pageUrl, { headers: { 'User-Agent': 'chesslab/1.0' } });
        if (!r.ok) {
          return res.status(422).json({
            error: `Could not reach Chess.com problem #${probId}. Please paste its FEN below.`,
          });
        }
        const html = await r.text();
        const jm = html.match(/puzzle:\s*(\{.*?\})\s*[,\n]/);
        if (!jm) {
          return res.status(422).json({
            error: `Could not find puzzle data on Chess.com problem #${probId}. Please paste its FEN below.`,
          });
        }
        const pdata = JSON.parse(jm[1]);
        let initialFen = String(pdata.initialFen || '').replace(/\\\//g, '/');
        if (!initialFen) throw new Error('Missing initialFen.');
        const colorOfUser = String(pdata.colorOfUser || '').toLowerCase();
        const userCode = colorOfUser === 'black' ? 'b' : colorOfUser === 'white' ? 'w' : '';
        if (userCode) {
          const parts = initialFen.split(' ');
          if (parts.length >= 2 && (parts[1] === 'w' || parts[1] === 'b') && parts[1] !== userCode) {
            parts[1] = userCode;
            initialFen = parts.join(' ');
          }
        }
        const rating = pdata.rating;
        return res.status(200).json({
          source: 'chess.com-problem',
          title: `Chess.com Puzzle #${probId}` + (rating ? ` (Rating ${rating})` : ''),
          fen: initialFen,
          pgn: '',
          userColor: userCode,
          rating,
          url: pageUrl,
        });
      }

      return res.status(422).json({
        error: 'Supported: chess.com/puzzle, chess.com/puzzles/problem/<id>, and Lichess puzzle links.',
      });
    }

    if (host.endsWith('lichess.org')) {
      const m = path.match(/^\/(?:training|study|analysis)\/([a-zA-Z0-9]+)/i);
      if (!m) return res.status(400).json({ error: 'Could not find a Lichess puzzle ID in that link.' });
      const r = await fetch(`https://lichess.org/api/puzzle/${m[1]}`, {
        headers: { 'User-Agent': 'chesslab/1.0', Accept: 'application/json' },
      });
      if (!r.ok) return res.status(r.status).json({ error: `Lichess returned HTTP ${r.status}.` });
      const data = await r.json();
      const puzzleInfo = data.puzzle || {};
      return res.status(200).json({
        source: 'lichess',
        title: `Lichess Puzzle #${puzzleInfo.id || m[1]}`,
        pgn: data.game?.pgn || '',
        initialPly: puzzleInfo.initialPly || 0,
        solution: puzzleInfo.solution || [],
        url: rawUrl,
      });
    }

    return res.status(400).json({
      error: 'Paste a Chess.com puzzle link, a Lichess puzzle link, or a position FEN.',
    });
  } catch (err) {
    return res.status(500).json({ error: `Import error: ${String(err?.message || err).slice(0, 250)}` });
  }
}
