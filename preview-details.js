'use strict';

const { providerOrigin } = require('./source-domains');
const { plainText, wordPressEuro } = require('./catalog-parser');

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

// Leggi soltanto i dati JSON della lista delle stagioni. Il resto della pagina
// può contenere testo arbitrario, incluse parentesi e virgolette nelle trame.
function seasonsInData(data) {
  const match = /"seasons"\s*:\s*(?=\[)/.exec(data);
  if (!match) return [];
  const start = match.index + match[0].length;
  let depth = 0, quoted = false;
  for (let i = start; i < data.length; i++) {
    const char = data[i];
    if (quoted && char === '\\') { i++; continue; }
    if (char === '"') quoted = !quoted;
    if (quoted) continue;
    if (char === '[') depth++;
    if (char === ']' && --depth === 0) return JSON.parse(data.slice(start, i + 1));
  }
  return [];
}

function publicSeasons(html) {
  for (const [, body] of html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script\s*>/gi)) {
    const call = body.trim().match(/^self\.__next_f\.push\(([\s\S]*)\);?$/);
    if (!call) continue;
    try {
      const payload = JSON.parse(call[1]);
      if (payload?.[0] !== 1 || typeof payload[1] !== 'string') continue;
      const seasons = seasonsInData(payload[1]);
      if (seasons.length) return seasons;
    } catch { /* Il menu delle puntate rimane disponibile anche con dati incompleti. */ }
  }
  return [];
}

function altaDetails(page, html, target, type) {
  const movie = type === 'film';
  const player = [...page.matchAll(/<iframe\b[^<>]{1,2048}>/gi)].map(([tag]) => attributes(tag)).find(frame => {
    if (!/ - Player$/i.test(frame.title) || frame.srcdoc !== undefined) return false;
    return movie ? /^https:\/\/v\.vidxgo\.co\/\d{1,15}(?:\?se=[01])?$/.test(frame.src)
      : /^https:\/\/v\.vidxgo\.co\/\d{1,15}\/[1-9]\d{0,3}\/[1-9]\d{0,3}(?:\?se=[01])?$/.test(frame.src);
  });
  if (!player) return [];
  // L'unica destinazione è la scheda pubblica con i suoi controlli.
  if (movie) return [{ season: 1, episode: 1, title: plainText(player.title.slice(0, -9), 160) || 'Film', target }];
  const rows = new Map();
  function add(season, episode, name) {
    if (!positive(season) || !positive(episode)) return;
    const key = season + ':' + episode;
    if (rows.has(key)) return;
    const title = typeof name === 'string' && plainText(name, 160);
    rows.set(key, { season, episode, title: title || 'Episodio ' + episode, target });
  }
  for (const season of publicSeasons(html)) {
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

function parseDetails(source, html, origin, detailPath, type) {
  if (!validDetail(source, detailPath, type) || typeof html !== 'string' || html.length > 4 * 1024 * 1024) return [];
  try { origin = providerOrigin(source, origin); } catch { return []; }
  if (source === 'eurostreaming' && !wordPressEuro(origin)) return [];
  const visible = html.replace(/<!--[\s\S]*?(?:-->|$)|<(style|template|noscript|nav|footer|aside)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const page = visible.replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, '');
  if (!canonicalMatches(page, source, origin, detailPath, type)) return [];
  const rows = source === 'altadefinizione' ? altaDetails(page, visible, origin + detailPath, type)
    : euroDetails(page, type);
  return rows.sort((a, b) => a.season - b.season || a.episode - b.episode);
}

module.exports = { validDetail, parseDetails };
