const cache = new Map();
const CACHE_TTL_MS = 300_000; // 5 minutes
const MAX_CACHE_ENTRIES = 500;

function setCache(key, data) {
  // Supprime l'entrée si elle existe déjà pour la replacer en fin de Map (ordre d'accès/insertion)
  if (cache.has(key)) {
    cache.delete(key);
  } else if (cache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = cache.keys().next().value;
    cache.delete(oldestKey);
  }
  cache.set(key, { time: Date.now(), data });
}

function getSeasonFromDate(dateStr) {
  // En football européen/mondial, une saison démarrant en août+ correspond souvent à l'année N
  // pour les matchs de janvier à juillet de l'année N+1.
  const year = dateStr ? Number(dateStr.slice(0, 4)) : new Date().getUTCFullYear();
  const month = dateStr && dateStr.length >= 7 ? Number(dateStr.slice(5, 7)) : new Date().getUTCMonth() + 1;
  return month < 7 ? year - 1 : year;
}

const clean = (s) =>
  String(s || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

function matchesTeam(apiName, queryName) {
  const a = clean(apiName);
  const q = clean(queryName);
  if (!a || !q) return false;
  if (a === q || a.includes(q) || q.includes(a)) return true;

  // Fallback sur les 4 premiers caractères uniquement si les deux chaînes font au moins 4 caractères
  if (a.length >= 4 && q.length >= 4) {
    return a.includes(q.slice(0, 4)) || q.includes(a.slice(0, 4));
  }
  return false;
}

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  try {
    const apiKey = process.env.API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: 'API_KEY is not configured' });
    }

    const type = String(req.query?.type || 'predictions').trim().toLowerCase();
    const league = String(req.query?.league || '').trim();
    const date = String(req.query?.date || '').trim();
    const home = String(req.query?.home || '').trim();
    const away = String(req.query?.away || '').trim();

    const allowedTypes = new Set(['predictions', 'lineups', 'odds', 'standings']);
    if (!allowedTypes.has(type)) {
      return res.status(400).json({ error: 'Invalid type parameter' });
    }

    if (league && !/^\d+$/.test(league)) {
      return res.status(400).json({ error: 'Invalid league ID' });
    }

    if (date && !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return res.status(400).json({ error: 'Invalid date format (expected YYYY-MM-DD)' });
    }

    const cacheKey = `detail:${type}:${league}:${date}:${clean(home)}:${clean(away)}`;
    const now = Date.now();
    const cached = cache.get(cacheKey);
    if (cached && now - cached.time < CACHE_TTL_MS) {
      return res.status(200).json(cached.data);
    }

    const headers = { 'x-apisports-key': apiKey };

    // === CAS 1 : Classement direct par ligue (page Explorer) ===
    if (type === 'standings' && league && !home && !away) {
      const season = getSeasonFromDate(date);

      const url = new URL('https://v3.football.api-sports.io/standings');
      url.searchParams.set('league', league);
      url.searchParams.set('season', String(season));

      const response = await fetch(url.toString(), { headers });
      const data = await response.json().catch(() => null);
      if (!response.ok) {
        return res.status(response.status).json(data ?? { error: `Upstream API error: ${response.statusText}` });
      }
      setCache(cacheKey, data);
      return res.status(200).json(data);
    }

    // === CAS 2 : Détail d'un match ===
    if (!date || !home || !away) {
      return res.status(400).json({ error: 'Paramètres manquants : date, home, away' });
    }

    const fixturesUrl = new URL('https://v3.football.api-sports.io/fixtures');
    fixturesUrl.searchParams.set('date', date);
    if (league) {
      fixturesUrl.searchParams.set('league', league);
    }

    const fixturesRes = await fetch(fixturesUrl.toString(), { headers });
    const fixturesData = await fixturesRes.json().catch(() => null);
    if (!fixturesRes.ok) {
      return res.status(fixturesRes.status).json(fixturesData ?? { error: 'Erreur récupération matchs du jour' });
    }

    const fixtures = Array.isArray(fixturesData?.response) ? fixturesData.response : [];

    const match = fixtures.find((f) => {
      const homeOk = matchesTeam(f?.teams?.home?.name, home);
      const awayOk = matchesTeam(f?.teams?.away?.name, away);
      return homeOk && awayOk;
    });

    if (!match?.fixture?.id) {
      return res.status(200).json({ response: [] });
    }

    const id = match.fixture.id;
    const leagueId = match.league?.id;
    const season = match.league?.season;

    const urlMap = {
      predictions: `https://v3.football.api-sports.io/predictions?fixture=${id}`,
      lineups: `https://v3.football.api-sports.io/fixtures/lineups?fixture=${id}`,
      odds: `https://v3.football.api-sports.io/odds?fixture=${id}`,
      standings: `https://v3.football.api-sports.io/standings?league=${leagueId}&season=${season}`,
    };

    const r = await fetch(urlMap[type], { headers });
    const data = await r.json().catch(() => null);
    if (!r.ok) {
      return res.status(r.status).json(data ?? { error: 'Erreur API-Football' });
    }

    setCache(cacheKey, data);
    return res.status(200).json(data);
  } catch (err) {
    console.error('Detail handler error:', err);
    return res.status(500).json({ error: 'Internal server error' });
  }
}
