'use strict';

const { plainText } = require('./catalog-parser');
const { defaults, providerOrigin } = require('./source-domains');

const source = 'streamingcommunity';
const detail = /^\/it\/titles\/([1-9]\d{0,11})-([a-z0-9][a-z0-9_-]{0,299})(?:\/season-([1-9]\d{0,3}))?$/;
const positive = value => Number.isSafeInteger(value) && value > 0;
const number = value => positive(value) && value <= 9999;
const text = (value, limit) => typeof value === 'string' ? plainText(value, limit) : '';
const list = value => Array.isArray(value) ? value : [];

function validDetail(path, type) {
  const match = typeof path === 'string' && detail.exec(path);
  return !!match && (type === 'tv' || (type === 'film' && !match[3]));
}

// I dati pubblici sono JSON in un attributo del contenitore principale.
// Decodifica le entità una sola volta, senza eseguire il codice della pagina.
function decode(attribute) {
  const named = { amp: '&', apos: "'", quot: '"', lt: '<', gt: '>' };
  return attribute.replace(/&(amp|quot|apos|lt|gt|#\d{1,7}|#x[\da-f]{1,6});/gi, (_, entity) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()];
    const n = Number(entity.slice(1).replace(/^x/i, '0x'));
    return n <= 0x10ffff && !(n >= 0xd800 && n <= 0xdfff) ? String.fromCodePoint(n) : '';
  });
}

function visible(html) {
  return html.replace(/<(script|style|iframe|template|noscript)\b[\s\S]*?(?:<\/\1\s*>|$)|<!--[\s\S]*?(?:-->|$)/gi, '');
}

