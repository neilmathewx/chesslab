const UA = 'chatranj/1.0 (+https://chatranj.vercel.app)';
const HDRS = { 'Accept': 'application/json', 'User-Agent': UA };

export default async function handler(req, res) {
  const action = String(req.query?.action || 'profile').toLowerCase();
  const username = String(req.query?.username || '').trim().toLowerCase();
  if (!username || !/^[a-z0-9_-]{2,40}$/.test(username)) {
    return res.status(400).json({ error: 'Invalid Chess.com username.' });
  }

  try {
    if (action === 'profile') {
      const [pRes, sRes] = await Promise.all([
        fetch(`https://api.chess.com/pub/player/${encodeURIComponent(username)}`, { headers: HDRS }),
        fetch(`https://api.chess.com/pub/player/${encodeURIComponent(username)}/stats`, { headers: HDRS })
      ]);
      if (pRes.status === 404) {
        return res.status(404).json({ error: 'Could not find that Chess.com username.' });
      }
      if (!pRes.ok) {
        return res.status(pRes.status).json({ error: `Chess.com returned HTTP ${pRes.status}.` });
      }
      const profile = await pRes.json();
      const stats = sRes.ok ? await sRes.json() : {};
      res.setHeader('Cache-Control', 's-maxage=120, stale-while-revalidate=600');
      return res.status(200).json({ profile, stats });
    }

    if (action === 'games') {
      const cap = Math.max(1, Math.min(100, parseInt(req.query?.limit, 10) || 12));
      const aRes = await fetch(`https://api.chess.com/pub/player/${encodeURIComponent(username)}/games/archives`, { headers: HDRS });
      if (!aRes.ok) {
        return res.status(aRes.status).json({ error: 'Could not fetch Chess.com games for that username.' });
      }
      const aData = await aRes.json();
      const archives = Array.isArray(aData.archives) ? aData.archives : [];
      const games = [];
      const batchSize = cap <= 20 ? 1 : 3;

      for (let end = archives.length - 1; end >= 0 && games.length < cap; end -= batchSize) {
        const start = Math.max(0, end - batchSize + 1);
        const urls = [];
        for (let i = end; i >= start; i--) urls.push(archives[i]);
        const results = await Promise.all(
          urls.map(u => fetch(u, { headers: HDRS }).then(r => (r.ok ? r.json() : null)).catch(() => null))
        );
        for (const gd of results) {
          const list = Array.isArray(gd?.games) ? gd.games.slice().reverse() : [];
          for (const g of list) {
            if (games.length >= cap) break;
            games.push(g);
          }
        }
      }

      res.setHeader('Cache-Control', 's-maxage=60, stale-while-revalidate=300');
      return res.status(200).json({ games });
    }

    return res.status(400).json({ error: 'Unsupported action.' });
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Could not reach Chess.com right now.' });
  }
}
