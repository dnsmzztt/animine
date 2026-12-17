'use strict';

const https = require('https');
const { isIP } = require('node:net');
const { URL } = require('url');
const store = require('./store');
const { createDomainRegistry, defaults, providerOrigin, publicLookup } = require('./source-domains');
let catalogClient = requestText;
const domains = createDomainRegistry((url, options) => {
  const isMedia = options.source === 'altadefinizione' || options.source === 'eurostreaming';
  return (isMedia ? catalogClient : requestText)(url, options);
}, store.getDomains(), store.setDomain);

function configureCatalog(read) {
  const { createBrowse } = require('./preview-browse');
  const { parse } = require('./catalog-parser');
  catalogClient = read;
  // L'archivio JSON restituisce 404 per alcuni filtri tramite Chromium.
  // Il client HTTPS dell'app lo legge direttamente, senza cookie né redirect.
  const browseRead = (url, options) => {
    if (options.source === 'altadefinizione' && new URL(url).pathname === '/api/v1/web/archive') {
      return requestText(url, { ...options, headers: { Accept: 'application/json' } });
    }
    return read(url, options);
  };
  module.exports.browse = createBrowse({ read: browseRead, domains, parse });
}

// AbortSignal.any esiste da Node 20; l'app Android usa Node 18.
function anySignal(...signals) {
  if (typeof AbortSignal.any === 'function') return AbortSignal.any(signals);
  const controller = new AbortController();
  for (const signal of signals) {
    if (signal.aborted) {
      controller.abort(signal.reason);
      break;
    }
    signal.addEventListener('abort', () => controller.abort(signal.reason), { once: true });
  }
  return controller.signal;
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0 Safari/537.36';

async function fetchText(url, options = {}) {
  const target = new URL(url);
  const source = ['unity', 'saturn'].find(key => target.origin === domains.state[key].origin || target.origin === defaults[key]);
  if (!source) return requestText(url, options);
  const { origin, checkedAt } = domains.refreshing ? domains.state[source] : await domains.check(source);
  const read = base => requestText(base + target.pathname + target.search, { ...options, source });
  let response;
  let failure;
  try { response = await read(origin); } catch (error) { failure = error; }
  if ((failure || response.status >= 400) && !domains.refreshing && Date.now() - checkedAt > 60000) {
    const verified = await domains.check(source, { force: true });
    if (verified.origin !== origin) return read(verified.origin);
  }
  if (failure) throw failure;
  return response;
}

function requestText(url, options = {}) {
  const { headers = {}, method = 'GET', body = null, redirects = 0, maxRedirects = 6 } = options;
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port || isIP(u.hostname) || u.hostname.startsWith('[')) {
      throw new Error('Indirizzo della fonte non consentito.');
    }
    if (options.source) providerOrigin(options.source, u.origin);
    const deadline = AbortSignal.timeout(options.timeout || 25000);
    const req = https.request(
      {
        hostname: u.hostname,
        lookup: publicLookup,
        port: u.port || 443,
        path: u.pathname + u.search,
        method,
        headers: {
          'User-Agent': UA,
          'Accept': 'application/json, text/html, */*',
          'Accept-Language': 'it-IT,it;q=0.9,en;q=0.8',
          ...headers,
        },
        timeout: options.timeout || 25000,
        signal: options.signal ? anySignal(options.signal, deadline) : deadline,
      },
      (res) => {
        res.on('error', reject);
        if (
          [301, 302, 303, 307, 308].includes(res.statusCode) &&
          res.headers.location &&
          redirects < maxRedirects
        ) {
          res.resume();
          let next;
          try { next = new URL(res.headers.location, url).href; }
          catch { return reject(new Error('Reindirizzamento non valido.')); }
          return resolve(requestText(next, { ...options, headers, method: 'GET', body: null, redirects: redirects + 1 }));
        }
        const chunks = [];
        let length = 0;
        res.on('data', c => {
          length += c.length;
          if (length > (options.maxBytes || 16 * 1024 * 1024)) {
            reject(new Error('Risposta della fonte troppo grande.'));
            res.destroy();
            return;
          }
          chunks.push(c);
        });
        res.on('end', () =>
          resolve({
            status: res.statusCode,
            headers: res.headers,
            text: Buffer.concat(chunks).toString('utf8'),
          })
        );
      }
    );
    req.on('timeout', () => req.destroy(Object.assign(new Error('Tempo di attesa scaduto.'), { code: 'ETIMEDOUT' })));
    req.on('error', reject);
    if (body) req.write(body);
    req.end();
  });
}

