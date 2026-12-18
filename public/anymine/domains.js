'use strict';

/* global esc, icon, state, setSource, loadHome */
(() => {
  const providers = {
    unity: { name: 'AnimeUnity', category: 'Anime' },
    saturn: { name: 'AnimeSaturn', category: 'Anime' },
    streamingcommunity: { name: 'StreamingCommunity', category: 'Film e serie TV' },
    eurostreaming: { name: 'Eurostreaming', category: 'Serie TV' },
  };
  const sourceTypes = { tv: ['streamingcommunity', 'eurostreaming'], film: ['streamingcommunity'] };
  const playbackKey = 'anymine:preview:playback-sources:v3';
  const selection = { tv: ['streamingcommunity'], film: ['streamingcommunity'] };
  try {
    const stored = localStorage.getItem(playbackKey);
    if (stored != null) {
      const saved = JSON.parse(stored);
      for (const [type, supported] of Object.entries(sourceTypes)) {
        const ids = saved?.[type];
        if (Array.isArray(ids) && ids.every(id => supported.includes(id))) selection[type] = [...new Set(ids)];
      }
    } else {
      // I profili precedenti passano a StreamingCommunity. Rispetta le sezioni
      // spente e conserva le vecchie preferenze per chi torna alla build precedente.
      const previous = JSON.parse(localStorage.getItem('anymine:preview:playback-sources:v2') || 'null');
      for (const type of Object.keys(selection)) {
        if (Array.isArray(previous?.[type]) && !previous[type].length) selection[type] = [];
      }
    }
  } catch { /* Scelte predefinite se il profilo non è leggibile. */ }

  function enabledSources(type = 'all') {
    if (type === 'all') return [...new Set([...selection.tv, ...selection.film])];
    return Object.hasOwn(selection, type) ? [...selection[type]] : [];
  }

  function sectionSwitch(id, type, title, symbol) {
    return `
      <label data-playback="${type}">
        ${icon(symbol)}${title}
        <input type="checkbox" role="switch" data-type="${type}" value="${id}"
          aria-label="${providers[id].name} per ${title}" ${selection[type].includes(id) ? 'checked' : ''}>
      </label>`;
  }

  const modal = document.createElement('dialog');
  modal.id = 'any-domains';
  modal.setAttribute('aria-labelledby', 'any-domains-title');
  modal.innerHTML = `
    <header>
      <div>
        <h2 id="any-domains-title">Fonti del catalogo</h2>
        <p>Seleziona le fonti e verifica gli indirizzi</p>
      </div>
      <button type="button" data-action="refresh">${icon('refresh')} Aggiorna elenco</button>
      <button type="button" data-action="close" aria-label="Chiudi fonti">${icon('x')}</button>
    </header>
    <div class="ad-layout">
      <nav aria-label="Scegli una fonte">
        ${Object.entries(providers).map(([id, provider]) => `
          <button type="button" data-provider="${id}" aria-controls="any-domains-detail">
            <img class="ad-logo" alt="" width="28" height="28" src="/anymine/providers/${id}.png">
            <span><strong>${provider.name}</strong><small></small></span>
          </button>`).join('')}
      </nav>
      <section id="any-domains-detail" aria-labelledby="any-provider-title">
        <div class="ad-heading">
          <h3 id="any-provider-title"></h3>
          <button type="button" data-action="select"></button>
        </div>
        <section class="ad-playback" aria-labelledby="any-playback-label" hidden>
          <h4 id="any-playback-label">Usa per</h4>
          <div id="any-playback-source"></div>
          <div class="ad-priority" hidden>
            <p></p>
            <button type="button" data-action="swap" aria-label="Inverti l’ordine delle fonti TV">
              ${icon('arrows-exchange')} Inverti
            </button>
          </div>
          <p id="any-playback-warning" role="status" hidden>La scelta resterà valida solo fino alla chiusura dell’app.</p>
        </section>
        <div class="ad-heading">
          <h4>Indirizzi</h4>
          <button type="button" data-action="check">${icon('refresh')} Verifica</button>
        </div>
        <div id="any-addresses"></div>
        <form id="any-domain-form" novalidate>
          <label for="any-domain-url">Aggiungi indirizzo</label>
          <div class="ad-entry">
            <input id="any-domain-url" type="url" autocomplete="off" spellcheck="false"
              placeholder="https://…" aria-describedby="any-domain-status" required>
            <button type="submit" data-action="add">Verifica e usa</button>
          </div>
        </form>
        <p id="any-domain-status" role="status"></p>
      </section>
    </div>`;
  document.body.append(modal);
  const find = selector => modal.querySelector(selector);
  const action = name => find('[data-action="' + name + '"]');
  const input = find('#any-domain-url');
  const notices = new Map();
  const drafts = new Map();
  const date = new Intl.DateTimeFormat('it-IT', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
  let entries = {};
  let selected;
  let operation;
  let revision = 0;
  let timer;
  let removing = null;
  let loading = false;

  function notice() {
    const status = find('#any-domain-status');
    const pending = operation && (!operation.source || operation.source === selected);
    const message = pending ? { text: operation.text } : notices.get(selected) || notices.get('all');
    status.dataset.kind = message?.kind || '';
    status.textContent = message?.text || '';
  }

  function addressRow(entry, current, index) {
    const active = entry.origin === current;
    const redirect = entry.ok && entry.redirectTo;
    const status = redirect ? 'Reindirizza a ' + esc(redirect.replace(/^https:\/\//, ''))
      : entry.ok === true ? 'Raggiungibile'
      : entry.ok === false ? esc(entry.reason || 'Non raggiungibile') : 'Da verificare';
    const when = entry.checkedAt ? ' · ' + date.format(entry.checkedAt) : '';
    const origin = esc(entry.origin);
    const host = esc(entry.origin.replace(/^https:\/\//, ''));
    const remove = entry.manual ? `<button type="button" data-action="remove" title="Rimuovi indirizzo"
      aria-label="Rimuovi ${origin}">${icon('trash')}</button>` : '';
    const activate = active || redirect === current ? '' : `<button type="button" data-action="activate"
      aria-label="Verifica e usa ${origin}">Usa</button>`;
    return `<div class="ad-address" data-index="${index}">
      <div class="ad-address-info">
        <div class="ad-host"><strong title="${origin}">${host}</strong>
          ${active ? '<span>In uso</span>' : ''}</div>
        <small data-ok="${entry.ok}">${status}${when}</small>
      </div>
      <div class="ad-actions">${removing === entry.origin
        ? '<button type="button" data-action="cancel">Annulla</button><button type="button" data-action="confirm">Rimuovi</button>'
        : activate + remove}</div>
    </div>`;
  }

  function renderSelection() {
    for (const button of modal.querySelectorAll('[data-provider]')) {
      const id = button.dataset.provider;
      const tv = selection.tv.includes(id);
      const film = selection.film.includes(id);
      const summary = film && tv ? 'Film e serie TV' : film ? 'Film' : tv ? 'Serie TV' : 'Disattivata';
      button.setAttribute('aria-pressed', id === selected);
      button.querySelector('small').textContent = providers[id].category === 'Anime'
        ? (id === state.source ? 'Anime · In uso' : 'Anime') : summary;
    }
    const panel = find('.ad-playback');
    panel.hidden = providers[selected].category === 'Anime';
    const group = find('#any-playback-source');
    if (group.dataset.providerId !== selected) {
      group.dataset.providerId = selected;
      group.innerHTML = (sourceTypes.tv.includes(selected) ? sectionSwitch(selected, 'tv', 'Serie TV', 'list') : '') +
        (sourceTypes.film.includes(selected) ? sectionSwitch(selected, 'film', 'Film', 'movie') : '');
    }
    find('.ad-priority').hidden = selection.tv.length < 2;
    if (selection.tv.length === 2) {
      const [first, next] = selection.tv.map(id => providers[id].name);
      find('.ad-priority p').textContent = 'Per le serie TV, prima ' + first + ', poi ' + next + '.';
    }
  }

  function render() {
    const provider = providers[selected];
    const anime = provider.category === 'Anime';
    const pool = entries[selected]?.pool || [];
    const current = entries[selected]?.origin;
    const active = selected === state.source;
    renderSelection();
    find('#any-provider-title').textContent = provider.name;
    action('select').hidden = !anime;
    action('select').innerHTML = active ? icon('check') + ' In uso' : 'Usa per gli anime';
    action('select').disabled = active || !!operation;
    const addresses = find('#any-addresses');
    if (pool.length) {
      addresses.innerHTML = pool.map((entry, index) => addressRow(entry, current, index)).join('');
    } else {
      addresses.innerHTML = '<div class="ad-empty">' + icon('circle-dashed') +
        (loading ? 'Caricamento…' : 'Aggiungi un indirizzo per verificare questa fonte.') + '</div>';
    }
    const busy = loading || !!operation;
    for (const button of addresses.querySelectorAll('button')) button.disabled = busy;
    input.disabled = action('add').disabled = action('refresh').disabled = busy;
    action('check').disabled = !pool.length || busy;
    action('check').classList.toggle('ad-busy', operation?.source === selected && operation.action === 'check');
    action('refresh').classList.toggle('ad-busy', operation?.action === 'refresh');
    notice();
  }

  function choose(id) {
    selected = id;
    removing = null;
    input.value = drafts.get(id) || '';
    render();
  }

  async function request(body) {
    const response = await fetch('/api/domains', {
      signal: AbortSignal.timeout(body ? 90000 : 10000),
      ...(body && { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }),
    });
    const result = await response.json();
    if (!response.ok || result.error) throw new Error(result.error || 'Impossibile aggiornare le fonti.');
    return result;
  }

  // Il server verifica le fonti in autonomia. Qui leggiamo solo lo stato finché il pannello è aperto.
  async function read() {
    if (operation || loading) return;
    const id = ++revision;
    loading = !Object.keys(entries).length;
    if (loading) render();
    try {
      const result = await request();
      if (id !== revision) return;
      const changed = JSON.stringify(entries) !== JSON.stringify(result);
      entries = result;
      loading = false;
      if (notices.get('all')?.kind === 'offline') notices.delete('all');
      if (changed) render();
      else notice();
    } catch {
      if (id !== revision) return;
      loading = false;
      notices.set('all', { kind: 'offline', text: 'Impossibile leggere le fonti. Riprova tra poco.' });
      render();
    }
  }

  async function update(body, text) {
    if (operation || loading) return;
    const { source } = body;
    revision++;
    operation = { ...body, text };
    removing = null;
    if (source) notices.delete(source);
    else notices.clear();
    render();
    let failed = false;
    try {
      const result = await request(body);
      if (source) entries[source] = result;
      else entries = result;
      if (!source || providers[source].category !== 'Anime') window.anyCatalog.refresh();
      if ((!source || source === state.source) && state.view !== 'player') loadHome(true);
      const added = source && !body.action;
      if (added && drafts.get(source) === body.candidate) {
        drafts.delete(source);
        if (selected === source) input.value = '';
      }
      const message = !source ? 'Verifica delle fonti completata.' : body.action === 'remove' ? 'Indirizzo rimosso.'
        : added ? 'Indirizzo verificato e attivato.' : result.ok ? 'Verifica completata.' : 'Nessun indirizzo raggiungibile.';
      notices.set(source || 'all', { kind: body.action === 'check' && !result.ok ? 'error' : 'success', text: message });
    } catch (error) {
      failed = true;
      const message = error.name === 'TimeoutError' ? 'La verifica sta richiedendo troppo tempo. Riprova tra poco.'
        : error instanceof TypeError || error instanceof SyntaxError ? 'Richiesta non riuscita. Riprova tra poco.' : error.message;
      notices.set(source || 'all', { text: message, kind: 'error' });
    } finally {
      operation = null;
      render();
      if (failed && modal.open) read();
    }
  }

  function saveSelection(type) {
    renderSelection();
    const warning = find('#any-playback-warning');
    try {
      localStorage.setItem(playbackKey, JSON.stringify(selection));
      warning.hidden = true;
    } catch { warning.hidden = false; }
    document.dispatchEvent(new CustomEvent('anymine:playback-preference', { detail: { type } }));
  }

  find('#any-playback-source').onchange = event => {
    const { dataset: { type }, value, checked } = event.target;
    if (value !== selected || !Object.hasOwn(sourceTypes, type) || !sourceTypes[type].includes(value)) return;
    if (selection[type].includes(value) === checked) return;
    if (checked) selection[type].push(value);
    else selection[type] = selection[type].filter(id => id !== value);
    saveSelection(type);
  };
  input.oninput = () => drafts.set(selected, input.value);
  find('#any-domain-form').onsubmit = event => {
    event.preventDefault();
    const value = input.value.trim();
    let url;
    try { url = new URL(value.includes('://') ? value : 'https://' + value); } catch { /* Segnala qui sotto. */ }
    if (!url || url.protocol !== 'https:' || url.username || url.password || url.port) {
      notices.set(selected, { text: 'Inserisci un indirizzo HTTPS valido.', kind: 'error' });
      notice();
      input.focus();
      return;
    }
    input.value = url.origin;
    drafts.set(selected, url.origin);
    update({ source: selected, candidate: url.origin }, 'Verifica del catalogo in corso…');
  };
  modal.addEventListener('click', event => {
    if (event.target === modal) {
      const rect = modal.getBoundingClientRect();
      if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) modal.close();
    }
    const button = event.target.closest('button');
    if (!button || button.disabled) return;
    const id = button.dataset.provider;
    if (id) return choose(id);
    const entry = entries[selected]?.pool?.[button.closest('[data-index]')?.dataset.index];
    const candidate = entry?.origin;
    switch (button.dataset.action) {
      case 'close': return modal.close();
      case 'swap':
        if (selection.tv.length < 2) return;
        selection.tv.reverse();
        return saveSelection('tv');
      case 'select':
        modal.close();
        return setSource(selected);
      case 'refresh': return update({ action: 'refresh' }, 'Aggiornamento delle fonti in corso…');
      case 'check': return update({ source: selected, action: 'check' }, 'Verifica degli indirizzi in corso…');
      case 'activate': return update({ source: selected, candidate }, 'Verifica del catalogo in corso…');
      case 'remove':
        removing = candidate;
        render();
        return action('cancel')?.focus();
      case 'cancel':
        removing = null;
        render();
        return action('remove')?.focus();
      case 'confirm':
        if (entry?.manual && candidate === removing) update({ source: selected, action: 'remove', candidate }, 'Rimozione in corso…');
        break;
    }
  });
  modal.onclose = () => clearInterval(timer);
  modal.addEventListener('keydown', event => {
    if (event.key === 'BrowserBack') { event.preventDefault(); modal.close(); }
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  window.anyDomains = {
    enabledSources,
    preferredSource: (type = 'tv') => enabledSources(type)[0] || null,
    open(preferredSource) {
      const preferred = Object.hasOwn(sourceTypes, preferredSource)
        ? selection[preferredSource][0] || sourceTypes[preferredSource][0]
        : preferredSource === 'catalog' ? enabledSources()[0] || 'streamingcommunity' : preferredSource;
      choose(Object.hasOwn(providers, preferred) ? preferred : state.source);
      if (!modal.open) modal.showModal();
      find('[data-provider="' + selected + '"]').focus({ preventScroll: true });
      read();
      clearInterval(timer);
      timer = setInterval(read, 10000);
    },
  };
})();
