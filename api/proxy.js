// api/proxy.js - LE SEUL SERVEUR, POUR TOUT
const cache = new Map();
const MAX_CACHE_SIZE = 500;

// Liste blanche des chemins autorisés pour éviter le SSRF
const ALLOWED_PREFIXES = [
  'fixtures',
  'predictions',
  'standings',
  'lineups',
  'odds',
  'teams',
  'leagues',
  'players',
  'injuries',
  'transfers',
  'coaches',
  'venues',
  'timezone',
  'status'
];

function getCacheDuration(endpoint) {
  if (endpoint.includes('live=all')) return 60 * 1000;          // 60 sec
  if (endpoint.includes('odds')) return 15 * 60 * 1000;          // 15 min
  if (endpoint.includes('predictions')) return 3 * 60 * 60 * 1000; // 3h
  if (endpoint.includes('lineups')) return 6 * 60 * 60 * 1000;     // 6h
  if (endpoint.includes('standings')) return 12 * 60 * 60 * 1000;  // 12h
  return 5 * 60 * 1000;                                          // 5 min par défaut
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'GET') {
    return res.status(405).json({ error: 'Méthode non autorisée' });
  }

  const rawEndpoint = req.query.endpoint;
  if (!rawEndpoint || typeof rawEndpoint !== 'string') {
    return res.status(400).json({ error: 'Paramètre endpoint manquant ou invalide' });
  }

  // Nettoie les slashs initiaux et empêche la traversée de chemin / protocole
  const endpoint = rawEndpoint.replace(/^\/+/, '');
  const basePath = endpoint.split('?')[0].split('/')[0];

  if (endpoint.includes('..') || endpoint.includes('://') || !ALLOWED_PREFIXES.includes(basePath)) {
    return res.status(400).json({ error: 'Endpoint non autorisé' });
  }

  if (!process.env.CLE_API) {
    return res.status(500).json({ error: 'Clé API non configurée sur le serveur' });
  }

  const duree = getCacheDuration(endpoint);
  const cachedEntry = cache.get(endpoint);

  if (cachedEntry && Date.now() - cachedEntry.time < duree) {
    res.setHeader('X-Cache', 'HIT');
    return res.status(200).json(cachedEntry.data);
  }

  try {
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 8000); // Timeout de 8s

    const response = await fetch(`https://v3.football.api-sports.io/${endpoint}`, {
      headers: {
        'x-apisports-key': process.env.CLE_API,
      },
      signal: controller.signal,
    });

    clearTimeout(timeout);

    if (!response.ok) {
      return res.status(response.status).json({
        error: `Erreur API-Football (${response.status})`,
      });
    }

    const data = await response.json();

    // Évite de mettre en cache les erreurs de quota ou d'API
    const hasApiErrors =
      data &&
      typeof data.errors === 'object' &&
      !Array.isArray(data.errors) &&
      Object.keys(data.errors).length > 0;

    if (!hasApiErrors) {
      // Limite simple de la taille du cache pour éviter une fuite mémoire
      if (cache.size >= MAX_CACHE_SIZE) {
        const oldestKey = cache.keys().next().value;
        cache.delete(oldestKey);
      }
      cache.set(endpoint, { data, time: Date.now() });
    }

    res.setHeader('X-Cache', 'MISS');
    return res.status(200).json(data);
  } catch (err) {
    // Si l'API externe échoue mais qu'on a une donnée expirée en cache, on peut la renvoyer
    if (cachedEntry) {
      res.setHeader('X-Cache', 'STALE');
      return res.status(200).json(cachedEntry.data);
    }

    const isTimeout = err.name === 'AbortError';
    return res.status(isTimeout ? 504 : 502).json({
      error: isTimeout ? 'Délai dépassé auprès de API-Football' : 'Erreur de communication avec API-Football',
    });
  }
}