function fetchJson(url, options = {}) {
  return fetchText(url, options).then((r) => {
    if (r.status < 200 || r.status >= 300) {
      throw new Error(`HTTP ${r.status} su ${url}`);
    }
    return JSON.parse(r.text);
  });
}

function decodeEntities(s) {
  return s
    .replace(/&quot;/g, '"')
    .replace(/&#039;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&apos;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&amp;/g, '&');
}

function pickPoster(images) {
  if (!images) return null;
  return (
    images.poster ||
    images.cover ||
    images.banner ||
    (images.image_variants && images.image_variants.poster && images.image_variants.poster['384']) ||
    null
  );
}

// I tempi di AniSkip sono associati all'ID MyAnimeList della stagione e
// alla durata dell'edizione. Un titolo simile non basta per abbinarli.
function malId(value) {
  if (typeof value !== 'number' && typeof value !== 'string') return null;
  const id = Number(value);
  return /^\d+$/.test(value) && Number.isSafeInteger(id) && id > 0 ? id : null;
}

function validInterval(start, end) {
  return Number.isFinite(start) && Number.isFinite(end) && start >= 0 && end > start;
}

function aniSkipSegments(data, duration) {
  if (data?.found !== true || !Array.isArray(data.results)) return [];
  const segments = [];
  const tolerance = Math.min(10, duration * 0.01);
  for (const result of data.results) {
    const type = result?.skipType;
    const length = result?.episodeLength;
    const { startTime: start, endTime: end } = result?.interval || {};
    if (!['op', 'recap', 'ed'].includes(type) || !validInterval(start, end) ||
        !Number.isFinite(length) || Math.abs(length - duration) > tolerance ||
        start >= duration || end > length + 1 || end - start > duration / 2) continue;
    // I dati della community possono riferirsi a un montaggio diverso anche
    // con durata simile. Scarta sigle fuori posto e titoli in mezzo all'episodio.
    if (type === 'ed' ? start < duration * 0.75 || duration - end > 180 : start >= duration / 2) continue;
    segments.push({ type, start, end: Math.min(end, duration) });
  }
  return segments.sort((a, b) => a.start - b.start);
}

const markerCache = new Map();
function episodeMarkers(id, episode, duration) {
  const key = `${id}:${episode}:${duration}`;
  const cached = markerCache.get(key);
  if (cached?.expires > Date.now()) return cached.promise;
  if (cached) markerCache.delete(key);
  const url = `https://api.aniskip.com/v2/skip-times/${id}/${episode}?types=op&types=ed&types=recap&episodeLength=${duration}`;
  // Condividi le richieste in corso. In caso di errore il player rimane
  // operativo e può ritentare dopo un minuto.
  const entry = { expires: Date.now() + 60000 };
  entry.promise = fetchJson(url, { signal: AbortSignal.timeout(3000), maxRedirects: 0 })
    .then(data => {
      const segments = aniSkipSegments(data, duration);
      if (segments.length) entry.expires = Date.now() + 3600000;
      return segments;
    })
    .catch(() => []);
  if (markerCache.size >= 128) markerCache.delete(markerCache.keys().next().value);
  markerCache.set(key, entry);
  return entry.promise;
}

// ---------------------------------------------------------------------------
// AnimeUnity
// ---------------------------------------------------------------------------

const UNITY = {
  get base() { return domains.state.unity.origin; },
};

function unityEditions(variants) {
  const languages = new Set((variants || []).map(v => v.language));
  return [languages.has('ita') && 'dub', languages.has('jpn') && 'sub'].filter(Boolean);
}

function unityAnimeFromApi(a) {
  return {
    source: 'unity',
    id: a.id,
    slug: a.slug,
    title: decodeEntities(a.title || ''),
    year: a.year,
    type: a.type,
    editions: unityEditions(a.variants),
    episodes: Number(a.total_episodes) || null,
    seasons: Number(a.total_seasons) || null,
    poster: pickPoster(a.images),
    score: a.score ? Number(a.score) : null,
    status: a.default_status,
  };
}

async function unitySearch(query) {
  const data = await fetchJson(`${UNITY.base}/api/search?q=${encodeURIComponent(query)}`);
  return (data.data || []).map(unityAnimeFromApi);
}

async function latestReleases(source, page = 1) {
  if (source === 'saturn') {
    return { results: await saturnLatestEpisodes(), nextPage: null };
  }
  const data = await fetchJson(`${UNITY.base}/api/home/latest-episodes?page=${page}`);
  if (!Array.isArray(data.data)) throw new Error('Feed delle uscite non riconosciuto');
  const results = data.data.filter(e => e?.episode?.anime?.id && e.episode.anime.slug && e.episode.number != null).map((e) => {
    const ep = e.episode || {};
    const anime = ep.anime || {};
    return {
      source: 'unity',
      animeId: anime.id || null,
      animeSlug: anime.slug || null,
      title: anime.title ? decodeEntities(anime.title) : null,
      episodeNumber: ep.number,
      episodeId: ep.id || null,
      language: e.language,
      editions: unityEditions([e]),
      runtime: e.runtime,
      poster: pickPoster(anime.images),
      banner: anime.image_variants?.banner?.['1900'] || anime.images?.banner || null,
    };
  });
  return { results, nextPage: Number(data.current_page) === page && page < Number(data.last_page) ? page + 1 : null };
}

async function unityLatestEpisodes() {
  return (await latestReleases('unity')).results;
}

async function unityTopAnime() {
  const data = await fetchJson(`${UNITY.base}/api/top-anime`);
  return (data.data || []).map(unityAnimeFromApi);
}

async function unityArchive(type) {
  const data = await fetchJson(`${UNITY.base}/api/archive?type=${encodeURIComponent(type)}&sort_by=views`);
  return (data.data || []).map(unityAnimeFromApi);
}

async function unityCalendar() {
  const data = await fetchJson(`${UNITY.base}/api/calendar`);
  const out = [];
  for (const [day, items] of Object.entries(data)) {
    for (const it of items || []) {
      const a = it.anime || {};
      out.push({
        source: 'unity',
        day,
        animeId: a.id,
        animeSlug: a.slug,
        title: decodeEntities(a.title || ''),
        poster: pickPoster(a.images),
        editions: typeof it.isDub === 'boolean' ? [it.isDub ? 'dub' : 'sub'] : [],
        nextEpisodeNumber: it.nextEpisodeNumber,
        airingDay: it.airingDay,
        releaseTime: it.releaseTime,
        isAired: it.isAired,
      });
    }
  }
  return out;
}

async function unityEpisodeSummary(animeId) {
  const page = await fetchJson(UNITY.base + '/api/anime/' + animeId + '/episodes');
  return { episodes: Number(page.total) || null, editions: unityEditions((page.episodes || []).flatMap(ep => ep.videos || [])) };
}

async function unityEpisodes(animeId) {
  const url = `${UNITY.base}/api/anime/${animeId}/episodes`;
  const first = await fetchJson(url);
  const rows = new Map((first.episodes || []).map(ep => [ep.id, ep]));
  const size = Number(first.tab_size);
  // AnimeUnity pages by episode number, including missing and double episodes.
  if (Number.isSafeInteger(size) && size > 0) {
    const start = Number(first.start) || 1;
    const end = (Number(first.offset) || start) + Number(first.total) - 1;
    for (let next = start + size; next <= end;) {
      const pages = [];
      while (pages.length < 3 && next <= end) {
        pages.push(fetchJson(url + '?start=' + next));
        next += size;
      }
      for (const page of await Promise.all(pages)) {
        for (const ep of page.episodes || []) rows.set(ep.id, ep);
      }
    }
  }
  return [...rows.values()].map((e) => ({
    number: e.number,
    id: e.id,
    videos: (e.videos || []).map((v) => ({
      id: v.id,
      language: v.language,
      scwsId: v.scws_id,
      runtime: v.runtime,
    })),
  }));
}

async function unityDetails(animeId, slug, episodeId) {
  // la watch page contiene tutti i metadati (generi, plot, related...)
  // NOTE: gli id episodio sono globali: l'url canonico può puntare a un altro anime
  // (redirect 301), quindi seguiamo il redirect fino alla pagina reale.
  const r = await fetchText(`${UNITY.base}/anime/${animeId}-${slug}/${episodeId || 1}`);
  if (r.status !== 200) throw new Error(`watch page HTTP ${r.status}`);
  const html = r.text;
  const i = html.indexOf('data-page');
  if (i < 0) throw new Error('data-page non trovato');
  const seg = html.substr(i, 400000);
  const em = html.match(/embedUrl&quot;:&quot;([^"]+?)&quot;/);
  const am = seg.match(/anime&quot;:\{([\s\S]*?)\},&quot;episode&quot;/);
  let anime = null;
  if (am) {
    try {
      anime = JSON.parse('{' + decodeEntities(am[1]) + '}');
      // I testi possono contenere entità anche dopo la decodifica dell'attributo data-page.
      if (typeof anime.plot === 'string') anime.plot = decodeEntities(anime.plot);
      if (typeof anime.title === 'string') anime.title = decodeEntities(anime.title);
    } catch (e) {
      /* metadati opzionali */
    }
  }
  let related = [];
  const rm = seg.match(/relatedAnimes&quot;:(\[[\s\S]*?\]),&quot;recommendedAnimes/);
  if (rm) {
    try {
      related = JSON.parse(rm[1].replace(/&quot;/g, '"').replace(/&amp;/g, '&')).map(unityAnimeFromApi);
    } catch (e) {
      /* opzionale */
    }
  }
  return {
    anime,
    malId: anime && String(anime.id) === String(animeId) ? malId(anime.mal_id) : null,
    related,
    embedUrl: em ? decodeEntities(em[1]) : null,
  };
}

function unitySegments(html) {
  const json = html.match(/\btimestamps\s*:\s*(\[[^\]]*\])/);
  if (!json) return [];
  const types = new Map([['intro', 'op'], ['outro', 'ed'], ['recap', 'recap']]);
  const segments = [];
  try {
    for (const row of JSON.parse(json[1])) {
      const type = types.get(row?.kind);
      if (type && validInterval(row.start_time, row.end_time)) {
        segments.push({ type, start: row.start_time, end: row.end_time });
      }
    }
  } catch { /* I marcatori facoltativi non devono bloccare la riproduzione. */ }
  return segments;
}

async function unityResolveStream(embedUrl) {
  const er = await fetchText(embedUrl, { headers: { Referer: UNITY.base + '/' } });
  if (er.status !== 200) throw new Error(`embed HTTP ${er.status}`);
  const sm = er.text.match(/window\.streams = (\[[^\]]+\])/);
  if (!sm) throw new Error('streams non trovati nella embed');
  const streams = JSON.parse(sm[1]);
  const mm = er.text.match(/window\.masterPlaylist = \{([\s\S]*?)\}/);
  if (!mm) throw new Error('masterPlaylist non trovato');
  const token = (mm[1].match(/'token': '([^']+)'/) || [])[1];
  const expires = (mm[1].match(/'expires': '([^']+)'/) || [])[1];

  const out = [];
  for (const s of streams) {
    const u = new URL(s.url);
    if (token) u.searchParams.append('token', token);
    if (expires) u.searchParams.append('expires', expires);
    u.searchParams.append('h', '1'); // canPlayFHD: senza h=1 il playlist risponde 403
    out.push({ name: s.name, url: u.toString() });
  }

  const results = [];
  for (const s of out) {
    try {
      const mr = await fetchText(s.url, {
        headers: { Referer: embedUrl, Origin: 'https://vixcloud.cc' },
      });
      if (mr.status !== 200) {
        results.push({ name: s.name, error: `master HTTP ${mr.status}` });
        continue;
      }
      const lines = mr.text.split('\n');
      let best = null;
      for (let i = 0; i < lines.length; i++) {
        if (lines[i].startsWith('#EXT-X-STREAM-INF')) {
          const res = (lines[i].match(/RESOLUTION=(\d+x\d+)/) || [])[1] || '';
          const h = parseInt(res.split('x')[1] || '0', 10);
          const url = (lines[i + 1] || '').trim();
          if (url && (!best || h > best.height)) {
            best = { url, height: h, res };
          }
        }
      }
      if (best) {
        results.push({ name: s.name, playlist: best.url, resolution: best.res });
      } else {
        results.push({ name: s.name, error: 'nessuna rendition' });
      }
    } catch (e) {
      results.push({ name: s.name, error: e.message });
    }
  }
  return { servers: results, segments: unitySegments(er.text) };
}

async function unityStreamFor(animeId, slug, episodeId) {
  // NB: la rotta /anime/{id}/{slug}/{epId} risolve l'id in QUALSIASI anime
  // (gli id sono globali e possono collidere): per hhx1999 ep1 l'id 13326
  // porta alla pagina di berserk! Usiamo il VIDEO id (univoco per-anime)
  // oppure l'episode id corretto. Qui passiamo sempre il video id.
  const r = await fetchText(`${UNITY.base}/anime/${animeId}-${slug}/${episodeId}`);
  if (r.status !== 200) throw new Error(`watch page HTTP ${r.status}`);
  const html = r.text;
  const em = html.match(/embedUrl&quot;:&quot;([^"]+?)&quot;/);
  if (!em) throw new Error('embedUrl non trovato');
  const embedUrl = decodeEntities(em[1]);
  const tm = html.match(/<title[^>]*>([^<]+)/);
  const { servers, segments } = await unityResolveStream(embedUrl);
  return {
    title: tm ? decodeEntities(tm[1].replace(/Episodio.*$/, '').trim()) : null,
    episode: episodeId,
    embedUrl,
    servers,
    segments,
  };
}

// ---------------------------------------------------------------------------
// AnimeSaturn
// ---------------------------------------------------------------------------

const SATURN = {
  get base() { return domains.state.saturn.origin; },
};

function saturnXorDecrypt(b64, key) {
  if (!b64) return '';
  const raw = Buffer.from(b64, 'base64').toString('binary');
  const s = key || 'as';
  let out = '';
  for (let i = 0; i < raw.length; i++) {
    out += String.fromCharCode(raw.charCodeAt(i) ^ s.charCodeAt(i % s.length));
  }
  return out;
}

function saturnEditions(title) {
  if (/\(sub ita\)|streaming sub ita/i.test(title)) return ['sub'];
  if (/\(ita\)|streaming ita\b/i.test(title)) return ['dub'];
  return [];
}

function parseSaturnAnimeCard(html, href, title, poster) {
  return {
    source: 'saturn',
    id: href,
    slug: href.replace('/anime/', ''),
    editions: saturnEditions(title),
    title: decodeEntities(title).replace(/ \(Sub ITA\)$/, '').replace(/ \(ITA\)$/, ''),
    poster,
  };
}

async function saturnSearch(query) {
  const page = await fetchText(`${SATURN.base}/filter?key=${encodeURIComponent(query)}`);
  if (page.status !== 200) throw new Error(`filter HTTP ${page.status}`);
  const html = page.text;
  const items = [];
  const seen = new Set();
  const re = /<a[^>]+href="(\/anime\/[^"]+)"[^>]*>[\s\S]{0,600}?<img[^>]+src="([^"]+)"[^>]*alt="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const href = m[1];
    if (seen.has(href)) continue;
    seen.add(href);
    items.push(parseSaturnAnimeCard(html, href, m[3], m[2]));
  }
  return items;
}

async function saturnFilter(params) {
  const qs = new URLSearchParams(params).toString();
  const page = await fetchText(`${SATURN.base}/filter?${qs}`);
  if (page.status !== 200) throw new Error(`filter HTTP ${page.status}`);
  const html = page.text;
  const items = [];
  const seen = new Set();
  const re = /<a[^>]+href="(\/anime\/[^"]+)"[^>]*>[\s\S]{0,600}?<img[^>]+src="([^"]+)"[^>]*alt="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const href = m[1];
    if (seen.has(href)) continue;
    seen.add(href);
    items.push(parseSaturnAnimeCard(html, href, m[3], m[2]));
  }
  return items;
}

async function saturnLatestEpisodes() {
  const page = await fetchText(`${SATURN.base}/rss/episodes`);
  if (page.status !== 200) throw new Error(`rss HTTP ${page.status}`);
  const xml = page.text;
  const items = xml.match(/<item>[\s\S]*?<\/item>/g) || [];
  const out = [];
  for (const it of items) {
    const tag = (name) => {
      const r = it.match(new RegExp('<' + name + '>([\\s\\S]*?)</' + name + '>'));
      return r ? decodeEntities(r[1].trim().replace(/^<!\[CDATA\[([\s\S]*)\]\]>$/, '$1')) : null;
    };
    const title = tag('category') || tag('title');
    const link = tag('link');
    const imgM = it.match(/<media:thumbnail[^>]*url="([^"]+)"/);
    const epM = link?.match(/\/episode\/([^/]+)\/ep-(\d+(?:[.-]\d+)*)(?:[/?#]|$)/);
    if (!epM || !title) continue;
    out.push({
      source: 'saturn',
      title: title?.replace(/ \((?:Sub )?ITA\)$/i, ''),
      editions: saturnEditions(title),
      link,
      poster: imgM ? imgM[1] : null,
      pubDate: tag('pubDate'),
      animeSlug: epM ? epM[1] : null,
      episodeNumber: epM ? epM[2] : null,
    });
  }
  return out;
}

async function saturnToplist() {
  const page = await fetchText(`${SATURN.base}/toplist`);
  if (page.status !== 200) throw new Error(`toplist HTTP ${page.status}`);
  const html = page.text;
  const items = [];
  const seen = new Set();
  const re = /<a[^>]+href="(\/anime\/[^"]+)"[^>]*>[\s\S]{0,800}?<img[^>]+src="([^"]+)"[^>]*alt="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const href = m[1];
    if (seen.has(href)) continue;
    seen.add(href);
    items.push(parseSaturnAnimeCard(html, href, m[3], m[2]));
  }
  return items;
}

async function saturnNewest() {
  const page = await fetchText(`${SATURN.base}/newest`);
  if (page.status !== 200) throw new Error(`newest HTTP ${page.status}`);
  const html = page.text;
  const items = [];
  const seen = new Set();
  const re = /<a[^>]+href="(\/anime\/[^"]+)"[^>]*>[\s\S]{0,600}?<img[^>]+src="([^"]+)"[^>]*alt="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const href = m[1];
    if (seen.has(href)) continue;
    seen.add(href);
    items.push(parseSaturnAnimeCard(html, href, m[3], m[2]));
  }
  return items;
}

async function saturnOngoing() {
  const page = await fetchText(`${SATURN.base}/ongoing`);
  if (page.status !== 200) throw new Error(`ongoing HTTP ${page.status}`);
  const html = page.text;
  const items = [];
  const seen = new Set();
  const re = /<a[^>]+href="(\/anime\/[^"]+)"[^>]*>[\s\S]{0,600}?<img[^>]+src="([^"]+)"[^>]*alt="([^"]+)"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    const href = m[1];
    if (seen.has(href)) continue;
    seen.add(href);
    items.push(parseSaturnAnimeCard(html, href, m[3], m[2]));
  }
  return items;
}

