'use strict';

/* global icon */
(() => {
  const { sources } = window.anyCatalogItems;
  const viewer = window.anyViewer;
  const progress = window.anyProgress;
  const dialog = document.createElement('dialog');
  dialog.id = 'am-online-player';
  dialog.setAttribute('aria-labelledby', 'am-online-title');
  dialog.innerHTML = `<header>
    <button id="am-exit" aria-label="Torna alla scheda">${icon('arrow-left')}</button>
    <div><small role="status"></small><h2 id="am-online-title"></h2></div>
    <button id="am-switch">${icon('arrows-exchange')}Cambia fonte</button>
    </header><div id="am-stage"><p></p><button id="am-again" hidden>Riprova</button></div>`;
  document.body.append(dialog);
  const el = selector => dialog.querySelector(selector);
  const status = el('small');
  const stage = el('#am-stage');
  const again = el('#am-again');
  const change = el('#am-switch');
  let session, attempt = 0, generation = 0;

  function bounds() {
    const { x, y, width, height } = stage.getBoundingClientRect();
    return { x, y, width, height };
  }
  new ResizeObserver(() => { if (session) viewer.resize(bounds()); }).observe(stage);

  function close() {
    if (!session) return;
    const previous = session;
    session = null;
    viewer.stop().catch(() => {});
    window.setOnlineStreamingPause?.(false);
    dialog.close();
    previous.update();
    document.dispatchEvent(new CustomEvent('anymine:online-closed'));
  }
  el('#am-exit').onclick = close;
  dialog.oncancel = event => { event.preventDefault(); close(); };
  dialog.onkeydown = event => {
    event.stopPropagation();
    if (event.key === 'BrowserBack') { event.preventDefault(); close(); }
  };
  window.addEventListener('pagehide', close);

  function available(row) {
    const preferred = window.anyDomains.preferredSource();
    return [...row.sources].sort((a, b) => Number(b === preferred) - Number(a === preferred));
  }

  function failed() {
    const s = session;
    const alternative = s.order.find(source => !s.tried.has(source));
    if (alternative) return start(alternative, true);
    window.setOnlineStreamingPause?.(false);
    status.textContent = s.order.map(key => sources[key]).join(' · ');
    el('#am-stage p').textContent = 'Il lettore non è disponibile per questo titolo. Riprova tra poco.';
    change.hidden = true;
    again.hidden = false;
    again.focus();
  }

  async function start(source, fallback) {
    const s = session;
    const { item, id, row } = s;
    const { season, episode } = row;
    const record = progress.get(item, season, episode);
    s.source = source;
    s.tried.add(source);
    s.attempt = ++attempt;
    const current = attempt;
    s.caption = (fallback ? 'Cambio automatico · ' : '') + sources[source];
    status.textContent = s.caption + ' · Apertura del lettore…';
    change.hidden = s.order.length < 2;
    again.hidden = true;
    el('#am-stage p').textContent = 'Apertura di ' + sources[source] + '…';
    el('h2').textContent = item.title + (item.type === 'tv' ? ' · S' + season + ' E' + episode : '');
    if (!dialog.open) dialog.showModal();
    window.setOnlineStreamingPause?.(true);
    const ok = await viewer.play({ id, source, season, episode, attempt: current, bounds: bounds(),
      position: record && !record.completed ? record.position : 0, duration: record?.duration || 0 }).catch(() => false);
    if (!ok && s === session && s.attempt === current) failed();
  }

  again.onclick = () => { session.tried.clear(); start(session.order[0]); };
  change.onclick = () => {
    const other = session.order.find(source => source !== session.source);
    if (other) start(other);
  };
  viewer?.listen(event => {
    const s = session;
    if (!s || event.id !== s.id || event.attempt !== s.attempt) return;
    if (event.kind === 'failed') return failed();
    if (event.kind === 'back') return close();
    if (event.kind === 'loaded') status.textContent = s.caption + ' · ' + event.host;
    if (event.kind === 'ready') status.textContent = s.caption;
    if (event.kind === 'progress') {
      const { season, episode } = s.row;
      const { position, duration, completed } = event;
      progress.save(s.item, { season, episode, position, duration, completed, next: s.next });
    }
  });

  async function prepare(modal, item, requested) {
    const revision = ++generation;
    const area = modal.querySelector('#am-watch');
    const local = modal.querySelector('#am-card-local');
    const tv = item.type === 'tv';
    const target = requested || progress.resumeFor(item) || progress.latest(item);
    // Anche senza rete, una scheda salvata può riaprire un file del Mac.
    function bindLocal(row, next) {
      local.hidden = !row;
      if (!row) return;
      const title = tv ? 'S' + row.season + ' E' + row.episode : item.title;
      local.title = 'Apri un file locale per ' + title;
      local.onclick = () => window.anyPlayer.openCatalog(item, row, next);
    }
    const known = tv ? target : { season: 1, episode: 1 };
    bindLocal(known && { season: known.season, episode: known.episode, title: 'Episodio ' + known.episode },
      known && progress.get(item, known.season, known.episode)?.next);
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    message.textContent = 'Controllo disponibilità…';
    area.replaceChildren(message);
    const list = navigator.onLine === false ? null : await viewer?.details({ type: item.type, title: item.title, year: item.year,
      detailPaths: item.detailPaths || { [item.source]: item.detailPath } }).catch(() => null);
    if (generation !== revision || !modal.open || !area.isConnected) return;
    if (!list?.episodes.length) {
      message.textContent = 'Streaming non disponibile.' + (tv && known ? ' File locale per S' + known.season + ' E' + known.episode + '.' : '');
      const retry = document.createElement('button');
      retry.className = 'btn ghost';
      retry.textContent = 'Riprova';
      retry.onclick = () => prepare(modal, item, requested);
      area.append(retry);
      return;
    }
    const { id, episodes } = list;
    let row = episodes.find(r => r.season === target?.season && r.episode === target.episode) || episodes[0];
    const play = document.createElement('button');
    play.id = 'am-card-play';
    play.className = 'btn primary';
    const picker = document.createElement('div');
    picker.id = 'am-episode-picker';
    const season = document.createElement('select');
    const episode = document.createElement('select');
    season.className = episode.className = 'am-picker';
    season.setAttribute('aria-label', 'Stagione');
    episode.setAttribute('aria-label', 'Episodio');
    function nextEpisode() {
      const next = tv && episodes[episodes.indexOf(row) + 1];
      return next ? { season: next.season, episode: next.episode } : undefined;
    }
    function update() {
      bindLocal(row, nextEpisode());
      const record = progress.get(item, row.season, row.episode);
      const resume = record && !record.completed;
      const order = available(row);
      const selected = sources[order[0]];
      message.textContent = selected + (order.length > 1 ? ' · Alternativa automatica su ' + sources[order[1]] : '');
      const text = resume ? 'Riprendi da ' + Math.floor(record.position / 60) + ':' +
        String(Math.floor(record.position % 60)).padStart(2, '0') : record?.completed ? 'Riguarda' : 'Guarda';
      play.innerHTML = icon('player-play-filled');
      play.append(text + (tv ? ' · S' + row.season + ' E' + row.episode : ''));
      episode.title = row.title;
    }
    function options() {
      const rows = episodes.filter(ep => ep.season === row.season);
      episode.replaceChildren(...rows.map(ep => new Option(
        /^Episodio \d+$/.test(ep.title) ? ep.title : ep.episode + '. ' + ep.title, String(ep.episode))));
      episode.value = String(row.episode);
      update();
    }
    if (tv) {
      for (const number of new Set(episodes.map(ep => ep.season))) season.add(new Option('Stagione ' + number, String(number)));
      season.value = String(row.season);
      season.onchange = () => {
        row = episodes.find(ep => ep.season === Number(season.value));
        options();
      };
      episode.onchange = () => {
        row = episodes.find(ep => ep.season === Number(season.value) && ep.episode === Number(episode.value));
        update();
      };
      picker.append(season, episode);
      area.prepend(picker);
    }
    play.onclick = () => {
      const order = available(row);
      session = { item, id, row, order, tried: new Set(), update, next: nextEpisode() };
      start(order[0]);
    };
    area.append(play);
    modal.addEventListener('close', () => document.removeEventListener('anymine:player-closed', update), { once: true });
    document.addEventListener('anymine:player-closed', update);
    options();
  }
  window.anyOnline = { prepare };
})();
