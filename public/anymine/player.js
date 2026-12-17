'use strict';

(() => {
  // Solo i progressi sono persistenti. I file scelti restano nella memoria di questa finestra.
  const files = new Map();
  const keyFor = (item, number) => item.id + ':' + number;
  const dialog = document.createElement('dialog');
  dialog.id = 'any-player';
  dialog.setAttribute('aria-labelledby', 'any-player-title');
  dialog.innerHTML = `
    <header>
      <button id="any-back" type="button" aria-label="Torna alla scheda" title="Indietro (Esc)">
        <svg class="ico" aria-hidden="true"><use href="/icons.svg#arrow-left"/></svg>
      </button>
      <div class="any-playing">
        <small id="any-player-meta"></small>
        <h2 id="any-player-title"></h2>
      </div>
      <button id="any-change-file" type="button">
        <svg class="ico" aria-hidden="true"><use href="/icons.svg#arrows-exchange"/></svg>
        Cambia file
      </button>
      <input id="any-file" type="file" accept="video/*,.m4v,.mkv,.webm,.mov,.ogv,.avi" hidden>
    </header>
    <div class="any-screen">
      <p id="any-player-message" role="status" hidden></p>
    </div>`;
  document.body.append(dialog);
  const input = dialog.querySelector('#any-file');
  const screen = dialog.querySelector('.any-screen');
  const message = dialog.querySelector('#any-player-message');
  const change = dialog.querySelector('#any-change-file');
  let active = null;
  let pending = null;

  function save() {
    if (!active) return;
    const { item, episode, video } = active;
    const { duration, currentTime, ended } = video;
    if (video.error || video.seeking || !Number.isFinite(duration) || duration <= 0 ||
        (!currentTime && !ended) || (currentTime === active.lastTime && ended === active.lastEnded)) return;
    const position = Math.min(currentTime, duration);
    if (active.catalog) {
      window.anyProgress.save(item, { season: episode.season, episode: episode.episode, position,
        duration, completed: ended, next: active.next });
    } else {
      window.anyLibrary.saveProgress(item.id, episode.number, position, duration, ended);
    }
    active.lastTime = currentTime;
    active.lastEnded = ended;
    active.writtenAt = performance.now();
  }

  function release() {
    if (!active) return;
    const { video, url } = active;
    save();
    active = null;
    video.pause();
    video.removeAttribute('src');
    video.load();
    video.remove();
    URL.revokeObjectURL(url);
  }

  function close() {
    pending = null;
    if (!active) return;
    release();
    dialog.close();
    document.dispatchEvent(new CustomEvent('anymine:player-closed'));
  }

  function play(selection, file) {
    release();
    const { item, episode, key } = selection;
    const video = document.createElement('video');
    const url = URL.createObjectURL(file);
    active = { ...selection, video, url, writtenAt: performance.now() };
    const film = item.type === 'film';
    dialog.querySelector('#any-player-meta').textContent = film ? 'Film · Video locale' :
      'S' + episode.season + ' E' + episode.episode + ' · Video locale';
    dialog.querySelector('#any-player-title').textContent = film ? item.title : item.title + ' · ' + episode.title;
    change.title = file.name;
    message.hidden = true;
    video.id = 'any-video';
    video.controls = true;
    video.playsInline = true;
    video.setAttribute('aria-labelledby', 'any-player-title');
    screen.prepend(video);
    if (!dialog.open) dialog.showModal();
    video.focus({ preventScroll: true });

    video.onloadedmetadata = () => {
      if (active?.video !== video) return;
      const previous = files.get(key);
      files.set(key, file);
      const saved = selection.catalog ? window.anyProgress.get(item, episode.season, episode.episode)
        : window.anyLibrary.progress(item.id, episode.number);
      // I minuti illustrativi dell'anteprima non appartengono al video scelto.
      if (saved && (selection.catalog || saved.played) && !saved.completed && saved.position > 0 && saved.position < video.duration &&
          Math.abs(saved.duration - video.duration) < 0.05 &&
          (!previous || (previous.name === file.name && previous.size === file.size &&
            previous.lastModified === file.lastModified))) {
        video.currentTime = saved.position;
      }
    };
    video.ontimeupdate = () => {
      if (active?.video === video && performance.now() - active.writtenAt >= 5000) save();
    };
    video.onpause = video.onended = video.onseeked = () => {
      if (active?.video === video) save();
    };
    video.onerror = () => {
      if (active?.video !== video) return;
      if (files.get(key) === file) files.delete(key);
      video.hidden = true;
      message.textContent = 'Impossibile riprodurre questo file. Prova con un video MP4 o WebM.';
      message.hidden = false;
      change.focus();
    };
    video.src = url;
    video.play().catch(() => { /* Rimangono disponibili i controlli nativi o l’avviso di errore. */ });
  }

  function choose(selection) {
    pending = { selection, resume: active && !active.video.paused };
    active?.video.pause();
    input.value = '';
    input.click();
  }
  input.oncancel = () => {
    if (pending?.resume) active?.video.play().catch(() => {});
    pending = null;
  };
  input.onchange = () => {
    const file = input.files[0];
    input.value = '';
    if (pending && file) play(pending.selection, file);
    pending = null;
  };
  change.onclick = () => {
    const { item, episode, key, catalog, next } = active;
    choose({ item, episode, key, catalog, next });
  };
  dialog.querySelector('#any-back').onclick = close;
  dialog.oncancel = event => {
    event.preventDefault();
    close();
  };
  dialog.onclose = () => { if (!dialog.open) close(); };
  dialog.onkeydown = event => {
    event.stopPropagation();
    if (event.key === 'BrowserBack') { event.preventDefault(); close(); }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  window.addEventListener('pagehide', close);
  function open(selection) {
    const file = files.get(selection.key);
    if (file) play(selection, file);
    else choose(selection);
  }
  window.anyPlayer = {
    has: (item, number) => files.has(keyFor(item, number)),
    open(item, number) {
      const episode = item.episodes.find(ep => ep.number === Number(number));
      if (!episode) return;
      open({ item, episode, key: keyFor(item, episode.number) });
    },
    openCatalog(item, episode, next) {
      const key = JSON.stringify([window.anyCatalogItems.identity(item), episode.season, episode.episode]);
      open({ item, episode, key, next, catalog: true });
    },
    close,
  };
})();
