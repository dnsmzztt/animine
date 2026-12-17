'use strict';

const { providerOrigin } = require('../source-domains');

function validTerm(value) {
  return typeof value === 'string' && value.trim() && /^[^\x00-\x1f\x7f-\x9f]{1,120}$/u.test(value);
}

function euroCatalog({ hostname, pathname, search, searchParams }) {
  if (/^(?:www\.)?evrstrmng\.lat$/.test(hostname)) {
    if (search) return /^\/(?:page\/[1-9]\d{0,3}\/)?$/.test(pathname) &&
      searchParams.size === 1 && validTerm(searchParams.get('s'));
    return /^\/(?:category\/serie-tv-archive\/)?(?:page\/[1-9]\d{0,3}\/)?$/.test(pathname) ||
      /^\/[a-z\d][a-z\d-]{0,199}\/$/i.test(pathname) && !/^\/(?:wp-|login|account|accedi)/i.test(pathname);
  }
  if (search && !(/^\/popolare(?:\/page\/[1-9]\d{0,3})?$/.test(pathname) &&
      /^\?media_type=(movies|series)$/.test(search))) return false;
  return /^\/(?:(?:film|serie)(?:\/[\w-]+)?|novita|popolare)(?:\/page\/[1-9]\d{0,3})?\/?$/.test(pathname);
}

function altaCatalog({ pathname, search, searchParams }) {
  if (pathname !== '/api/v1/web/archive') {
    return !search && (pathname === '/cinema' || /^\/[\w-]+\/\d+-[\w-]+-streaming\.html$/.test(pathname));
  }
  const offset = searchParams.get('offset');
  if (!/^(?:0|[1-9]\d{0,4})$/.test(offset) || offset > 44970 || offset % 30 ||
      searchParams.get('limit') !== '30' || searchParams.get('count') !== '1') return false;
  for (const [key, value] of searchParams) {
    if (searchParams.getAll(key).length !== 1) return false;
    if (['offset', 'limit', 'count'].includes(key)) continue;
    if (key === 'tipo' && ['Film', 'Serie TV'].includes(value)) continue;
    if (key === 'genere' && /^(Azione|Commedia|Drammatico|Fantascienza|Horror|Thriller)$/.test(value)) continue;
    if (key === 'sort' && value === 'Views') continue;
    if (key === 'q' && validTerm(value)) continue;
    return false;
  }
  return true;
}

function catalogRequest(url, options) {
  const invalid = 'Richiesta al catalogo non consentita.';
  // Controlla l'autorità originale: URL normalizza anche la porta esplicita :443.
  if (typeof url !== 'string' || url.length > 2048 || !/^https:\/\/[a-z\d.-]+(?:\/|$)/i.test(url) ||
      /[\\#\s\x00-\x1f\x7f]/.test(url)) throw new Error(invalid);
  const target = new URL(url);
  const source = options.source ?? (/^(?:www\.)?(?:evrstrmng|eurostream(?:ing)?)\./.test(target.hostname) ? 'eurostreaming' : 'altadefinizione');
  if (!['eurostreaming', 'altadefinizione'].includes(source)) throw new Error(invalid);
  providerOrigin(source, target.origin);
  if (source === 'eurostreaming' && !target.hostname.endsWith('evrstrmng.lat') && target.pathname === '/search-route' && !target.search &&
      options.method === 'POST' && typeof options.body === 'string' && options.body.length <= 2048) {
    let form;
    try { form = JSON.parse(options.body); } catch { throw new Error(invalid); }
    if (form?.host !== target.hostname || form.locale !== 'it' || !validTerm(form.searchTerm) ||
        Object.keys(form).length !== 3) throw new Error(invalid);
    // Ricostruisci i soli campi pubblici. Non inoltrare header o altri dati del chiamante.
    return { url: target.href, method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ host: target.hostname, locale: 'it', searchTerm: form.searchTerm }) };
  }
  const home = target.pathname === '/' && !target.search;
  const catalog = source === 'eurostreaming' ? euroCatalog : altaCatalog;
  if ((options.method ?? 'GET') !== 'GET' || options.body != null || (!home && !catalog(target))) {
    throw new Error(invalid);
  }
  if (target.pathname === '/api/v1/web/archive') {
    return { url: target.href, method: 'GET', headers: { Accept: 'application/json' } };
  }
  return { url: target.href, method: 'GET' };
}

function limit(value, ceiling) {
  return Number.isSafeInteger(value) && value > 0 ? Math.min(value, ceiling) : ceiling;
}

async function readText(body, maxBytes, signal) {
  if (!body) return '';
  const chunks = [];
  let length = 0;
  const reader = body.getReader();
  const cancel = () => reader.cancel().catch(() => {});
  signal.addEventListener('abort', cancel, { once: true });
  try {
    signal.throwIfAborted();
    for (;;) {
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) return Buffer.concat(chunks).toString('utf8');
      // Chromium può decomprimere la risposta: conta i byte realmente ricevuti.
      length += value.byteLength;
      if (length > maxBytes) throw new Error('Risposta della fonte troppo grande.');
      chunks.push(value);
    }
  } catch (error) {
    cancel();
    throw error;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function createCatalogClient(session) {
  // Una partizione priva del prefisso persist: rimane in memoria e non è usata da finestre.
  const isolated = session.fromPartition('anymine-catalog', { cache: false });
  // Electron annulla fetch in modalità manuale sui 3xx. Conserva solo l'esito
  // della GET per il registro, che convalida il dominio prima di ogni nuovo tentativo.
  const pending = new Set();
  isolated.webRequest.onHeadersReceived(({ url, statusCode, responseHeaders }, proceed) => {
    if ([301, 302, 303, 307, 308].includes(statusCode)) {
      const location = (responseHeaders?.location || responseHeaders?.Location)?.[0];
      const matches = [...pending].filter(entry => entry.href === url);
      if (location && matches.length === 1) {
        matches[0].redirect = { status: statusCode, headers: { location }, text: '' };
      }
    }
    proceed({});
  });
  return async function readCatalog(url, options = {}) {
    const { url: href, ...request } = catalogRequest(url, options);
    const deadline = AbortSignal.timeout(limit(options.timeout, 12000));
    const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
    const entry = { href };
    if (request.method === 'GET') pending.add(entry);
    try {
      signal.throwIfAborted();
      const getResponse = () => isolated.fetch(href, {
        ...request, credentials: 'omit', cache: 'no-store', redirect: 'manual', signal,
      });
      // Chromium può trovare una connessione riutilizzata già chiusa dalla
      // fonte. Un solo secondo tentativo GET, entro la stessa scadenza.
      const response = await getResponse().catch(error => {
        if (request.method !== 'GET' || entry.redirect || signal.aborted ||
            !/^net::ERR_CONNECTION_(RESET|CLOSED)\b/.test(error.message)) throw error;
        return getResponse();
      });
      const headers = {};
      for (const name of ['location', 'content-type']) {
        const value = response.headers.get(name);
        if (value) headers[name] = value;
      }
      const text = await readText(response.body, limit(options.maxBytes, 2 * 1024 * 1024), signal);
      return { status: response.status, text, headers };
    } catch (error) {
      if (signal.aborted) {
        throw Object.assign(new Error('Richiesta al catalogo interrotta.'), {
          code: deadline.aborted ? 'ETIMEDOUT' : 'ABORT_ERR',
        });
      }
      if (entry.redirect) return entry.redirect;
      throw error;
    } finally {
      pending.delete(entry);
    }
  };
}

module.exports = { createCatalogClient };
