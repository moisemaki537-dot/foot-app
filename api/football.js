const cache = new Map();
const CACHE_TTL_MS = 300_000; // 5 minutes

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  const rawUrl = req.query?.url;
  if (!rawUrl || typeof rawUrl !== 'string') {
    return res.status(400).json({ error: 'Missing or invalid url parameter' });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return res.status(400).json({ error: 'Malformed url' });
  }

  // Empêche le SSRF en n'autorisant que HTTPS (et optionnellement un domaine précis)
  if (parsedUrl.protocol !== 'https:') {
    return res.status(400).json({ error: 'Only HTTPS URLs are allowed' });
  }

  const cacheKey = parsedUrl.toString();
  const now = Date.now();
  const cached = cache.get(cacheKey);

  if (cached && now - cached.time < CACHE_TTL_MS) {
    return res.status(200).json(cached.data);
  }

  if (!process.env.API_KEY) {
    return res.status(500).json({ error: 'API_KEY is not configured' });
  }

  try {
    const response = await fetch(cacheKey, {
      headers: {
        'x-apisports-key': process.env.API_KEY,
      },
    });

    const data = await response.json().catch(() => null);

    if (!response.ok) {
      return res.status(response.status).json(
        data ?? { error: `Upstream request failed with status ${response.status}` }
      );
    }

    // Évite de mettre en cache si la réponse n'est pas un JSON valide
    if (data !== null) {
      cache.set(cacheKey, { time: now, data });
    }

    return res.status(200).json(data);
  } catch (err) {
    console.error('Proxy fetch error:', err);
    return res.status(502).json({ error: 'Failed to fetch upstream resource' });
  }
}
