'use strict';

const http = require('http');
const fs = require('fs');
const path = require('path');
const { URL } = require('url');
const sources = require('./sources');
const store = require('./store');
const { createDownloadService } = require('./downloads/service');

const PORT = process.env.PORT || 8787;
const PUBLIC = path.join(__dirname, 'public');

// Desktop e Android impostano ANIMINE_BUILD e la cartella dei download; la versione web scarica
// solo se chi avvia il server indica ANIMINE_DOWNLOADS_DIR.
const BUILDS = ['desktop', 'android'];
const downloads = createDownloadService({
  sources,
  build: BUILDS.includes(process.env.ANIMINE_BUILD) ? process.env.ANIMINE_BUILD : 'web',
  dataDir: process.env.ANIMINE_DATA_DIR || path.join(__dirname, 'data'),
  folder: process.env.ANIMINE_DOWNLOADS_DIR || '',
});

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
};

function sendJson(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

async function readBody(req) {
  let data = '';
  req.setEncoding('utf8');
  for await (const chunk of req) data += chunk;
  try {
    const body = JSON.parse(data);
    if (body && typeof body === 'object' && !Array.isArray(body)) return body;
  } catch { /* Il client riceve lo stesso errore per tutti i corpi non validi. */ }
  throw Object.assign(new Error('Corpo JSON non valido'), { statusCode: 400 });
}

function validEpisode(animeKey, epNumber) {
  return typeof animeKey === 'string' && animeKey.trim() !== '' &&
    (Number.isFinite(epNumber) || (typeof epNumber === 'string' && epNumber.trim() !== ''));
}

function validProgress(body) {
  const { animeKey, epNumber, position, duration, completed, updatedAt, next } = body || {};
  return validEpisode(animeKey, epNumber) && Number.isFinite(position) && Number.isFinite(duration) &&
    position >= 0 && duration >= position &&
    (completed === undefined || typeof completed === 'boolean') &&
    (updatedAt === undefined || Number.isSafeInteger(updatedAt)) &&
    (next === undefined || next === null || (typeof next === 'string' && next.length <= 24));
}

// Le operazioni che cancellano o sostituiscono dati accettano solo richieste dalla pagina di AniMine.
function sameOrigin(req, url) {
  return req.headers.origin === url.origin && req.headers['content-type'] === 'application/json';
}

const server = http.createServer(async (req, res) => {
  let url;
  try { url = new URL(req.url, `http://${req.headers.host}`); }
  catch { return sendJson(res, 400, { error: 'Indirizzo non valido' }); }
  const route = url.pathname;
  try {
    // ---------------- API ----------------
    if (route === '/api/capabilities' && req.method === 'GET') return sendJson(res, 200, downloads.capabilities);
    if (await downloads.handle(req, res, url, { sendJson, readBody, sameOrigin })) return;
    if (route === '/api/domains' && req.method === 'GET') return sendJson(res, 200, sources.domains.state);
    if (route === '/api/domains' && req.method === 'POST') {
      if (req.headers.origin !== url.origin || req.headers['content-type'] !== 'application/json') {
        return sendJson(res, 403, { error: 'Verifica disponibile da AniMine.' });
      }
      const { source, candidate } = await readBody(req);
      try {
        const status = await sources.domains.check(source, { candidate, force: true });
        return sendJson(res, 200, status);
      } catch (error) { return sendJson(res, 400, { error: error.message }); }
    }
    if (route === '/api/home' && req.method === 'GET') {
      const source = url.searchParams.get('source') === 'saturn' ? 'saturn' : 'unity';
      const data = await sources.home(source);
      return sendJson(res, 200, data);
    }

    if (route === '/api/releases' && req.method === 'GET') {
      const source = url.searchParams.get('source') || 'unity';
      const page = Number(url.searchParams.get('page') ?? 1);
      if (!['unity', 'saturn'].includes(source) || !Number.isSafeInteger(page) || page < 1 ||
          (source === 'saturn' && page !== 1)) {
        return sendJson(res, 400, { error: 'Fonte o pagina non valida' });
      }
      return sendJson(res, 200, await sources.latestReleases(source, page));
    }

    if (route === '/api/markers' && req.method === 'GET') {
      const id = url.searchParams.get('malId');
      const episode = url.searchParams.get('episode');
      const duration = url.searchParams.get('duration');
      if (!/^[1-9]\d*$/.test(id) || !Number.isSafeInteger(Number(id)) ||
          !/^\d+(?:\.\d+)?$/.test(episode) || Number(episode) > Number.MAX_SAFE_INTEGER ||
          !/^\d+(?:\.\d+)?$/.test(duration) || Number(duration) < 1 || Number(duration) > 86400) {
        return sendJson(res, 400, { error: 'ID, episodio o durata non validi' });
      }
      const segments = await sources.episodeMarkers(Number(id), Number(episode), Number(duration));
      return sendJson(res, 200, { segments });
    }

    if (route === '/api/search' && req.method === 'GET') {
      const q = url.searchParams.get('q') || '';
      if (!q) return sendJson(res, 400, { error: 'q obbligatorio' });
      const data = await sources.searchAll(q);
      return sendJson(res, 200, data);
    }

    if (route === '/api/top' && req.method === 'GET') {
      const source = url.searchParams.get('source') === 'saturn' ? 'saturn' : 'unity';
      const data =
        source === 'saturn'
          ? await sources.saturnToplist()
          : await sources.unityTopAnime();
      return sendJson(res, 200, { results: data });
    }

    if (route === '/api/movies' && req.method === 'GET') {
      const source = url.searchParams.get('source') === 'saturn' ? 'saturn' : 'unity';
      if (source === 'saturn') {
        // Saturn: filtre per tipo non documentato pubblicamente; usa la ricerca per film
        const data = await sources.saturnFilter({ key: 'film', type: 'movie' });
        return sendJson(res, 200, { results: data });
      }
      const [movies, tv] = await Promise.allSettled([
        sources.unityArchive('movie'),
        sources.unityArchive('tv'),
      ]);
      return sendJson(res, 200, {
        movies: movies.status === 'fulfilled' ? movies.value : [],
        tv: tv.status === 'fulfilled' ? tv.value : [],
        errors: [
          movies.status === 'rejected' ? 'movie: ' + movies.reason.message : null,
          tv.status === 'rejected' ? 'tv: ' + tv.reason.message : null,
        ].filter(Boolean),
      });
    }

    if (/^\/api\/unity\/summary\/\d+$/.test(route) && req.method === 'GET') {
      return sendJson(res, 200, await sources.unityEpisodeSummary(route.split('/')[4]));
    }

    if (route.startsWith('/api/unity/episodes/') && req.method === 'GET') {
      const id = route.split('/')[4];
      const eps = await sources.unityEpisodes(id);
      return sendJson(res, 200, { episodes: eps });
    }

    if (route.startsWith('/api/unity/details/') && req.method === 'GET') {
      // /api/unity/details/<animeId>/<slug>/<epId>
      const parts = route.split('/');
      const [animeId, slug, epId] = parts.slice(4);
      const data = await sources.unityDetails(animeId, slug, epId || 1);
      return sendJson(res, 200, data);
    }

    if (route.startsWith('/api/unity/stream/') && req.method === 'GET') {
      const parts = route.split('/');
      const [animeId, slug, epId] = parts.slice(4);
      const data = await sources.unityStreamFor(animeId, slug, epId);
      return sendJson(res, 200, data);
    }

    if (route.startsWith('/api/saturn/episodes/') && req.method === 'GET') {
      const slug = route.split('/')[4];
      const eps = await sources.saturnEpisodes(slug);
      return sendJson(res, 200, { episodes: eps });
    }

    if (route.startsWith('/api/saturn/details/') && req.method === 'GET') {
      const slug = route.split('/')[4];
      const data = await sources.saturnDetails(slug);
      return sendJson(res, 200, data || {});
    }

    if (route.startsWith('/api/saturn/stream/') && req.method === 'GET') {
      const parts = route.split('/');
      const [slug, ep] = parts.slice(4);
      const data = await sources.saturnResolveStream(slug, ep);
      return sendJson(res, 200, data);
    }

    // ---- watchlist ----
    if (route === '/api/watchlist' && req.method === 'GET') {
      return sendJson(res, 200, { items: store.getWatchlist() });
    }

    if (route === '/api/watchlist' && req.method === 'POST') {
      const body = await readBody(req);
      const validUnityId = (typeof body.id === 'number' || typeof body.id === 'string') && /^\d+$/.test(body.id);
      if (!['unity', 'saturn'].includes(body.source) || typeof body.title !== 'string' || !body.title.trim() ||
          typeof body.slug !== 'string' || !body.slug.trim() || (body.source === 'unity' && !validUnityId)) {
        return sendJson(res, 400, { error: 'Titolo non valido' });
      }
      const list = store.addToWatchlist(body);
      return sendJson(res, 200, { items: list });
    }

    if (route.startsWith('/api/watchlist/') && req.method === 'DELETE') {
      const key = decodeURIComponent(route.slice('/api/watchlist/'.length));
      const list = store.removeFromWatchlist(key);
      return sendJson(res, 200, { items: list });
    }

    // ---- progress ----
    if (route === '/api/progress' && req.method === 'GET') {
      return sendJson(res, 200, { progress: store.getProgress() });
    }

    if (route === '/api/progress' && req.method === 'POST') {
      const body = await readBody(req);
      if (!validProgress(body)) return sendJson(res, 400, { error: 'Progresso non valido' });
      const { animeKey, epNumber, position, duration, completed, updatedAt, series, next } = body;
      const minimal = req.headers.prefer === 'return=minimal';
      const all = store.setProgress(animeKey, epNumber, position, duration,
        completed === true || (completed === undefined && duration === 0 && position === 0), updatedAt, series, minimal, next);
      if (minimal) {
        res.writeHead(204, { 'Preference-Applied': 'return=minimal' });
        return res.end();
      }
      return sendJson(res, 200, { progress: all });
    }

    if (route === '/api/progress/clear' && req.method === 'POST') {
      const body = await readBody(req);
      if (!validEpisode(body.animeKey, body.epNumber)) return sendJson(res, 400, { error: 'Progresso non valido' });
      const all = store.clearProgress(body.animeKey, body.epNumber);
      return sendJson(res, 200, { progress: all });
    }

    if (route === '/api/progress/batch' && req.method === 'POST') {
      const { records } = await readBody(req);
      if (!Array.isArray(records) || !records.length || records.length > 5000 || !records.every(validProgress)) {
        return sendJson(res, 400, { error: 'Progressi non validi' });
      }
      return sendJson(res, 200, { progress: store.setProgressBatch(records.map(record => ({
        ...record, epNumber: String(record.epNumber), completed: record.completed === true,
      }))) });
    }

    if (route === '/api/progress/remove' && req.method === 'POST') {
      const { keys } = await readBody(req);
      if (!Array.isArray(keys) || keys.length > 5000 || !keys.every(key => typeof key === 'string' && key.length <= 300)) {
        return sendJson(res, 400, { error: 'Elenco non valido' });
      }
      return sendJson(res, 200, { progress: store.removeProgress(keys) });
    }

    if (route === '/api/progress/clear-all' && req.method === 'POST') {
      if (!sameOrigin(req, url)) return sendJson(res, 403, { error: 'Operazione disponibile da AniMine.' });
      return sendJson(res, 200, { progress: store.clearAllProgress() });
    }

    if (route === '/api/hidden' && req.method === 'GET') {
      return sendJson(res, 200, { hidden: store.getHidden() });
    }

    if (route === '/api/hidden' && req.method === 'POST') {
      const { animeKey, hidden, at } = await readBody(req);
      if (typeof animeKey !== 'string' || !animeKey.trim() || animeKey.length > 300 || typeof hidden !== 'boolean' ||
          (at !== undefined && !Number.isSafeInteger(at))) {
        return sendJson(res, 400, { error: 'Richiesta non valida' });
      }
      return sendJson(res, 200, { hidden: store.setHidden(animeKey, hidden, at) });
    }

    if (route === '/api/backup' && req.method === 'GET') {
      const body = JSON.stringify(store.exportBackup(), null, 1);
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="animine-backup-${new Date().toISOString().slice(0, 10)}.json"`,
        'Cache-Control': 'no-store',
      });
      return res.end(body);
    }

    if (route === '/api/backup' && req.method === 'POST') {
      if (!sameOrigin(req, url)) return sendJson(res, 403, { error: 'Importazione disponibile da AniMine.' });
      try { return sendJson(res, 200, store.importBackup(await readBody(req))); }
      catch (error) { return sendJson(res, error.statusCode || 400, { error: error.message }); }
    }

    // ---------------- static ----------------
    let filePath = route === '/' ? '/index.html' : route;
    filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
    const fullPath = path.join(PUBLIC, filePath);
    if (!fullPath.startsWith(PUBLIC)) {
      res.writeHead(403);
      return res.end('forbidden');
    }
    if (fs.existsSync(fullPath) && fs.statSync(fullPath).isFile()) {
      const ext = path.extname(fullPath).toLowerCase();
      res.writeHead(200, { 'Content-Type': MIME[ext] || 'application/octet-stream' });
      return fs.createReadStream(fullPath).pipe(res);
    }

    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    res.end('not found');
  } catch (err) {
    sendJson(res, err.statusCode === 400 ? 400 : 500, { error: err.message });
  }
});

if (require.main === module) {
  server.listen(PORT, () => console.log(`AniMine in ascolto su http://localhost:${PORT}`));
}

module.exports = server;
module.exports.downloads = downloads;
