export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
  if (req.method === 'OPTIONS') return res.status(200).end();

  const q = req.method === 'POST' ? (req.body || {}) : (req.query || {});
  const angleMap = {
    'all': 'mix',
    'pin': 'pin',
    'fork': 'fork',
    'mate in 1': 'mateIn1',
    'mate in 2': 'mateIn2',
    'skewer': 'skewer',
    'smothered mate': 'smotheredMate',
    'back rank': 'backRankMate',
    'discovered attack': 'discoveredAttack',
    'sacrifice': 'sacrifice',
    'endgame': 'endgame'
  };
  const diffMap = {
    'all': 'normal',
    'beginner': 'easier',
    'club': 'normal',
    'advanced': 'harder',
    'master': 'hardest'
  };

  const topic = String(q.topic || 'all').toLowerCase();
  const difficulty = String(q.difficulty || 'all').toLowerCase();
  const angle = angleMap[topic] || 'mix';
  const lichessDiff = diffMap[difficulty] || 'normal';

  try {
    const url = `https://lichess.org/api/puzzle/next?angle=${encodeURIComponent(angle)}&difficulty=${encodeURIComponent(lichessDiff)}`;
    const r = await fetch(url, {
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'chesslab-studio (https://chesslab-studio.vercel.app)'
      }
    });
    if (!r.ok) {
      return res.status(502).json({ error: `Lichess puzzle stream returned ${r.status}` });
    }
    const data = await r.json();
    const puzzle = data.puzzle;
    const game = data.game;
    if (!puzzle || !game) {
      return res.status(502).json({ error: 'Unexpected response from Lichess puzzle API.' });
    }
    return res.status(200).json({
      id: puzzle.id,
      source: 'lichess',
      rating: puzzle.rating,
      themes: puzzle.themes || [],
      initialPly: puzzle.initialPly,
      solution: puzzle.solution || [],
      pgn: game.pgn || '',
      title: `Lichess #${puzzle.id} (${puzzle.rating})`,
      url: `https://lichess.org/training/${puzzle.id}`
    });
  } catch (err) {
    return res.status(500).json({ error: err?.message || 'Could not reach Lichess puzzle stream.' });
  }
}
