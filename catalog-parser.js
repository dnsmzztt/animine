'use strict';

// Lettere, cifre e segni diacritici di qualsiasi alfabeto. Il Node dell'app Android è compilato
// senza i dati Unicode e rifiuta \p{...}: lì vale ogni carattere alfanumerico oltre l'ASCII.
const WORD_CHARS = (() => {
  try {
    new RegExp('\\p{L}', 'u');
    return '\\p{L}\\p{N}\\p{M}';
  } catch {
    return '0-9A-Za-z\\u00AA\\u00B5\\u00BA\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u{10FFFF}';
  }
})();
const UPLOAD_PATH = new RegExp(`^/wp-content/uploads/\\d{4}/\\d{2}/[${WORD_CHARS}._ –—-]+\\.(?:jpe?g|png|webp|avif)$`, 'iu');
const SLUG = new RegExp(`^[${WORD_CHARS}_-]+$`, 'u');

// La pagina non arriva mai al renderer. Conserviamo solo il testo delle schede
// riconosciute e URL di immagini su host previsti, senza query o credenziali.
function attributes(tag) {
  const values = Object.create(null);
  for (const match of tag.matchAll(/\s([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
    values[match[1].toLowerCase()] = match[2] ?? match[3];
  }
  return values;
}

function plainText(value, limit) {
  const named = { amp: '&', apos: "'", quot: '"', nbsp: ' ', lt: '<', gt: '>', ndash: '–', rsquo: '’', hellip: '…' };
  const clean = (value || '').replace(/&(#x[\da-f]{1,6}|#\d{1,7}|[a-z]{2,8});/gi, (whole, entity) => {
    if (entity[0] !== '#') return named[entity.toLowerCase()] ?? whole;
    const code = Number(entity.slice(1).replace(/^x/i, '0x'));
    return code <= 0x10ffff && !(code >= 0xd800 && code <= 0xdfff) ? String.fromCodePoint(code) : '';
  }).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ').replace(/\s+/g, ' ').trim();
  return /[<>]|(?:https?:\/\/|javascript:|data:)/i.test(clean) ? '' : clean.slice(0, limit);
}

function posterURL(value, origin) {
  if (!value || value.length > 512) return;
  try {
    const url = new URL(value, origin);
    if (url.protocol !== 'https:' || url.username || url.password || url.port || url.search || url.hash) return;
    const host = new URL(origin).hostname.replace(/^www\./, '');
    if (url.origin === origin && wordPressEuro(origin) &&
        UPLOAD_PATH.test(decodeURIComponent(url.pathname))) {
      return url.href;
    }
    if (url.hostname === 'cdn.' + host) {
      // Consenti solo le locandine del catalogo, mai trasformazioni o destinazioni arbitrarie.
      if (/^\/unsafe\/rs:(?:fit|fill):\d{2,4}(?::\d{2,4})?\/q:\d{1,3}\/plain\/tmdb\/t\/p\/(?:w\d{2,4}|original)\/[\w-]+\.(?:jpe?g|webp|png)$/i.test(url.pathname)) return url.href;
      return;
    }
    if (url.origin !== origin && url.hostname !== 'img.' + host && url.hostname !== 'image.tmdb.org') return;
    if (/^\/(?:[\w-]+\/){0,12}[\w-]+\.(?:jpe?g|png|webp|avif)$/i.test(url.pathname)) return url.href;
  } catch { /* Una copertina mancante non impedisce di mostrare la scheda. */ }
}

function cleanPage(text) {
  return text.replace(/<(script|style|iframe|template|noscript|nav|header|footer)\b[\s\S]*?(?:<\/\1\s*>|$)|<!--[\s\S]*?(?:-->|$)/gi, '');
}

function textOnly(value, limit = 160) {
  return plainText((value || '').replace(/<[^<>]*>/g, ' '), limit);
}

function addCard(rows, id, item, section) {
  const found = rows.get(id);
  if (!found && rows.size >= 500) return;
  if (found) {
    if (item.description && found.description?.endsWith('…') && item.description.length > found.description.length) {
      found.description = item.description;
    }
    for (const [key, value] of Object.entries(item)) if (value) found[key] ||= value;
  } else rows.set(id, item);
  if (section) {
    const row = rows.get(id);
    row.sections ||= [];
    if (!row.sections.includes(section)) row.sections.push(section);
  }
}

function metadata(item, { year, rating, genre, duration, description }) {
  if (/^(?:18[89]\d|19\d\d|20\d\d)$/.test(year)) item.year = Number(year);
  const score = Number(String(rating || '').replace(',', '.'));
  if (score > 0 && score <= 10) item.rating = score;
  const label = plainText(genre, 110);
  if (label) item.genre = label;
  if (duration && /^(?:\d{1,2}\s*h\s*)?(?:\d{1,3}\s*m(?:in)?)?$/i.test(duration)) {
    item.runtime = duration.trim().replace(/^(\d+)m$/, '$1 min');
  }
  const plot = plainText(description, 600);
  if (plot) item.description = plot.length >= 180 && !/[.!?…]$/.test(plot)
    ? plot.replace(/\s+\S*$/, '') + '…' : plot;
}

function wordPressEuro(origin) {
  return /^https:\/\/(?:www\.)?evrstrmng\.lat$/i.test(origin);
}

function validSlug(slug) {
  if (typeof slug !== 'string' || !slug || slug.length > 300) return false;
  try { return SLUG.test(decodeURIComponent(slug)); }
  catch { return false; }
}

// I risultati WordPress usano percorsi piatti. La categoria dell'articolo,
// non il suo titolo o la pagina corrente, identifica il tipo di contenuto.
function wordPressCards(page, origin) {
  const rows = new Map();
  for (const tag of page.matchAll(/<li\b[^<>]{1,2048}>/gi)) {
    const post = attributes(tag[0]);
    if (!/^post-\d+$/.test(post.id)) continue;
    const classes = new Set((post.class || '').split(/\s+/));
    const tv = classes.has('category-serie-tv-archive') || classes.has('category-serie-tv');
    const film = classes.has('category-film');
    if (!classes.has('type-post') || tv === film) continue;
    const start = tag.index + tag[0].length;
    const block = page.slice(start, start + 4096).split(/<\/?li\b/i, 1)[0];
    const anchor = attributes(block.match(/<a\b[^<>]{1,1400}>/i)?.[0] || '');
    if (!anchor.href || anchor.href.length > 512) continue;
    let url;
    try { url = new URL(anchor.href, origin); } catch { continue; }
    if (url.origin !== origin || url.username || url.password || url.search || url.hash) continue;
    const slug = url.pathname.match(/^\/([^/]+)\/$/)?.[1];
    if (!validSlug(slug) || /^(?:wp-|cdn-cgi$|film$|page$|category$)/i.test(decodeURIComponent(slug))) continue;
    const image = attributes(block.match(/<img\b[^<>]{1,1800}>/i)?.[0] || '');
    const title = plainText(anchor.title || image.alt, 160);
    if (!title) continue;
    const dated = title.match(/^(.+?)\s+\(((?:19|20)\d\d)\)$/);
    const item = { title: dated?.[1] || title, type: tv ? 'tv' : 'film', detailPath: url.pathname };
    if (dated) item.year = Number(dated[2]);
    const poster = posterURL(image['data-src'] || image.src, origin);
    if (poster) item.poster = poster;
    addCard(rows, url.pathname, item);
  }
  return [...rows.values()];
}

function readHTML(source, page, origin) {
  const euro = source === 'eurostreaming';
  if (euro && wordPressEuro(origin) && /<li\b[^<>]*\bid=["']post-\d+["']|<ul\b[^<>]*class=["'](?:recent-)?posts["']/i.test(page)) {
    return wordPressCards(page, origin);
  }
  const pattern = euro ? /^\/(film|serie)\/[\w%-]+\/?$/i : /^\/([\w-]+)\/(\d+)-[\w%-]+-streaming\.html$/i;
  const rows = new Map();
  const euroCards = euro && /\bm-card\b/.test(page);
  const headings = [...page.matchAll(/<h(?:2|4)\b[^<>]*>([\s\S]{1,600}?)<\/h(?:2|4)>/gi)]
    .filter(match => euro ? /^<h2\b/i.test(match[0]) : /^<h4\b/i.test(match[0]));
  const featureImages = new Map();
  if (euro) {
    for (const match of page.matchAll(/<img\b[^<>]{0,1800}data-m-bg=[^<>]{1,2500}>/gi)) {
      const data = attributes(match[0]);
      const url = posterURL(data['data-src'] || data.src, origin);
      if (url) featureImages.set(url.split('/').pop(), url);
    }
  }
  let heading = 0, section, rank = 0;
  const archive = /<tr\b[^>]*class="mlnew"/i.test(page);
  for (const tag of page.matchAll(/<a\b[^<>]{1,4096}>/gi)) {
    while (heading < headings.length && headings[heading].index < tag.index) {
      section = textOnly(headings[heading++][1], 70);
    }
    const data = attributes(tag[0]);
    if (!data.href || data.href.length > 512) continue;
    if (euroCards && !/(?:^|\s)m-card(?:\s|$)/.test(data.class || '')) continue;
    let url;
    try { url = new URL(data.href, origin); } catch { continue; }
    if (url.origin !== origin || url.username || url.password || url.search || url.hash) continue;
    const path = url.pathname.match(pattern);
    if (!path || !validSlug(url.pathname.split('/')[2].replace(/\.html$/, ''))) continue;
    const type = /^(serie|serie-tv)$/i.test(path[1]) ? 'tv' : 'film';
    const id = euro ? url.pathname.replace(/\/$/, '') : path[2];
    if (!euro && data['data-id'] && data['data-id'] !== id) continue;
    const kind = data['data-kind'];
    if (kind && !(type === 'tv' ? /^(?:series|tv)$/i : /^(?:movie|film)$/i).test(kind)) continue;
    const start = tag.index + tag[0].length;
    const block = page.slice(start, start + 4500);
    const content = block.split(/<\/?a\b/i, 1)[0];
    const image = attributes(content.match(/<img\b[^<>]{1,2600}>/i)?.[0] || '');
    const name = plainText(data['data-title'] || (euro && content.match(/<span>\s*([^<>]+)<\/span>/i)?.[1]) ||
      image.alt || data.title || content.replace(/<[^<>]*>/g, ' '), 160);
    if (!name || /^(?:riproduci|altre info|guarda(?: ora)?|streaming|play)$/i.test(name)) continue;
    const dated = name.match(/^(.+?)\s+\(((?:19|20)\d\d)\)$/);
    const item = { title: dated?.[1] || name, type, detailPath: url.pathname };
    const imageURL = posterURL(image['data-src'] || image.src, origin);
    if (euro) {
      const meta = (data['data-meta'] || '').split(/\s*•\s*/);
      const thumb = content.match(/<source\b[^<>]*srcset="([^"]+)"/i)?.[1].split(',').pop().trim().split(/\s+/)[0];
      const poster = posterURL(thumb, origin);
      if (poster) item.poster = poster;
      if (imageURL && euroCards) {
        const feature = featureImages.get(imageURL.split('/').pop());
        item.backdrop = feature || imageURL;
        if (feature) item.featured = true;
      } else if (imageURL) item.poster = imageURL;
      metadata(item, { year: meta[0] || dated?.[2], rating: content.match(/<b>([\d,.]+)<\/b>/i)?.[1],
        duration: meta[1], description: data['data-overview'] });
    } else {
      const before = page.slice(Math.max(0, tag.index - 850), tag.index);
      const wide = /ratio-16x9[^<>]*>\s*$/i.test(before);
      const feature = /<h2\b[^>]*slide-title[^>]*>\s*$/i.test(before);
      const group = block.slice(0, 1700).split(/<div class="swiper-slide"|<\/tr>/i)[0];
      const spans = [...group.matchAll(/<span\b[^>]*>([^<>]+)<\/span>/gi)].map(m => m[1].trim());
      const info = group.match(/class="meta-list">([\s\S]{1,480}?)<\/div>/i)?.[1];
      if (feature) {
        const banner = before.match(/<img\b[^>]+src="([^"]+\/w1280\/[^"]+)"/i)?.[1];
        const backdrop = posterURL(banner, origin);
        if (!backdrop) continue;
        item.backdrop = backdrop;
        item.featured = true;
      } else if (wide && imageURL) item.backdrop = imageURL;
      else if (imageURL) item.poster = imageURL;
      if (!kind && !imageURL && !feature && (archive || /movie-title|slide-title/.test(before.slice(-120)))) continue;
      const tags = info ? [...info.matchAll(/<span>([^<>]+)<\/span>/gi)].map(m => m[1]).filter(x => !/^\d{4}$/.test(x)) : [];
      metadata(item, {
        year: data['data-year'] || dated?.[2] || ((wide || archive) && spans.find(x => /^\d{4}$/.test(x))),
        rating: data['data-imdb'] || ((wide || archive) && spans.find(x => /^\d{1,2}[.,]\d$/.test(x))),
        genre: data['data-category'] || tags.join(' / ') || (archive ? spans[1] : ''),
        duration: data['data-duration'],
        description: data['data-plot'] || data['data-story'] || (feature ? textOnly(group.match(/class="slide-plot[^"]*"[^>]*>([\s\S]{1,1024}?)<\/div>/)?.[1], 600) : ''),
      });
    }
    if (/^Top 10/i.test(section || '') && kind && !rows.get(id)?.rank) item.rank = ++rank;
    // Nel banner anche le serie usano il percorso del genere. La scheda con
    // lo stesso ID e il tipo esplicito ha precedenza su quel percorso.
    if (!euro && kind && rows.has(id)) Object.assign(rows.get(id), { type, detailPath: url.pathname });
    addCard(rows, id, item, section);
  }
  return [...rows.values()];
}

// Le liste e le ricerche possono contenere anche un solo risultato.
function parse(source, html, origin) {
  return readHTML(source, cleanPage(html), origin);
}

function htmlCatalog(source, text, origin) {
  const page = cleanPage(text);
  const title = page.match(/<title\b[^<>]*>([^<]{1,512})<\/title>/i)?.[1] || '';
  if (!(source === 'eurostreaming' ? /eurostream(?:ing)?/i : /altadefinizionex?/i).test(title)) return null;
  const items = readHTML(source, page, origin);
  return items.length >= 2 ? { items } : null;
}

module.exports = { htmlCatalog, parse, posterURL, plainText, wordPressEuro, validSlug };
