export default async function handler(req, res) {
  try {
    const r = await fetch('https://api.chess.com/pub/puzzle', {
      headers: {
        'Accept': 'application/json',
        'User-Agent': 'chatranj/1.0 (+https://chatranj.vercel.app)'
      }
    });
    if (!r.ok) {
      return res.status(r.status).json({ error: `Upstream HTTP ${r.status}` });
    }
    const data = await r.json();
    res.setHeader('Cache-Control', 's-maxage=900, stale-while-revalidate=3600');
    return res.status(200).json(data);
  } catch (err) {
    return res.status(502).json({ error: err?.message || 'Could not fetch daily puzzle.' });
  }
}
