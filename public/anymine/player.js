'use strict';

(() => {
  // Solo i progressi sono persistenti. I file scelti restano nella memoria di questa finestra.
  const files = new Map();
  const formats = 'video/*,.m4v,.mkv,.webm,.mov,.ogv,.avi';
  function sameFile(previous, file) {
    return !previous || (previous.name === file.name && previous.size === file.size &&
      previous.lastModified === file.lastModified);
  }

  let pending = null;
  let active = null;
  function choose(selection, video) {
    pending = { selection, resume: video && !video.paused ? video : null, src: video?.currentSrc };
    video?.pause();
    input.value = '';
    input.click();
  }
  function bindInput(input) {
    input.oncancel = () => {
      const current = pending;
      pending = null;
      if (current?.resume && current.resume.currentSrc === current.src) current.resume.play().catch(() => {});
    };
    input.onchange = () => {
      const selection = pending?.selection;
      const file = input.files[0];
      pending = null;
      input.value = '';
      if (selection && file) play(selection, file);
    };
  }
  function open(selection) {
    const file = files.get(selection.key);
    if (file) play(selection, file);
    else choose(selection);
  }
  function play(selection, file) {
    if (!selection.catalog) return playSample(selection, file);
    const { item, episode, key, next } = selection;
    window.anyOnline.openFile({
      item, row: episode, next, file, resume: sameFile(files.get(key), file),
      change: () => choose(selection, document.querySelector('#player')),
      loaded: () => files.set(key, file),
      failed: () => { if (files.get(key) === file) files.delete(key); },
    });
  }
  window.anyPlayer = {
    openCatalog(item, episode, next) {
      const key = JSON.stringify([window.anyCatalogItems.identity(item), episode.season, episode.episode]);
      open({ item, episode, key, next, catalog: true });
    },
    close() {
      pending = null;
      if (active) closeSample();
      window.anyOnline?.close();
    },
  };

  let input;
  if (!window.anyLibrary) {
    input = document.createElement('input');
    input.type = 'file';
    input.id = 'any-file';
    input.accept = formats;
    input.hidden = true;
    document.body.append(input);
    bindInput(input);
    return;
  }

  // Solo la build di anteprima comprende la libreria di esempi.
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
      <input id="any-file" type="file" accept="${formats}" hidden>
    </header>
    <div class="any-screen">
      <p id="any-player-message" role="status" hidden></p>
    </div>`;
  document.body.append(dialog);
  input = dialog.querySelector('#any-file');
  bindInput(input);
  const screen = dialog.querySelector('.any-screen');
  const message = dialog.querySelector('#any-player-message');
  const change = dialog.querySelector('#any-change-file');

  function save() {
    if (!active) return;
    const { item, episode, video } = active;
    const { duration, currentTime, ended } = video;
    if (video.error || video.seeking || !Number.isFinite(duration) || duration <= 0 ||
        (!currentTime && !ended) || (currentTime === active.lastTime && ended === active.lastEnded)) return;
    const position = Math.min(currentTime, duration);
    window.anyLibrary.saveProgress(item.id, episode.number, position, duration, ended);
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

  function closeSample() {
    pending = null;
    if (!active) return;
    release();
    dialog.close();
    document.dispatchEvent(new CustomEvent('anymine:player-closed'));
  }

  function playSample(selection, file) {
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
      const saved = window.anyLibrary.progress(item.id, episode.number);
      // I minuti illustrativi dell'anteprima non appartengono al video scelto.
      if (saved?.played && !saved.completed && saved.position > 0 && saved.position < video.duration &&
          Math.abs(saved.duration - video.duration) < 0.05 &&
          sameFile(previous, file)) {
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

  change.onclick = () => {
    const { item, episode, key, video } = active;
    choose({ item, episode, key }, video);
  };
  dialog.querySelector('#any-back').onclick = closeSample;
  dialog.oncancel = event => {
    event.preventDefault();
    closeSample();
  };
  dialog.onclose = () => { if (!dialog.open) closeSample(); };
  dialog.onkeydown = event => {
    event.stopPropagation();
    if (event.key === 'BrowserBack') { event.preventDefault(); closeSample(); }
  };
  document.addEventListener('visibilitychange', () => { if (document.hidden) save(); });
  window.addEventListener('pagehide', closeSample);
  window.anyPlayer.has = (item, number) => files.has(keyFor(item, number));
  window.anyPlayer.open = (item, number) => {
    const episode = item.episodes.find(ep => ep.number === Number(number));
    if (episode) open({ item, episode, key: keyFor(item, episode.number) });
  };
})();
