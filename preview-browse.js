'use strict';

const { providerOrigin } = require('./source-domains');
const { plainText, posterURL, wordPressEuro, validSlug } = require('./catalog-parser');

const genres = {
  azione: 'Azione', commedia: 'Commedia', drammatico: 'Drammatico',
  fantascienza: 'Fantascienza', horror: 'Horror', thriller: 'Thriller',
};
const sections = ['latest', 'views', 'cinema', 'novita', ...Object.keys(genres)];
const size = 30;
const maxPage = 1500;
const maxBytes = 2 * 1024 * 1024;
const empty = { items: [], hasMore: false, total: 0 };

function parameters({ source, q = '', type = 'all', section = 'latest', page = 1 } = {}) {
  if (!['altadefinizione', 'eurostreaming'].includes(source) || !['all', 'film', 'tv'].includes(type) ||
      !sections.includes(section) || typeof q !== 'string' || q.length > 120 || /[\x00-\x1f\x7f-\x9f]/.test(q) ||
      !['number', 'string'].includes(typeof page) || !/^[1-9]\d{0,3}$/.test(page) || Number(page) > maxPage) {
    throw Object.assign(new TypeError('Parametri del catalogo non validi.'), { statusCode: 400 });
  }
  return { source, type, q: q.trim(), section: q.trim() ? 'latest' : section, page: Number(page) };
}

function text(value, limit) {
  return typeof value === 'string' ? plainText(value, limit) : '';
}

function tmdbImage(file, width) {
  if (typeof file === 'string' && /^\/[\w-]{1,100}\.(?:jpe?g|png|webp)$/i.test(file)) {
    return 'https://image.tmdb.org/t/p/w' + width + file;
  }
}

