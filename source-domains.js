'use strict';

const defaults = { unity: 'https://animeunity.cv', saturn: 'https://www.animesaturn.net' };
const directory = 'https://www.animesaturn.me/';
const paths = { unity: '/api/top-anime', saturn: '/rss/episodes' };
const hosts = { unity: /^(?:www\.)?animeunity\.[a-z]{2,24}$/, saturn: /^(?:www\.)?(?:animesaturn|animemars)\.[a-z]{2,24}$/ };
const probeOptions = { maxRedirects: 0, timeout: 4000 };

function providerOrigin(source, value) {
  const url = new URL(value);
  if (url.protocol !== 'https:' || url.username || url.password || url.port || !hosts[source]?.test(url.hostname)) {
    throw new Error('Inserisci un dominio HTTPS della fonte selezionata.');
  }
  return url.origin;
}

function isCatalog(source, response) {
  if (response.status !== 200) return false;
  if (source === 'saturn') return /<rss\b/i.test(response.text) && /<channel>/i.test(response.text) && /<item>[\s\S]*?\/episode\//i.test(response.text);
  try {
    const rows = JSON.parse(response.text).data;
    return Array.isArray(rows) && rows.some(anime => anime.id && anime.slug && anime.title && Array.isArray(anime.variants));
  } catch { return false; }
}

function createDomainRegistry(read, saved, persist) {
  const state = {};
  const pending = new Map();
  for (const [source, fallback] of Object.entries(defaults)) {
    let origin = fallback;
    try { origin = providerOrigin(source, saved?.[source]); } catch { /* Vecchia configurazione o primo avvio. */ }
    state[source] = { origin, checkedAt: 0, ok: null };
  }

  async function probe(source, initial) {
    let origin = initial;
    const seen = new Set();
    while (seen.size < 4 && !seen.has(origin)) {
      seen.add(origin);
      const response = await read(origin + paths[source], probeOptions);
      if (isCatalog(source, response)) return origin;
      const move = response.status >= 300 && response.status < 400 ? response : await read(origin + '/', probeOptions);
      if (move.status < 300 || move.status >= 400 || !move.headers.location) break;
      origin = providerOrigin(source, new URL(move.headers.location, origin));
    }
    throw new Error('Catalogo non riconosciuto.');
  }

  async function verify(source, manual) {
    const entry = state[source];
    const candidates = new Set(manual ? [manual] : [entry.origin, defaults[source]]);
    const attempted = new Set();
    async function tryCandidates() {
      for (const candidate of candidates) {
        if (attempted.has(candidate)) continue;
        attempted.add(candidate);
        try { return await probe(source, candidate); } catch { /* Prova il riferimento successivo. */ }
      }
    }
    let origin = await tryCandidates();
    if (!origin && !manual && source === 'saturn') {
      try {
        const page = await read(directory, probeOptions);
        if (page.status === 200) {
          for (const match of page.text.matchAll(/<a\b[^>]*\bhref=["'](https:\/\/[^"'\s]+)["']/gi)) {
            try { candidates.add(providerOrigin(source, match[1])); } catch { /* Link esterno al catalogo. */ }
            if (candidates.size >= 8) break;
          }
        }
      } catch { /* Elenco temporaneamente irraggiungibile. */ }
      origin = await tryCandidates();
    }
    if (origin && origin !== entry.origin) {
      persist(source, origin);
      entry.origin = origin;
    }
    if (!manual || origin) Object.assign(entry, { checkedAt: Date.now(), ok: Boolean(origin) });
    if (manual && !origin) throw new Error('Il dominio indicato non ha restituito il catalogo della fonte.');
    return { ...entry };
  }

  async function check(source, { force = false, candidate } = {}) {
    if (!Object.hasOwn(defaults, source)) throw new Error('Fonte sconosciuta.');
    const manual = candidate ? providerOrigin(source, candidate) : null;
    while (pending.has(source)) {
      const result = await pending.get(source).catch(() => null);
      if (!manual && result) return result;
    }
    const entry = state[source];
    if (!force && !manual && Date.now() - entry.checkedAt < (entry.ok ? 3600000 : 60000)) return { ...entry };
    const task = verify(source, manual).finally(() => pending.delete(source));
    pending.set(source, task);
    return task;
  }
  return { state, check };
}

module.exports = { createDomainRegistry, defaults };