const saturnPages = new Map();

// La scheda e la coda richiedono la stessa pagina, spesso in parallelo.
function saturnPage(animeSlug) {
  const url = `${SATURN.base}/anime/${animeSlug}`;
  if (!saturnPages.has(url)) {
    const pending = fetchText(url).then(page => {
      if (page.status !== 200) throw new Error(`anime HTTP ${page.status}`);
      return page.text;
    }).finally(() => saturnPages.delete(url));
    saturnPages.set(url, pending);
  }
  return saturnPages.get(url);
}

async function saturnDetails(animeSlug) {
  const html = await saturnPage(animeSlug);
  const m = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
  let meta = null;
  if (m) {
    try {
      const o = JSON.parse(m[1]);
      const namedEdition = saturnEditions(o.name);
      const story = html.match(/<div\b[^>]*\bclass="[^"]*\bstory-clip\b[^"]*"[^>]*>([\s\S]*?)<\/div>/i)?.[1];
      const plot = story?.replace(/<br\s*\/?>/gi, '\n').replace(/<[^>]+>/g, '').trim();
      meta = {
        name: o.name,
        malId: malId(html.match(/\bhref=["']https:\/\/(?:www\.)?myanimelist\.net\/anime\/(\d+)(?=[\/?#"'\s])/i)?.[1]),
        editions: namedEdition.length ? namedEdition : saturnEditions(html.match(/<title>([^<]*)<\/title>/i)?.[1]),
        description: plot ? decodeEntities(plot) : o.description,
        genre: o.genre,
        year: o.datePublished,
        episodes: Number(o.numberOfEpisodes) > 0 ? o.numberOfEpisodes : parseSaturnEpisodes(html).length || null,
        seasons: Number(o.numberOfSeasons) || null,
        rating: o.aggregateRating ? o.aggregateRating.ratingValue : null,
        image: o.image,
      };
    } catch (e) {
      /* opzionale */
    }
  }
  return meta;
}

function parseSaturnEpisodes(html) {
  const eps = [];
  const seen = new Set();
  const re = /href="(\/episode\/[^"]+\/ep-(\d+(?:[.-]\d+)*))"/g;
  let m;
  while ((m = re.exec(html)) !== null) {
    if (seen.has(m[1])) continue;
    seen.add(m[1]);
    eps.push({ url: m[1], number: m[2] });
  }
  // I collegamenti rapidi alla prima e all'ultima puntata precedono la lista.
  return eps.sort((a, b) => parseFloat(a.number) - parseFloat(b.number));
}

async function saturnEpisodes(animeSlug) {
  return parseSaturnEpisodes(await saturnPage(animeSlug));
}

async function saturnResolveStream(animeSlug, epNumber) {
  const watch = await fetchJson(
    `${SATURN.base}/api/watch/${animeSlug}/ep-${epNumber}`,
    { headers: { Referer: `${SATURN.base}/episode/${animeSlug}/ep-${epNumber}` } }
  );
  if (!watch.ok) throw new Error('api/watch non ok');
  const embedUrl = watch.videoUrl;
  if (!embedUrl) throw new Error('videoUrl mancante');

  const er = await fetchText(embedUrl, { headers: { Referer: SATURN.base + '/' } });
  if (er.status !== 200) throw new Error(`embed HTTP ${er.status}`);
  const em = er.text.match(/window\.__E=\{i:(\d+),k:"([^"]+)",e:(\d+)\}/);
  if (!em) throw new Error('__E non trovato');
  const [, id, token, expires] = em;

  const plr = await fetchText(
    `${new URL(embedUrl).origin}/embed/${id}/playlist?token=${encodeURIComponent(token)}&expires=${expires}`,
    { headers: { Referer: embedUrl } }
  );
  if (plr.status !== 200) throw new Error(`playlist HTTP ${plr.status}`);
  const p = JSON.parse(plr.text);
  const src = saturnXorDecrypt(p.d, token);
  const poster = saturnXorDecrypt(p.p, token);
  const thumbs = saturnXorDecrypt(p.t, token);

  return {
    title: watch.anime ? watch.anime.name : null,
    episode: watch.episodeNumber,
    totalEps: watch.totalEps,
    playlist: src,
    poster: poster || null,
    thumbs: thumbs || null,
    servers: (watch.servers || []).map((s) => s.name),
  };
}

// ---------------------------------------------------------------------------

async function searchAll(query) {
  const [unity, saturn] = await Promise.allSettled([unitySearch(query), saturnSearch(query)]);
  const out = [];
  if (unity.status === 'fulfilled') out.push(...unity.value);
  if (saturn.status === 'fulfilled') out.push(...saturn.value);
  const errors = [];
  if (unity.status === 'rejected') errors.push('unity: ' + unity.reason.message);
  if (saturn.status === 'rejected') errors.push('saturn: ' + saturn.reason.message);
  return { results: out, errors };
}

async function home(source) {
  if (source === 'saturn') {
    const [latest, top, newest] = await Promise.allSettled([
      saturnLatestEpisodes(),
      saturnToplist(),
      saturnNewest(),
    ]);
    const errors = [];
    const collect = (p, name) => {
      if (p.status === 'fulfilled') return p.value;
      errors.push(name + ': ' + p.reason.message);
      return [];
    };
    return {
      source: 'saturn',
      latestEpisodes: collect(latest, 'saturn-latest'),
      topAnime: collect(top, 'saturn-top'),
      newest: collect(newest, 'saturn-newest'),
      errors,
    };
  }
  const [latest, top, cal] = await Promise.allSettled([
    unityLatestEpisodes(),
    unityTopAnime(),
    unityCalendar(),
  ]);
  const errors = [];
  const collect = (p, name) => {
    if (p.status === 'fulfilled') return p.value;
    errors.push(name + ': ' + p.reason.message);
    return [];
  };
  return {
    source: 'unity',
    latestEpisodes: collect(latest, 'unity-latest'),
    topAnime: collect(top, 'unity-top'),
    calendar: collect(cal, 'unity-cal'),
    errors,
  };
}

module.exports = {
  configureCatalog,
  domains,
  fetchText,
  fetchJson,
  searchAll,
  latestReleases,
  episodeMarkers,
  home,
  unitySearch,
  unityLatestEpisodes,
  unityTopAnime,
  unityArchive,
  unityCalendar,
  unityEpisodes,
  unityEpisodeSummary,
  unityDetails,
  unityStreamFor,
  saturnSearch,
  saturnFilter,
  saturnLatestEpisodes,
  saturnToplist,
  saturnNewest,
  saturnOngoing,
  saturnDetails,
  saturnEpisodes,
  saturnResolveStream,
  decodeEntities,
};
