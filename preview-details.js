'use strict';

const { providerOrigin } = require('./source-domains');
const { plainText, wordPressEuro, posterURL } = require('./catalog-parser');

function validDetail(source, path, type) {
  if (!['film', 'tv'].includes(type) || typeof path !== 'string' || path.length > 512) return false;
  if (source === 'eurostreaming') {
    return /^\/[a-z\d][a-z\d-]{0,199}\/$/i.test(path) &&
      !/^\/(?:wp-|login|account|accedi|(?:cdn-cgi|film|page|category|tag|feed|author|search)\/$)/i.test(path);
  }
  if (source !== 'altadefinizione') return false;
  const match = path.match(/^\/([a-z\d][\w-]*)\/[1-9]\d{0,14}-[\w-]+-streaming\.html$/i);
  return !!match && (type === 'tv' || !/^serie(?:-tv)?$/i.test(match[1]));
}

function attributes(tag) {
  const attrs = Object.create(null);
  for (const match of tag.matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    attrs[match[1].toLowerCase()] = match[2] ?? match[3];
  }
  return attrs;
}

function canonicalMatches(page, source, origin, path, type) {
  for (const [tag] of page.matchAll(/<link\b[^<>]*>/gi)) {
    const { rel, href } = attributes(tag);
    if (!rel?.toLowerCase().split(/\s+/).includes('canonical')) continue;
    if (!href) return false;
    const canonical = href.startsWith(origin + '/') ? href.slice(origin.length) : href;
    if (!validDetail(source, canonical, type)) return false;
    // Un banner della serie può usare il genere al posto di /serie-tv/.
    const identity = value => source === 'altadefinizione' ? value.split('/')[2] : value;
    if (identity(path) !== identity(canonical)) return false;
  }
  return true;
}

function positive(number) {
  return Number.isInteger(number) && number > 0 && number <= 9999;
}

// Leggi solo il valore JSON richiesto. Le parentesi nelle trame e nei nomi
// dei personaggi non devono interrompere il riconoscimento del campo.
function jsonField(data, pattern) {
  const match = pattern.exec(data);
  if (!match) return;
  const start = match.index + match[0].length;
  const open = data[start], close = open === '[' ? ']' : '}';
  let depth = 0, quoted = false;
  for (let i = start; i < data.length; i++) {
    const char = data[i];
    if (quoted && char === '\\') { i++; continue; }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === open) depth++;
    if (char === close && --depth === 0) {
      try { return JSON.parse(data.slice(start, i + 1)); } catch { return; }
    }
  }
}

