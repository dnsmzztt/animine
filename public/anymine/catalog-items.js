'use strict';

// Una sola scheda per titolo e anno, con un percorso distinto per ciascuna fonte.
(() => {
  const sources = { streamingcommunity: 'StreamingCommunity', eurostreaming: 'Eurostreaming' };
  const labels = { film: 'Film', tv: 'Serie TV' };
  const normalize = value => String(value).normalize('NFKC').toLocaleLowerCase('it')
    .replace(/[’‘]/g, "'").replace(/[–—]/g, '-').replace(/\s+/gu, ' ').trim();
  const baseKey = item => JSON.stringify([item.type, normalize(item.title)]);
  const identity = item => JSON.stringify([baseKey(item), String(item.year || '')]);
  // Il suffisso di classificazione di Eurostreaming non fa parte del titolo.
  // identity rimane invariata per i progressi, le preferenze e i download già salvati.
  const lookupTitle = item => item.type === 'tv' ? item.title.replace(/\s+\(serie\s+tv\)\s*$/iu, '') : item.title;
  const matchKey = item => baseKey({ type: item.type, title: lookupTitle(item) });
  const valid = item => !!item && Object.hasOwn(sources, item.source) && Object.hasOwn(labels, item.type)
    && typeof item.title === 'string' && !!item.title.trim();
  const providers = item => (Array.isArray(item.sources) ? item.sources : [item.source])
    .filter(source => Object.hasOwn(sources, source) && (item.type === 'tv' || source === 'streamingcommunity'));
  const paths = item => Object.fromEntries(providers(item).map(source =>
    [source, item.detailPaths?.[source] || (source === item.source ? item.detailPath : null)])
    .filter(([, path]) => typeof path === 'string'));
  const byline = item => providers(item).map(provider => sources[provider]).join(' e ');

  // Solo in lettura di librerie e backup precedenti. Gli identificativi dei
  // due cataloghi sono indipendenti: ritrova la scheda per titolo e anno,
  // senza inviare il vecchio percorso alla nuova fonte.
  function restoreItem(item) {
    const retired = 'altadefinizione';
    const listed = Array.isArray(item?.sources) ? item.sources : [];
    if (item?.source !== retired && !listed.includes(retired) && !item?.detailPaths?.[retired]) return item;
    const migrate = id => id === retired ? 'streamingcommunity' : id;
    const source = migrate(item.source);
    const ids = [source, ...listed, ...Object.keys(item.detailPaths || {})].map(migrate);
    const next = { ...item, source, sources: [...new Set(providers({ type: item.type, sources: ids }))] };
    if (item.source === retired) delete next.detailPath;
    next.detailPaths = paths(next);
    if (next.detailPaths[source]) next.detailPath = next.detailPaths[source];
    return next;
  }

  // La chiave fisica resta invariata per i vecchi download. Per un titolo
  // rinominato o senza anno serve almeno un percorso condiviso sulla stessa fonte.
  function sameTitle(a, b) {
    if (!valid(a) || !valid(b)) return false;
    if (identity(a) === identity(b)) return true;
    if (matchKey(a) !== matchKey(b) || (a.year && b.year && String(a.year) !== String(b.year))) return false;
    const left = paths(a), right = paths(b);
    return Object.keys(left).some(key => /^\/(?!\/)/.test(left[key]) && left[key] === right[key]);
  }

  function merge(items) {
    // Conserva i remake separati. Una scheda senza anno si può associare solo
    // se non ci sono due edizioni omonime nel catalogo.
    const all = items.filter(item => valid(item) && providers(item).length).map(item => {
      if (item.type !== 'film' || item.source === 'streamingcommunity') return item;
      return { ...item, source: 'streamingcommunity', detailPath: item.detailPaths?.streamingcommunity };
    });
    const years = new Map();
    for (const item of all) {
      if (!item.year) continue;
      const key = matchKey(item);
      if (!years.has(key)) years.set(key, new Set());
      years.get(key).add(String(item.year));
    }
    const result = new Map();
    for (const item of all) {
      const title = matchKey(item);
      const known = years.get(title);
      const year = item.year || (known?.size === 1 ? [...known][0] : '');
      const key = JSON.stringify([title, String(year)]);
      const current = result.get(key);
      if (current) {
        // I risultati aggiornati precedono quelli salvati. Un vecchio preferito
        // può integrare una fonte mancante, ma non sostituire il percorso attuale.
        if (lookupTitle(current) !== current.title && lookupTitle(item) === item.title) current.title = item.title;
        current.detailPaths = { ...paths(item), ...current.detailPaths };
        current.sources = [...new Set([...current.sources, ...providers(item)])];
        if (current.description?.endsWith('…') && item.description?.length > current.description.length) {
          current.description = item.description;
        }
        for (const key of ['year', 'description', 'poster', 'backdrop', 'genre', 'rating', 'runtime',
          'genres', 'originalTitle', 'country', 'directors', 'creators', 'cast', 'featured', 'rank']) {
          if (!current[key] && item[key]) current[key] = item[key];
        }
        if (item.sections) current.sections = [...new Set([...(current.sections || []), ...item.sections])];
      } else {
        result.set(key, { ...item, sources: [...providers(item)], detailPaths: paths(item) });
      }
    }
    return [...result.values()];
  }

  // Alterna le proposte dei cataloghi anche quando la prima riga mostra solo sei titoli.
  function interleave(lists, type) {
    const groups = lists.map(list => list.filter(item => !type || item.type === type));
    const items = [];
    const depth = Math.max(0, ...groups.map(group => group.length));
    for (let index = 0; index < depth; index++) {
      for (const group of groups) if (group[index]) items.push(group[index]);
    }
    return items;
  }

  const combine = (lists, type) => merge(interleave(lists, type));

  // Ogni fonte avanza solo dopo una risposta valida, anche se l'altra è già più avanti.
  function createArchive(providers, browse) {
    const feeds = providers.map(source => ({ source, page: 1, failed: false }));
    const loaded = [];
    return async function next(retry = false) {
      const active = feeds.filter(feed => feed.page && feed.failed === retry);
      const pages = await Promise.all(active.map(async feed => {
        const { source, page } = feed;
        try {
          const data = await browse(source, page);
          feed.failed = data.failed.includes(source);
          if (!feed.failed) {
            feed.page = data.more.includes(source) ? page + 1 : null;
            return data.items;
          }
        } catch { feed.failed = true; }
        return [];
      }));
      const batch = interleave(pages);
      loaded.push(...batch);
      // L'anno può arrivare da una pagina successiva. Tieni i dati originali
      // per distinguere eventuali remake e aggiorna solo i titoli coinvolti.
      const touched = new Set(batch.map(matchKey));
      const items = merge(loaded);
      return {
        items,
        changed: new Set(items.filter(item => touched.has(matchKey(item))).map(identity)),
        failed: feeds.filter(feed => feed.failed).map(feed => feed.source),
        hasMore: feeds.some(feed => feed.page && !feed.failed),
      };
    };
  }

  const words = text => normalize(text).normalize('NFD').replace(/\p{M}/gu, '')
    .replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

  // Alcune fonti restituiscono anche titoli che contengono una sola delle parole cercate.
  function search(items, query) {
    const q = words(query);
    if (!q) return [];
    const terms = q.split(' ');
    const compact = q.replaceAll(' ', '');
    const results = [];
    for (const item of merge(items)) {
      const title = words(item.title);
      const tokens = title.split(' ');
      const info = [...words(labels[item.type]).split(' '), String(item.year || ''), ...item.sources.map(id => words(sources[id]))];
      const joined = title.replaceAll(' ', '');
      const phrase = joined.includes(compact) && tokens.some((_, i) => tokens.slice(i).join('').startsWith(compact));
      const remaining = [...tokens];
      const allTerms = terms.every(term => {
        const index = remaining.findIndex(token => token.startsWith(term));
        if (index < 0) return info.includes(term);
        remaining.splice(index, 1);
        return true;
      });
      if (!phrase && !allTerms) continue;
      const rank = joined === compact ? 0 : title.startsWith(q + ' ') ? 1 : joined.startsWith(compact) ? 2 :
        phrase ? 3 : tokens.length - remaining.length === terms.length ? 4 : 5;
      results.push({ item, rank });
    }
    return results.sort((a, b) => a.rank - b.rank).map(match => match.item);
  }

  const model = { sources, labels, normalize, lookupTitle, valid, restoreItem, identity, sameTitle, byline, merge, combine, createArchive, search };
  if (typeof module !== 'undefined') module.exports = model;
  else window.anyCatalogItems = model;
})();
