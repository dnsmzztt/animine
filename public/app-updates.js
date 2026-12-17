'use strict';

(() => {
  // Sul computer il ponte arriva da Electron; nell'app Android dalle funzioni native della WebView.
  const android = window.anyMineAndroid;
  const native = command => async () => JSON.parse(android[command]());
  const updates = window.anyMineUpdates || (android && typeof android.updateStatus === 'function' ? {
    android: true,
    status: native('updateStatus'),
    check: native('updateCheck'),
    download: native('updateDownload'),
    install: native('updateInstall'),
    onStatus(callback) {
      window.__anyMineUpdateState = callback;
      return () => { if (window.__anyMineUpdateState === callback) window.__anyMineUpdateState = null; };
    },
  } : null);
  if (!updates) return;

  const trigger = document.querySelector('#update-open');
  const dialog = document.querySelector('#update-dialog');
  const close = document.querySelector('#update-close');
  const defer = document.querySelector('#update-defer');
  const action = document.querySelector('#update-action');
  const message = document.querySelector('#update-status');
  const progress = document.querySelector('#update-progress');
  const bar = progress.querySelector('progress');
  let state = { phase: 'idle' };
  let revision = 0;

  function render(next) {
    state = next;
    revision++;
    const { phase, current, version, error } = next;
    const hasUpdate = ['available', 'downloading', 'ready', 'installing'].includes(phase);
    trigger.classList.toggle('has-update', hasUpdate);
    trigger.title = hasUpdate ? 'Aggiorna AnyMine alla versione ' + version : 'Aggiornamenti di AnyMine';
    trigger.setAttribute('aria-label', trigger.title);
    document.querySelector('#update-version').textContent = current ? 'AnyMine ' + current : 'AnyMine';

    const [text, label, command] = {
      idle: ['Cerca una nuova versione di AnyMine.', 'Controlla', 'check'],
      checking: ['Ricerca di aggiornamenti…'],
      current: ['Hai già la versione più recente.', 'Controlla di nuovo', 'check'],
      available: [`È disponibile AnyMine ${version}. Puoi scaricarla ora e scegliere quando riavviare l’app.`, 'Scarica', 'download'],
      downloading: [next.progress === 100 ? 'Verifica del pacchetto in corso…' :
        `Download di AnyMine ${version} in corso. Puoi chiudere questo pannello.`],
      ready: [error ? `${error} Puoi riprovare senza scaricare di nuovo il pacchetto.`
        : updates.android ? `AnyMine ${version} è pronta. Conferma l’installazione, poi riapri AnyMine.`
          : `AnyMine ${version} è pronta. L’app si chiuderà e si riaprirà dopo l’installazione.`,
        updates.android ? 'Installa' : 'Installa e riavvia', 'install'],
      installing: [`Installazione di AnyMine ${version} in corso…`],
      error: [error || 'Aggiornamento non riuscito. Riprova tra poco.', 'Riprova', 'check'],
    }[phase];
    message.dataset.phase = phase;
    if (message.textContent !== text) message.textContent = text;
    progress.hidden = phase !== 'downloading';
    if (!progress.hidden) {
      if (Number.isFinite(next.progress)) bar.value = next.progress;
      else bar.removeAttribute('value');
      progress.querySelector('span').textContent = bar.hasAttribute('value') ? Math.floor(bar.value) + '%' : '';
    }
    defer.hidden = phase !== 'available' && phase !== 'ready';
    action.hidden = !command;
    action.disabled = !command;
    action.textContent = label || '';
    action.onclick = command ? () => request(command) : null;
    // Il pulsante disattivato durante un'operazione perde il focus: con il telecomando o la tastiera
    // il pannello deve restare usabile senza cercare di nuovo il pulsante.
    if (dialog.open && !dialog.contains(document.activeElement)) (command ? action : close).focus({ preventScroll: true });
  }

  async function request(command) {
    const started = revision;
    if (command !== 'status') action.disabled = true;
    try {
      const result = await updates[command]();
      // Un evento più recente può aver già aggiornato il pannello nel frattempo.
      if (started === revision) render(result);
    } catch {
      if (started === revision) render({ phase: 'error', current: state.current });
    }
  }

  trigger.hidden = false;
  trigger.onclick = () => {
    dialog.showModal();
    if (state.phase === 'idle' || state.phase === 'current') request('check');
  };
  close.onclick = defer.onclick = () => dialog.close();
  dialog.addEventListener('keydown', event => {
    if (event.key === 'BrowserBack') { event.preventDefault(); dialog.close(); }
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'f') {
      event.preventDefault();
      event.stopPropagation();
    }
  });
  const unsubscribe = updates.onStatus(render);
  window.addEventListener('pagehide', unsubscribe, { once: true });
  request('status');
})();
