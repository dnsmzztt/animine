'use strict';

const { providerOrigin } = require('./source-domains');
const { plainText, wordPressEuro } = require('./catalog-parser');
const community = require('./streaming-community');

function validDetail(source, path, type) {
  if (!['film', 'tv'].includes(type) || typeof path !== 'string' || path.length > 512) return false;
  if (source === 'eurostreaming') {
    return /^\/[a-z\d][a-z\d-]{0,199}\/$/i.test(path) &&
      !/^\/(?:wp-|login|account|accedi|(?:cdn-cgi|film|page|category|tag|feed|author|search)\/$)/i.test(path);
  }
  return source === 'streamingcommunity' && community.validDetail(path, type);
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
    if (path !== canonical) return false;
  }
  return true;
}

function positive(number) {
  return Number.isInteger(number) && number > 0 && number <= 9999;
}

function label(html) {
  return plainText(html.replace(/<[^<>]*>/g, ' ').replace(/&times;/gi, '×'), 500);
}

function watchLink(row) {
  for (const [, tag, text] of row.matchAll(/(<a\b[^<>]{0,2048}>)([\s\S]{1,512}?)<\/a\s*>/gi)) {
    if (!/^max\s*stream$/i.test(label(text)) || /\s(?:download|hidden)(?:\s|=|>)/i.test(tag)) continue;
    const link = attributes(tag);
    if (link['aria-hidden'] === 'true' || /display\s*:\s*none|visibility\s*:\s*hidden/i.test(link.style)) continue;
    const href = link.href?.trim();
    if (/^https:\/\/uprot\.net\/msf\/[a-zA-Z0-9]+$/.test(href)) return href;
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
function titleMetadata(page) {
  const clean = (html, length = 2400) => plainText((html || '').replace(/<[^<>]*>/g, ' '), length);
  const out = {};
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
  return out;
}

function parseTitle(source, html, origin, detailPath, type) {
  if (!validDetail(source, detailPath, type) || typeof html !== 'string' || html.length > 4 * 1024 * 1024) return { episodes: [], metadata: {} };
  try { origin = providerOrigin(source, origin); } catch { return { episodes: [], metadata: {} }; }
  if (source === 'streamingcommunity') return community.parseTitle(html, origin, detailPath, type);
  if (!wordPressEuro(origin)) return { episodes: [], metadata: {} };
  const visible = html.replace(/<!--[\s\S]*?(?:-->|$)|<(style|template|noscript|nav|footer|aside)\b[\s\S]*?(?:<\/\1\s*>|$)/gi, '');
  const page = visible.replace(/<script\b[\s\S]*?(?:<\/script\s*>|$)/gi, '');
  if (!canonicalMatches(page, source, origin, detailPath, type)) return { episodes: [], metadata: {} };
  const episodes = euroDetails(page, type).sort((a, b) => a.season - b.season || a.episode - b.episode);
  return { metadata: titleMetadata(page), episodes };
}

function parseDetails(...args) {
  return parseTitle(...args).episodes;
}

module.exports = { validDetail, parseDetails, parseTitle };
