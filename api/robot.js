const cacheByDate = {};
const CACHE_TTL_MS = 3600000; // 1 heure

export default async function handler(req, res) {
  res.setHeader('Access-Control-Allow-Origin', '*');

  try {
    const apiKey = process.env.API_KEY;
    if (!apiKey) {
      return res.status(500).json({ error: 'Clé API manquante sur le serveur' });
    }

    const date = (req.query?.date || new Date().toISOString().slice(0, 10)).trim();
    const now = Date.now();
    const cached = cacheByDate[date];

    if (cached && (now - cached.time) < CACHE_TTL_MS) {
      return res.status(200).json(cached.data);
    }

    const headers = { 'x-apisports-key': apiKey };
    const fixturesRes = await fetch(
      `https://v3.football.api-sports.io/fixtures?date=${encodeURIComponent(date)}`,
      { headers }
    );

    if (!fixturesRes.ok) {
      return res.status(fixturesRes.status).json({ error: 'Erreur lors de la récupération des matchs' });
    }

    const fixturesData = await fixturesRes.json();
    if (fixturesData.errors && Object.keys(fixturesData.errors).length > 0) {
      return res.status(502).json({ error: 'Erreur renvoyée par l’API football', details: fixturesData.errors });
    }

    const fixtures = (fixturesData.response || []).slice(0, 12);

    const cartes = (
      await Promise.all(
        fixtures.map(async (f) => {
          try {
            const predRes = await fetch(
              `https://v3.football.api-sports.io/predictions?fixture=${f.fixture.id}`,
              { headers }
            );
            if (!predRes.ok) return null;

            const predData = await predRes.json();
            const p = predData.response?.[0]?.predictions?.percent;
            if (!p) return null;

            const ph = parseInt(p.home, 10) || 0;
            const pd2 = parseInt(p.draw, 10) || 0;
            const pa = parseInt(p.away, 10) || 0;

            let choix = f.teams.home.name;
            let code = '1X';
            let max = ph + pd2;

            const maxAway = pa + pd2;
            if (maxAway > max) {
              choix = f.teams.away.name;
              code = 'X2';
              max = maxAway;
            }

            const termine = ['FT', 'AET', 'PEN'].includes(f.fixture.status?.short);
            const hasGoals = f.goals?.home != null && f.goals?.away != null;
            const centre = termine && hasGoals
              ? `${f.goals.home} - ${f.goals.away}`
              : (f.fixture.date || '').slice(11, 16);

            let classe = 'vip-check-wait';
            let symbole = '';

            if (termine && hasGoals) {
              const gagne =
                (code === '1X' && f.goals.home >= f.goals.away) ||
                (code === 'X2' && f.goals.away >= f.goals.home);
              classe = gagne ? 'vip-check-win' : 'vip-check-loss';
              symbole = gagne ? '✓' : '✗';
            }

            return {
              home: f.teams.home.name,
              away: f.teams.away.name,
              centre,
              choix,
              code,
              classe,
              symbole
            };
          } catch {
            return null;
          }
        })
      )
    ).filter(Boolean);

    const out = { cartes };
    cacheByDate[date] = { data: out, time: now };

    return res.status(200).json(out);
  } catch (err) {
    return res.status(500).json({ error: 'Erreur interne du serveur' });
  }
}
