'use strict';

const { providerOrigin, canFailover } = require('./source-domains');
const { plainText, wordPressEuro, validSlug } = require('./catalog-parser');

const { readPage, fromTitle } = require('./streaming-community');

// L'archivio ha generi distinti per i film e le serie d'azione e di fantascienza.
const genres = { azione: 4, commedia: 12, drammatico: 1, fantascienza: 10, horror: 7, thriller: 5 };
const tvGenres = { ...genres, azione: 13, fantascienza: 3 };
const communityPageSize = 60;
const sections = ['latest', 'featured', 'views', 'cinema', 'novita', ...Object.keys(genres)];
const size = 30;
const maxPage = 1500;
const maxBytes = 2 * 1024 * 1024;
const empty = { items: [], hasMore: false, total: 0 };

class InvalidCatalog extends Error {}

function parameters({ source, q = '', type = 'all', section = 'latest', page = 1 } = {}) {
  if (!['streamingcommunity', 'eurostreaming'].includes(source) || !['all', 'film', 'tv'].includes(type) ||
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

// La vecchia edizione di Eurostreaming espone la ricerca come JSON.
function fromEuroJSON(row) {
  if (!row || typeof row !== 'object') return;
  const type = row.type === 'movie' ? 'film' : row.type === 'serie' ? 'tv' : null;
  const title = text(row.title, 160);
  if (!type || !title) return;
  const item = { type, title };
  if (validSlug(row.slug)) item.detailPath = (type === 'tv' ? '/serie/' : '/film/') + row.slug;
  const year = text(row.release_date, 10).slice(0, 4);
  if (/^(?:18[89]\d|19\d\d|20\d\d)$/.test(year)) item.year = Number(year);
  const rating = Number(row.vote_average);
  if (rating > 0 && rating <= 10) item.rating = rating;
  const description = text(row.overview, 600);
  if (description) item.description = description;
  if (Number.isSafeInteger(row.durationMin) && row.durationMin > 0 && row.durationMin < 1000) {
    item.runtime = row.durationMin + ' min';
  }
  if (Array.isArray(row.genres)) {
    const genre = row.genres.slice(0, 5).map(g => text(g, 40)).filter(Boolean).join(' / ');
    if (genre) item.genre = genre;
  }
  const poster = tmdbImage(row.poster_path, 500);
  let backdrop;
  try {
    const paths = JSON.parse(row.backdrop_paths);
    if (Array.isArray(paths)) backdrop = tmdbImage(paths[0], 780);
  } catch { /* Lo sfondo è facoltativo. */ }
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
    const timeout = source === 'streamingcommunity' ? 5000 : 8500;
    const opts = { source, timeout, maxBytes, maxRedirects: 0 };
    if (body) Object.assign(opts, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body });
    active++;
    const entry = { expires: Date.now() + 180000 };
    entry.task = Promise.resolve().then(() => read(url, opts)).then(response => {
      // Alcune liste terminate rimandano alla home anziché restituire una pagina vuota.
      if (allowEnd && [301, 302, 307, 308].includes(response.status) &&
          ['/', origin + '/'].includes(response.headers?.location)) return empty;
      if (response.status !== 200) {
        throw Object.assign(new Error('unavailable'), { status: response.status, location: response.headers?.location });
      }
      if (typeof response.text !== 'string' || Buffer.byteLength(response.text) > maxBytes) {
        throw new InvalidCatalog();
      }
      return decode(response.text);
    }).catch(error => {
      if (cache.get(key) === entry) cache.delete(key);
      throw error;
    }).finally(() => { active--; });
    cache.set(key, entry);
    return entry.task;
  }

  async function community({ source, origin, q, type, section, page }) {
    if (section === 'featured' || section === 'cinema' || section === 'novita') {
      if (page !== 1 || (section === 'featured' && type === 'all') ||
          (section === 'cinema' && type === 'tv') || (section === 'novita' && type === 'film')) return empty;
      const tv = section === 'novita' || type === 'tv';
      const kind = tv ? 'tv' : 'film';
      // Vetrina e novità di una sezione condividono la stessa risposta.
      const shelf = await load(source, origin, tv ? '/it/tv-shows' : '/it/movies', html => {
        const data = readPage(html);
        const sliders = data?.props?.sliders;
        if (data?.component !== (tv ? 'Home/Shows' : 'Home/Movies') || !Array.isArray(sliders)) {
          throw new InvalidCatalog();
        }
        const featured = filter(parse(source, html, origin), kind);
        // Una vetrina valida può non avere ancora titoli pubblicati.
        if (!featured.length && !sliders.every(row => Array.isArray(row?.titles) && !row.titles.length)) {
          throw new InvalidCatalog();
        }
        const rows = sliders.find(row => row?.name === 'latest')?.titles;
        const recent = Array.isArray(rows) && rows.length <= communityPageSize
          ? rows.map(row => fromTitle(row, origin)).filter(item => item?.type === kind) : null;
        return { featured, recent };
      });
      const items = section === 'featured' ? shelf.featured : shelf.recent;
      if (!items) throw new InvalidCatalog();
      return { items, hasMore: false };
    }
    const params = new URLSearchParams();
    if (page > 1) {
      params.set('lang', 'it');
      params.set('page', page);
    }
    if (section === 'views') params.set('sort', 'views');
    if (type !== 'all') params.set('type', type === 'film' ? 'movie' : 'tv');
    const genre = (type === 'tv' ? tvGenres : genres)[section];
    if (genre) params.set('genre[]', genre);
    if (q) params.set('search', q);
    const path = '/it/archive' + (params.size ? '?' + params : '');
    return load(source, origin, path, html => {
      const data = readPage(html);
      const { titles, totalCount: total } = data?.props || {};
      if (data?.component !== 'Titles/Browse' || !Array.isArray(titles) || titles.length > communityPageSize ||
          !Number.isSafeInteger(total) || total < titles.length) throw new InvalidCatalog();
      const items = filter(titles.map(row => fromTitle(row, origin)).filter(Boolean), type);
      if (titles.length && !items.length) throw new InvalidCatalog();
      return { items, total, hasMore: titles.length > 0 && page * communityPageSize < total };
    });
  }

  async function browseCommunity(args, origin) {
    const current = () => domains.state?.[args.source];
    let next;
    try {
      const result = await community({ ...args, origin });
      // Anche una risposta valida può arrivare dopo un cambio nelle impostazioni.
      next = current();
      if (!next || next.origin === origin) {
        if (next?.ok === false) throw new Error('offline');
        return { ...result, origin };
      }
    } catch (error) {
      const { status, location } = error || {};
      const redirect = [301, 302, 303, 307, 308].includes(status);
      if (redirect) {
        // Il redirect suggerisce solo un dominio. La verifica della home spetta al registro.
        if (typeof location !== 'string' || location.length > 2048 || /[\\\s\x00-\x1f\x7f]/.test(location)) throw error;
        const candidate = providerOrigin(args.source, location.startsWith('//') ? 'https:' + location : location, true);
        if (candidate === origin) throw error;
      } else if (!(error instanceof InvalidCatalog) && !canFailover(error, status)) {
        throw error;
      }
      next = current();
      if (!next || next.origin === origin) {
        if (typeof domains.failover !== 'function') throw error;
        next = redirect ? await domains.failover(args.source, origin, location) : await domains.failover(args.source, origin);
      }
    }
    if (!next?.ok || !next.origin) throw new Error('offline');
    const replacement = providerOrigin(args.source, next.origin);
    if (replacement === origin) throw new Error('offline');
    // Una sola ripetizione, ricreando anche gli URL delle immagini sul nuovo dominio.
    const result = await community({ ...args, origin: replacement });
    const active = current();
    if (active && (!active.ok || active.origin !== replacement)) throw new Error('offline');
    return { ...result, origin: replacement };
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
        return data.map(fromEuroJSON).filter(Boolean);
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
    // I film vengono cercati e sfogliati esclusivamente su StreamingCommunity.
    if (source === 'eurostreaming' && (args.type === 'film' || args.section === 'featured')) {
      return { source, page, ok: true, ...empty };
    }
    try {
      const status = await domains.check(source);
      if (!status.ok || !status.origin) throw new Error('offline');
      const origin = providerOrigin(source, status.origin);
      const result = source === 'streamingcommunity' ? await browseCommunity(args, origin) : await euro({ ...args, origin });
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