function readPage(html) {
  if (typeof html !== 'string' || html.length > 4 * 1024 * 1024) return null;
  for (const [tag] of visible(html).matchAll(/<div\b[^<>]*>/gi)) {
    if (!/\sid=["']app["']/i.test(tag)) continue;
    const attr = /\sdata-page=(?:"([^"]+)"|'([^']+)')/i.exec(tag);
    if (!attr) return null;
    try {
      const { component, props, url } = JSON.parse(decode(attr[1] || attr[2]));
      if (typeof component !== 'string' || !props || typeof props !== 'object' || Array.isArray(props)) return null;
      const { sliders, title, titles, totalCount, loadedSeason, genres, sortBy } = props;
      return { component, url, props: { sliders, title, titles, totalCount, loadedSeason, genres, sortBy } };
    } catch { return null; }
  }
  return null;
}

function image(row, kind, origin) {
  const candidates = list(row.images).filter(entry => entry?.type === kind &&
    (entry.imageable_type == null || entry.imageable_type === 'title') &&
    (entry.imageable_id == null || entry.imageable_id === row.id) &&
    typeof entry.filename === 'string' && /^[\w-]{1,128}\.(?:webp|jpe?g|png|avif)$/i.test(entry.filename));
  const file = candidates.find(entry => entry.lang === 'it') || candidates[0];
  if (file) return 'https://cdn.' + new URL(origin).hostname.replace(/^www\./, '') + '/images/' + file.filename;
}

function names(values, limit) {
  const all = list(values).slice(0, 100).map(row => text(row?.name, 100)).filter(Boolean);
  return [...new Set(all)].slice(0, limit);
}

function fromTitle(row, origin = defaults[source]) {
  if (!row || !positive(row.id) || typeof row.slug !== 'string' || row.slug.length > 300 ||
      row.public === false || row.public === 0 || row.coming_soon === true || row.coming_soon === 1) return;
  const type = row.type === 'movie' ? 'film' : row.type === 'tv' ? 'tv' : null;
  const title = text(row.name, 160);
  const detailPath = '/it/titles/' + row.id + '-' + row.slug;
  if (!title || !type || !/^[a-z0-9][a-z0-9_-]*$/.test(row.slug) || !validDetail(detailPath, type)) return;
  try { origin = providerOrigin(source, origin); } catch { return; }
  const item = { type, title, detailPath };
  // Per le serie l'ultima puntata trasmessa non indica l'anno di uscita.
  const date = row.release_date || (type === 'film' && row.last_air_date);
  if (typeof date === 'string' && /^(?:18[89]\d|19\d\d|20\d\d)-\d\d-\d\d$/.test(date)) item.year = Number(date.slice(0, 4));
  const score = typeof row.score === 'string' || typeof row.score === 'number' ? Number(row.score) : 0;
  if (score > 0 && score <= 10) item.rating = score;
  if (positive(row.runtime) && row.runtime < 1000) item.runtime = row.runtime + ' min';
  const plot = text(row.plot, 600);
  if (plot) item.description = plot;
  const genre = names(row.genres, 5).join(' / ');
  if (genre) item.genre = genre;
  const poster = image(row, 'poster', origin);
  const backdrop = image(row, 'background', origin) || image(row, 'cover', origin);
  if (poster) item.poster = poster;
  if (backdrop) item.backdrop = backdrop;
  return item;
}

function parse(html, origin, homeOnly = false) {
  const page = readPage(html);
  if (!page) return [];
  const { component, props } = page;
  if (!homeOnly && component === 'Titles/Browse') {
    return list(props.titles).slice(0, 500).map(row => fromTitle(row, origin)).filter(Boolean);
  }
  const type = component === 'Home/Movies' ? 'film' : component === 'Home/Shows' ? 'tv' : null;
  if (component !== 'Home/Home' && (homeOnly || !type)) return [];
  const rows = new Map();
  for (const slider of list(props.sliders).slice(0, 50)) {
    const section = text(slider?.label, 70);
    for (const row of list(slider?.titles).slice(0, 100)) {
      const item = fromTitle(row, origin);
      if (!item || (type && item.type !== type)) continue;
      if (!rows.has(row.id)) rows.set(row.id, item);
      const current = rows.get(row.id);
      if (current.detailPath !== item.detailPath || current.type !== item.type) continue;
      if (section) {
        current.sections ||= [];
        if (!current.sections.includes(section)) current.sections.push(section);
      }
      if (slider.name === 'top10' && positive(row.top10_index) && row.top10_index <= 10) current.rank = row.top10_index;
      if (props.title?.id === row.id && props.title.slug === row.slug) {
        current.featured = true;
        const description = text(props.title.plot, 600);
        if (description) current.description = description;
        const genre = names(props.title.genres, 5).join(' / ');
        if (genre) current.genre = genre;
      }
    }
  }
  return [...rows.values()].slice(0, 500);
}

function metadata(row, item) {
  const result = {};
  for (const key of ['year', 'rating', 'runtime', 'poster', 'backdrop']) if (item[key]) result[key] = item[key];
  const description = text(row.plot, 6000);
  const originalTitle = text(row.original_name, 160);
  if (description) result.description = description;
  if (originalTitle) result.originalTitle = originalTitle;
  for (const [key, values, limit] of [['genres', row.genres, 8], ['cast', row.main_actors, 12], ['directors', row.main_directors, 6]]) {
    const entries = names(values, limit);
    if (entries.length) result[key] = entries;
  }
  return result;
}

function parseTitle(html, origin, path, type) {
  const empty = { episodes: [], metadata: {}, seasonPaths: [] };
  if (!validDetail(path, type)) return empty;
  try { origin = providerOrigin(source, origin); } catch { return empty; }
  const page = readPage(html);
  if (page?.component !== 'Titles/Title' || (page.url != null && page.url !== path)) return empty;
  const { title: row, loadedSeason } = page.props;
  const item = fromTitle(row, origin);
  const [, id, slug, season] = detail.exec(path);
  if (!item || item.type !== type || String(row.id) !== id || row.slug !== slug) return empty;
  const markup = visible(html);
  for (const [tag] of markup.matchAll(/<link\b[^<>]{1,2048}>/gi)) {
    if (!/\srel=["']canonical["']/i.test(tag)) continue;
    const href = /\shref=["']([^"']+)["']/i.exec(tag)?.[1];
    if (![path, origin + path, item.detailPath, origin + item.detailPath].includes(href)) return empty;
  }
  const result = { ...empty, metadata: metadata(row, item) };
  const watch = '/it/watch/' + id;
  const link = [...markup.matchAll(/<a\b[^<>]{1,4096}>/gi)].some(([tag]) => {
    const href = /\shref=["']([^"']+)["']/i.exec(tag)?.[1];
    return (href === watch || href === origin + watch) && !/\s(?:download|hidden)(?:\s|=|>)/i.test(tag);
  });
  const target = origin + watch;
  if (type === 'film') {
    if (link && positive(row.scws_id)) result.episodes.push({ season: 1, episode: 1, title: item.title, target, mediaId: row.scws_id });
    return result;
  }

  // Il titolo dichiara tutte le stagioni, ma solo quella caricata contiene
  // le puntate. Non creare episodi dal conteggio e non confondere i due ID.
  const seasons = list(row.seasons).filter(s => positive(s?.id) && number(s.number) && s.title_id === row.id);
  if (loadedSeason?.title_id !== row.id || !number(loadedSeason.number) ||
      (season && Number(season) !== loadedSeason.number) ||
      !seasons.some(s => s.id === loadedSeason.id && s.number === loadedSeason.number)) return result;
  result.seasonPaths = [...new Set(seasons.filter(s => s.number !== loadedSeason.number && s.episodes_count !== 0)
    .map(s => item.detailPath + '/season-' + s.number))];
  const seen = new Set();
  for (const ep of list(loadedSeason.episodes)) {
    if (ep?.season_id !== loadedSeason.id || !number(ep.number) || !positive(ep.id) || !positive(ep.scws_id) || seen.has(ep.number)) continue;
    seen.add(ep.number);
    result.episodes.push({ season: loadedSeason.number, episode: ep.number, title: text(ep.name, 160) || 'Episodio ' + ep.number,
      target: target + '?e=' + ep.id, mediaId: ep.scws_id });
  }
  result.episodes.sort((a, b) => a.episode - b.episode);
  return result;
}

module.exports = { readPage, fromTitle, validDetail, parse, parseTitle };
