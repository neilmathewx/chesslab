export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const q = req.method === 'POST' ? (req.body || {}) : (req.query || {});
  const fen = String(q.fen || 'rnbqkbnr/pppppppp/8/8/8/8/PPPPPPPP/RNBQKBNR w KQkq - 0 1').trim();
  const db = String(q.db || 'masters').toLowerCase() === 'club' ? 'lichess' : 'masters';

  try {
    const url = `https://explorer.lichess.ovh/${db}?fen=${encodeURIComponent(fen)}&moves=8`;
    const r = await fetch(url, {
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'chesslab-studio (https://chesslab-studio.vercel.app)'
      }
    });
    if (!r.ok) {
      return res.status(502).json({ error: 'Opening explorer is temporarily unavailable.' });
    }
    const data = await r.json();
    const moves = (data.moves || []).map(m => {
      const total = (m.white || 0) + (m.draws || 0) + (m.black || 0);
      return {
        san: m.san,
        uci: m.uci,
        games: total,
        whitePct: total ? Math.round((m.white / total) * 100) : 0,
        drawPct: total ? Math.round((m.draws / total) * 100) : 0,
        blackPct: total ? Math.round((m.black / total) * 100) : 0
      };
    });
    return res.status(200).json({
      opening: data.opening || null,
      moves
    });
  } catch {
    return res.status(500).json({ error: 'Could not reach opening database.' });
  }
}
