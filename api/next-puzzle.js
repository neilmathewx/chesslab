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
    'mate in 3+': 'mateIn3',
    'mating net': 'mate',
    'opposition': 'pawnEndgame',
    'pawn endgame': 'pawnEndgame',
    'promotion': 'promotion',
    'queen sacrifice': 'sacrifice',
    'sacrifice': 'sacrifice',
    "scholar's mate": 'mateIn1',
    'skewer': 'skewer',
    'smothered mate': 'smotheredMate',
    'back rank': 'backRankMate',
    'discovered attack': 'discoveredAttack',
    'trapped piece': 'trappedPiece',
    'under promotion': 'underPromotion',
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

  const candidates = [
    `https://lichess.org/api/puzzle/next?angle=${encodeURIComponent(angle)}&difficulty=${encodeURIComponent(lichessDiff)}`,
    `https://lichess.org/api/puzzle/next?angle=mix&difficulty=${encodeURIComponent(lichessDiff)}`,
    'https://lichess.org/api/puzzle/daily'
  ];

  for (const url of candidates) {
    try {
      const r = await fetch(url, {
        headers: {
          'Accept': 'application/json',
          'User-Agent': 'chesslab-studio (https://chesslab-studio.vercel.app)'
        }
      });
      if (!r.ok) continue;
      const data = await r.json();
      const puzzle = data.puzzle;
      const game = data.game;
      if (!puzzle || !game) continue;
      return res.status(200).json({
        id: puzzle.id,
        rating: puzzle.rating,
        themes: puzzle.themes || [],
        initialPly: puzzle.initialPly,
        solution: puzzle.solution || [],
        pgn: game.pgn || '',
        title: `Puzzle #${puzzle.id}`,
        url: ''
      });
    } catch {}
  }

  return res.status(502).json({ error: 'Could not load a new puzzle right now.' });
}