function detailPath(row, type, euro) {
  if (!validSlug(row.slug)) return;
  if (euro) return (type === 'tv' ? '/serie/' : '/film/') + row.slug;
  const id = row.legacyId ?? row.id;
  if (!['number', 'string'].includes(typeof id) || !/^[1-9]\d{0,11}$/.test(id)) return;
  const genre = Array.isArray(row.genres) ? text(row.genres[0], 50) : '';
  const category = type === 'tv' ? 'serie-tv' : genre.toLowerCase().normalize('NFD')
    .replace(/\p{M}/gu, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
  if (category) return '/' + category + '/' + id + '-' + row.slug + '-streaming.html';
}

// Le risposte JSON vengono ridotte agli stessi metadati delle schede HTML.
function fromJSON(row, origin, euro) {
  if (!row || typeof row !== 'object') return;
  const kind = euro ? row.type : row.kind;
  const type = kind === 'movie' ? 'film' : kind === (euro ? 'serie' : 'series') ? 'tv' : null;
  const title = text(row.title, 160);
  if (!type || !title) return;
  const item = { type, title };
  const detail = detailPath(row, type, euro);
  if (detail) item.detailPath = detail;
  const year = euro ? text(row.release_date, 10).slice(0, 4) : row.year;
  if (['string', 'number'].includes(typeof year) && /^(?:18[89]\d|19\d\d|20\d\d)$/.test(year)) item.year = Number(year);
  const rating = Number(euro ? row.vote_average : row.rating);
  if (rating > 0 && rating <= 10) item.rating = rating;
  const description = text(euro ? row.overview : row.plot, 600);
  if (description) item.description = description;
  if (Number.isSafeInteger(row.durationMin) && row.durationMin > 0 && row.durationMin < 1000) {
    item.runtime = row.durationMin + ' min';
  }
  if (Array.isArray(row.genres)) {
    const genre = row.genres.slice(0, 5).map(g => text(g, 40)).filter(Boolean).join(' / ');
    if (genre) item.genre = genre;
  }
  let poster, backdrop;
  if (euro) {
    poster = tmdbImage(row.poster_path, 500);
    try {
      const paths = JSON.parse(row.backdrop_paths);
      if (Array.isArray(paths)) backdrop = tmdbImage(paths[0], 780);
    } catch { /* Lo sfondo è facoltativo. */ }
  } else {
    if (typeof row.posterUrl === 'string') poster = posterURL(row.posterUrl, origin);
    if (typeof row.backdropUrl === 'string') backdrop = posterURL(row.backdropUrl, origin);
  }
  if (poster) item.poster = poster;
  if (backdrop) item.backdrop = backdrop;
  return item;
}

function filter(items, type) {
  return type === 'all' ? items : items.filter(row => row.type === type);
}

function localPage(items, page) {
  const end = page * size;
  return { items: items.slice(end - size, end), hasMore: items.length > end, total: items.length };
}

// Confronta il link pagina successiva solo con il percorso pubblico atteso.
// Non seguiamo mai URL arbitrari ricevuti nell'HTML.
function hasNext(html, origin, path) {
  for (const [anchor] of html.matchAll(/<a\b[^<>]{1,2048}>/gi)) {
    if (!/\s(?:rel=["']next["']|class=["']next page-numbers["'])/i.test(anchor)) continue;
    const href = anchor.match(/\shref=["']([^"']{1,512})["']/i)?.[1];
    if (href === path || href === origin + path) return true;
  }
  return false;
}

function createBrowse({ read, domains, parse }) {
  // Conserviamo solo le schede già verificate e condividiamo le richieste uguali.
  const cache = new Map();
  let active = 0;
  async function load(source, origin, path, decode, body, allowEnd = false) {
    const url = origin + path;
    const key = url + '\n' + (body || '');
    const found = cache.get(key);
    if (found && found.expires > Date.now()) return found.task;
    if (active >= 12) throw new Error('busy');
    if (cache.size >= 48) cache.delete(cache.keys().next().value);
    const opts = { source, timeout: 8500, maxBytes, maxRedirects: 0 };
    if (body) Object.assign(opts, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    active++;
    const entry = { expires: Date.now() + 180000 };
    entry.task = Promise.resolve().then(() => read(url, opts)).then(response => {
      // Alcune liste terminate rimandano alla home anziché restituire una pagina vuota.
      if (allowEnd && [301, 302, 307, 308].includes(response.status) &&
          ['/', origin + '/'].includes(response.headers?.location)) return empty;
      if (response.status !== 200 || typeof response.text !== 'string' ||
          Buffer.byteLength(response.text) > maxBytes) throw new Error('unavailable');
      return decode(response.text);
    }).catch(error => {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    }).finally(() => { active--; });
    cache.set(key, entry);
    return entry.task;
  }

  async function alta({ source, origin, q, type, section, page }) {
    if (section === 'novita') return empty;
    if (section === 'cinema') {
      if (type === 'tv' || page !== 1) return empty;
      const items = await load(source, origin, '/cinema', html => parse(source, html, origin));
      if (!items.length) throw new Error('catalog');
      return { items: filter(items, 'film'), hasMore: false };
    }
    const offset = (page - 1) * size;
    const params = new URLSearchParams({ offset, limit: size });
    if (type !== 'all') params.set('tipo', type === 'tv' ? 'Serie TV' : 'Film');
    if (genres[section]) params.set('genere', genres[section]);
    if (q) params.set('q', q);
    if (section === 'views') params.set('sort', 'Views');
    if (page === 1) params.set('count', 1);
    return load(source, origin, '/api/v1/web/archive?' + params, body => {
      const data = JSON.parse(body);
      if (data?.ok !== true || !Array.isArray(data.items) || data.items.length > size) throw new Error('catalog');
      const items = filter(data.items.map(row => fromJSON(row, origin, false)).filter(Boolean), type);
      const total = Number.isSafeInteger(data.count) && data.count >= 0 ? data.count : undefined;
      const more = total == null ? data.items.length === size : offset + data.items.length < total;
      return { items, hasMore: data.items.length > 0 && more, ...(total == null ? {} : { total }) };
    });
  }

  async function euro({ source, origin, q, section, page }) {
    const type = 'tv';
    if (wordPressEuro(origin)) {
      // Questa edizione pubblica solo l'archivio delle serie. La pagina Film
      // rimanda a un altro sito e non contiene un elenco dello stesso dominio.
      if (!['latest', 'novita'].includes(section)) return empty;
      const base = q || section === 'novita' ? '/' : '/category/serie-tv-archive/';
      const search = q ? '?' + new URLSearchParams({ s: q }) : '';
      const route = n => base + (n === 1 ? '' : 'page/' + n + '/') + search;
      const result = await load(source, origin, route(page), html => {
        const items = parse(source, html, origin);
        if (!items.length && !(q && /<ul\b[^<>]*class=["']recent-posts["'][^<>]*>\s*<\/ul>/i.test(html))) {
          throw new Error('catalog');
        }
        return { items, hasMore: hasNext(html, origin, route(page + 1)) };
      });
      return { ...result, items: filter(result.items, type) };
    }
    if (q) {
      const form = JSON.stringify({ host: new URL(origin).hostname, locale: 'it', searchTerm: q });
      const items = await load(source, origin, '/search-route', body => {
        const { data } = JSON.parse(body);
        if (!Array.isArray(data) || data.length > 300) throw new Error('catalog');
        return data.map(row => fromJSON(row, origin, true)).filter(Boolean);
      }, form);
      return localPage(filter(items, type), page);
    }
    if (section === 'cinema') return empty;
    if (section === 'novita') {
      const items = await load(source, origin, '/novita', html => parse(source, html, origin));
      if (!items.length) throw new Error('catalog');
      return localPage(filter(items, type), page);
    }
    const popular = section === 'views';
    const root = popular ? '/popolare' : '/serie';
    const slug = section === 'drammatico' ? 'drammatiche' : section;
    const genre = genres[section] ? '/' + slug : '';
    const query = popular ? '?media_type=series' : '';
    const route = n => root + genre + (n === 1 ? '' : '/page/' + n) + query;
    const batch = n => load(source, origin, route(n), html => {
      const items = parse(source, html, origin);
      if (!items.length) throw new Error('catalog');
      return { items: filter(items, type), hasMore: hasNext(html, origin, route(n + 1)) };
    }, undefined, n > 1);
    if (section !== 'latest') return batch(page);
    // Le pagine /serie raggruppano centinaia di titoli per genere.
    // Manteniamo piccole le pagine locali e deduciamo la successiva dal sito.
    for (let n = 1; n <= 6; n++) {
      const batchPage = await batch(n);
      const pages = Math.ceil(batchPage.items.length / size);
      if (page <= pages) {
        const local = localPage(batchPage.items, page);
        return { items: local.items, hasMore: local.hasMore || (batchPage.hasMore && n < 6) };
      }
      if (!batchPage.hasMore) break;
      page -= pages;
    }
    return empty;
  }

  return async function browse(input) {
    const args = parameters(input || {});
    const { source, page } = args;
    // I film vengono cercati e sfogliati esclusivamente su Altadefinizione.
    if (source === 'eurostreaming' && args.type === 'film') return { source, page, ok: true, ...empty };
    try {
      const status = await domains.check(source);
      if (!status.ok || !status.origin) throw new Error('offline');
      const origin = providerOrigin(source, status.origin);
      const reader = source === 'altadefinizione' ? alta : euro;
      const result = await reader({ ...args, origin });
      let items = result.items;
      if (args.q) {
        const term = args.q.toLocaleLowerCase('it');
        const exact = item => Number(item.title.toLocaleLowerCase('it') === term);
        items = [...result.items].sort((a, b) => exact(b) - exact(a));
      }
      return { source, page, ok: true, ...result, items, hasMore: page < maxPage && result.hasMore };
    } catch {
      return { source, page, items: [], hasMore: false, ok: false, error: 'Catalogo non disponibile. Riprova tra poco.' };
    }
  };
}

module.exports = { createBrowse };