function publicDetails(html, path, type) {
  const [, id, slug] = /^\/[^/]+\/(\d+)-([\w-]+)-streaming\.html$/i.exec(path) || [];
  const kind = type === 'film' ? 'movie' : 'series';
  const details = { item: {}, seasons: [] };
  for (const [, body] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const call = body.trim().match(/^self\.__next_f\.push\(([\s\S]*)\);?$/);
    if (!call) continue;
    try {
      const payload = JSON.parse(call[1]);
      if (payload?.[0] !== 1 || typeof payload[1] !== 'string') continue;
      // La pagina contiene anche i suggerimenti e i dati di singoli episodi.
      // Solo l'oggetto item della scheda richiesta è una fonte di metadati.
      const item = jsonField(payload[1], /"item"\s*:\s*(?=\{)/);
      if (item && Number.isSafeInteger(item.id) && String(item.id) === id && item.kind === kind && (!item.slug || item.slug === slug)) {
        details.item = item;
      }
      if (type === 'tv' && !details.seasons.length) {
        const seasons = jsonField(payload[1], /"seasons"\s*:\s*(?=\[)/);
        if (Array.isArray(seasons)) details.seasons = seasons;
      }
      if (details.item.id && (type === 'film' || details.seasons.length)) break;
    } catch { /* Il menu delle puntate rimane disponibile anche con dati incompleti. */ }
  }
  return details;
}

function altaDetails(page, seasons, target, type, context) {
  const movie = type === 'film';
  const player = [...page.matchAll(/<iframe\b[^<>]{1,2048}>/gi)].map(([tag]) => attributes(tag)).find(frame => {
    if (!/ - Player$/i.test(frame.title) || frame.srcdoc !== undefined) return false;
    return movie ? /^https:\/\/v\.vidxgo\.co\/\d{1,15}(?:\?se=[01])?$/.test(frame.src)
      : /^https:\/\/v\.vidxgo\.co\/\d{1,15}\/[1-9]\d{0,3}\/[1-9]\d{0,3}(?:\?se=[01])?$/.test(frame.src);
  });
  if (!player) return [];
  context.embed = player.src;
  if (movie) return [{ season: 1, episode: 1, title: plainText(player.title.slice(0, -9), 160) || 'Film', target }];
  const rows = new Map();
  function add(season, episode, name) {
    if (!positive(season) || !positive(episode)) return;
    const key = season + ':' + episode;
    if (rows.has(key)) return;
    const title = typeof name === 'string' && plainText(name, 160);
    rows.set(key, { season, episode, title: title || 'Episodio ' + episode, target });
  }
  for (const season of seasons) {
    if (!Array.isArray(season?.episodes)) continue;
    for (const episode of season.episodes) add(season.number, episode?.number, episode?.title);
  }
  for (const [, season, episode] of page.matchAll(/<span\b[^<>]*?\sdata-episode=["'](\d{1,4})-(\d{1,4})["'][^<>]*>/gi)) {
    add(Number(season), Number(episode));
  }
  return [...rows.values()];
}

function label(html) {
  return plainText(html.replace(/<[^<>]*>/g, ' ').replace(/&times;/gi, '×'), 500);
}

function watchLink(row) {
  for (const [, tag, text] of row.matchAll(/(<a\b[^<>]{0,2048}>)([\s\S]{1,512}?)<\/a\s*>/gi)) {
    if (!/^max\s*stream$/i.test(label(text)) || /\s(?:download|hidden)(?:\s|=|>)/i.test(tag)) continue;
    const link = attributes(tag);
    if (link['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(link.style)) continue;
    if (/^https:\/\/uprot\.net\/msf\/[a-zA-Z0-9]+$/.test(link.href)) return link.href;
  }
}

function euroDetails(page, type) {
  const rows = new Map();
  let priority = 1;
  for (const row of page.split(/<br\b[^>]*>|<\/(?:p|div|li|tr|h[1-6])\s*>/i)) {
    const prefix = label(row.split(/<a\b/i, 1)[0]);
    if (/su-spoiler-title/i.test(row) || /\bstagione\b/i.test(prefix)) {
      priority = /\bsub[\s-]*ita\b/i.test(prefix) ? 0 : /\bita\b/i.test(prefix) ? 2 : 1;
    }
    const part = prefix.match(/^(\d{1,4})\s*[x×]\s*(\d{1,4})(?!\d)(.*)$/i);
    if (type === 'tv' ? !part : part) continue;
    const target = watchLink(row);
    if (!target) continue;
    const season = part ? Number(part[1]) : 1;
    const episode = part ? Number(part[2]) : 1;
    if (!positive(season) || !positive(episode)) continue;
    const key = season + ':' + episode;
    if (rows.get(key)?.priority >= priority) continue;
    const title = part ? part[3].replace(/^[\s:–—|-]+|[\s:–—|-]+$/g, '').slice(0, 160) || 'Episodio ' + episode : 'Film';
    rows.set(key, { priority, item: { season, episode, title, target } });
  }
  return [...rows.values()].map(row => row.item);
}

// I dati della scheda e la disponibilità degli episodi sono indipendenti.
// Le pagine possono avere una trama anche se il video non è disponibile.
function titleMetadata(page, origin, source, item = {}) {
  const clean = (html, length = 2400) => plainText((html || '').replace(/<[^<>]*>/g, ' '), length);
  const out = {};
  if (source === 'altadefinizione') {
    const body = page.match(/<section\b[^>]*\bid=["']movie-details["'][^>]*>([\s\S]{1,95000}?)<\/section>/i)?.[1] || page;
    const text = (value, limit = 160) => {
      if (typeof value !== 'string') return '';
      const result = clean(value, limit);
      return /^(?:\$[\w:]+|null|n[/.]?d\.?|n\/a|[-–—])$/i.test(result) ? '' : result;
    };
    // Il contenitore della trama può essere vuoto. Un minimo di un carattere
    // ingloberebbe il tag di chiusura e la prima etichetta della scheda.
    const plot = body.match(/<div\b[^>]*class=["'][^"']*\bmovie_entry-plot\b[^"']*["'][^>]*>([\s\S]{0,8500}?)<\/div>/i)?.[1];
    const synopsis = [text(plot, 6000), text(item.plot, 6000)]
      .filter(p => p && !/^(?:(?:anno|genere|regista|regia|cast|paese|titolo originale|trama)\s*:|trama non disponibile\.?$|stai cercando .*streaming)/i.test(p))
      .sort((a, b) => b.length - a.length)[0];
    if (synopsis) out.description = synopsis;
    const fields = new Map();
    for (const [, label, value] of body.matchAll(/>\s*(Anno|Genere|Regista|Regia|Cast|Paese|Titolo originale)\s*:?\s*<\/div>\s*<div\b[^>]*>([\s\S]{0,3600}?)<\/div>/gi)) {
      const field = text(value, 2000);
      if (field) fields.set(label.toLowerCase(), field);
    }
    const year = fields.get('anno') || item.year;
    if (['string', 'number'].includes(typeof year) && /^(?:18|19|20)\d{2}$/.test(String(year))) out.year = Number(year);
    const original = text(fields.get('titolo originale') || item.originalTitle);
    if (original) out.originalTitle = original;
    const countries = Array.isArray(item.productionCountries) ? item.productionCountries.map(c => text(c, 80)).filter(Boolean) : [];
    const country = text(fields.get('paese') || item.country) || countries.slice(0, 6)
      .map(c => /^United States(?: of America)?$/.test(c) ? 'Stati Uniti' : c).join(', ');
    if (country) out.country = country;
    function list(key, value, limit) {
      const entries = Array.isArray(value) ? value : text(value, 2000).replace(/\s*\([^()]*\)/g, '').split(',');
      const names = entries.map(name => text(name, 100)).filter(Boolean);
      if (names.length) out[key] = [...new Set(names)].slice(0, limit);
    }
    list('genres', fields.get('genere') || item.genres, 8);
    list('directors', fields.get('regista') || fields.get('regia') || item.director, 6);
    list('cast', fields.get('cast') || item.cast, 12);
    if (Array.isArray(item.creators)) list('creators', item.creators, 6);
    const score = body.match(/<span\b[^>]*class=["'][^"']*\bimdb\b[^"']*["'][^>]*>\s*([\d.,]+)\s*</i)?.[1];
    const rating = Number(score?.replace(',', '.'));
    if (rating > 0 && rating <= 10) out.rating = rating;
    const minutes = body.match(/<span\b[^>]*>\s*(\d{1,3})\s*min\s*<\/span>/i)?.[1];
    if (minutes) out.runtime = minutes + ' min';
    const poster = body.match(/<img\b[^<>]*class=["'][^"']*\bmovie_entry-poster\b[^"']*["'][^<>]*>/i)?.[0];
    const image = poster && posterURL(attributes(poster).src, origin);
    if (image) out.poster = image;
    for (const [tag] of page.matchAll(/<meta\b[^<>]{1,2048}>/gi)) {
      const fields = attributes(tag);
      if (fields.property !== 'og:image') continue;
      const backdrop = posterURL(fields.content, origin);
      if (backdrop) out.backdrop = backdrop;
      break;
    }
  } else {
    const body = page.match(/<div\b[^<>]*class=["']entry-content["'][^<>]*>([\s\S]{1,18000})/i)?.[1] || '';
    const intro = body.split(/<h[3-6]\b|<div\b[^>]*su-spoiler|<hr\b|<a\b[^>]*uprot\.net/i, 1)[0];
    const paragraphs = [...intro.matchAll(/<p\b[^>]*>([\s\S]{1,5500}?)<\/p>/gi)]
      .map(m => clean(m[1])).filter(p => p.length >= 50 && !/streaming|download|sub[-\s]?ita|stagione\s*\d|episodi\s*in|MaxStream/i.test(p));
    // Alcune schede dividono introduzione e sinossi con un pulsante "Leggi tutto".
    const more = intro.match(/<span\b[^>]*style=["'][^"']*display\s*:\s*none[^"']*["'][^>]*>\s*<span\b[^>]*>([\s\S]{1,6600}?)<\/span>/i)?.[1];
    const full = clean(more?.split(/<a\b/i, 1)[0]);
    if (full.length >= 50) out.description = full;
    else if (paragraphs.length) out.description = paragraphs.join(' ').slice(0, 2400);
    // Un anno nella trama può essere solo l'ambientazione della storia.
    const lead = clean(intro.split(/<span\b[^>]*display\s*:\s*none/i, 1)[0], 900);
    const year = lead.match(/\b(?:serie|film|miniserie)(?: [a-zà-ÿ-]+){0,3} del ((?:19|20)\d{2})\b/i)?.[1];
    if (year) out.year = Number(year);
  }
  return out;
}

function parseTitle(source, html, origin, detailPath, type) {
  if (!validDetail(source, detailPath, type) || typeof html !== 'string' || html.length > 4 * 1024 * 1024) return { episodes: [], metadata: {} };
  try { origin = providerOrigin(source, origin); } catch { return { episodes: [], metadata: {} }; }
  if (source === 'eurostreaming' && !wordPressEuro(origin)) return { episodes: [], metadata: {} };
  const visible = html.replace(/<!--[\s\S]*?(?:-->|$)|<(style|template|noscript|nav|footer|aside)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const page = visible.replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, '');
  if (!canonicalMatches(page, source, origin, detailPath, type)) return { episodes: [], metadata: {} };
  const data = source === 'altadefinizione' ? publicDetails(visible, detailPath, type) : null;
  const context = { metadata: titleMetadata(page, origin, source, data?.item) };
  const rows = data ? altaDetails(page, data.seasons, origin + detailPath, type, context)
    : euroDetails(page, type);
  context.episodes = rows.sort((a, b) => a.season - b.season || a.episode - b.episode);
  return context;
}

function parseDetails(...args) {
  return parseTitle(...args).episodes;
}

module.exports = { validDetail, parseDetails, parseTitle };
