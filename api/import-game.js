// Vercel Serverless Function: POST /api/import-game
// Imports public Lichess game PGNs and Chess.com live/daily games (decoding TCN moveList).

const TCN_CHARS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789!?{~}(^)[_]@#$,./&-*++=';
const TCN_PROMO = 'qnrbkp';

function decodeChesscomTcn(moveList) {
  const moves = [];
  const files = 'abcdefgh';
  const s = String(moveList || '');
  for (let i = 0; i < s.length - 1; i += 2) {
    const o = TCN_CHARS.indexOf(s[i]);
    let p = TCN_CHARS.indexOf(s[i + 1]);
    if (o < 0 || p < 0) continue;
    let promo = null;
    if (p > 63) {
      promo = TCN_PROMO[Math.floor((p - 64) / 3)];
      p = o + (o < 16 ? -8 : 8) + ((p - 1) % 3) - 1;
    }
    const ff = o % 8, fr = Math.floor(o / 8);
    const tf = p % 8, tr = Math.floor(p / 8);
    if (ff < 0 || ff > 7 || fr < 0 || fr > 7 || tf < 0 || tf > 7 || tr < 0 || tr > 7) continue;
    const mv = { from: files[ff] + (fr + 1), to: files[tf] + (tr + 1) };
    if (promo) mv.promotion = promo;
    moves.push(mv);
  }
  return moves;
}

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body) : req.body || {};
    const rawUrl = String(body.url || '').trim();
    if (!rawUrl) {
      return res.status(400).json({ error: 'Please paste a Lichess or Chess.com game link.' });
    }

    let parsed;
    try {
      parsed = new URL(rawUrl);
    } catch {
      return res.status(400).json({ error: 'That link is not a valid URL.' });
    }

    const host = parsed.hostname.toLowerCase();
    const path = parsed.pathname || '';

    if (host.endsWith('lichess.org')) {
      const m = path.match(/^\/([a-zA-Z0-9]{8,12})(?:\/|$)/);
      if (!m) return res.status(400).json({ error: 'Could not find a Lichess game ID in that link.' });
      const gid = m[1].slice(0, 8);
      const r = await fetch(`https://lichess.org/game/export/${gid}?evals=false&clocks=false`, {
        headers: { 'User-Agent': 'chesslab/1.0', Accept: 'application/x-chess-pgn' },
      });
      if (!r.ok) return res.status(r.status).json({ error: `Lichess returned HTTP ${r.status}.` });
      const pgn = (await r.text()).trim();
      if (!pgn) throw new Error('Lichess returned an empty PGN.');
      return res.status(200).json({ source: 'lichess', title: `Lichess Game #${gid}`, pgn, url: rawUrl });
    }

    if (host.endsWith('chess.com')) {
      const gm = path.match(/^\/(?:analysis\/)?(?:game\/(?:(live|daily)\/)?|(live|daily)\/game\/)(\d+)/i);
      if (!gm) {
        return res.status(400).json({ error: 'Use a Chess.com game link like chess.com/game/<id> or paste the PGN.' });
      }
      const modeHint = (gm[1] || gm[2] || '').toLowerCase();
      const modes = modeHint ? [modeHint] : ['live', 'daily'];
      const gid = gm[3];
      let data = null;
      for (const mode of modes) {
        const r = await fetch(`https://www.chess.com/callback/${mode}/game/${gid}`, {
          headers: { 'User-Agent': 'chesslab/1.0', Accept: 'application/json' },
        });
        if (r.ok) {
          const parsedData = await r.json();
          if (parsedData?.game && (parsedData.game.pgn || parsedData.game.moveList)) {
            data = parsedData;
            break;
          }
        }
      }
      if (!data) {
        return res.status(422).json({
          error: 'Could not fetch this Chess.com game link automatically. Pick it from your connected account or paste the PGN.',
        });
      }
      const g = data.game || {};
      const headers = g.pgnHeaders || {};
      const w = headers.White || 'White';
      const b = headers.Black || 'Black';
      if (g.pgn) {
        return res.status(200).json({ source: 'chess.com', title: `${w} vs ${b}`, pgn: g.pgn, url: rawUrl });
      }
      if (g.moveList) {
        const uciMoves = decodeChesscomTcn(g.moveList);
        if (uciMoves.length) {
          return res.status(200).json({
            source: 'chess.com',
            title: `${w} vs ${b}`,
            uciMoves,
            initialFen: headers.FEN || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1',
            url: rawUrl,
          });
        }
      }
      return res.status(422).json({ error: 'No playable moves found in that Chess.com game.' });
    }

    return res.status(400).json({ error: 'Paste a Lichess game link or a Chess.com game link.' });
  } catch (err) {
    return res.status(500).json({ error: `Game import error: ${String(err?.message || err).slice(0, 250)}` });
  }
}
