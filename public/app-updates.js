'use strict';

(() => {
  const updates = window.aniMineUpdates;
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
    trigger.title = hasUpdate ? 'Aggiorna AniMine alla versione ' + version : 'Aggiornamenti di AniMine';
    trigger.setAttribute('aria-label', trigger.title);
    document.querySelector('#update-version').textContent = current ? 'AniMine ' + current : 'AniMine';

    const [text, label, command] = {
      idle: ['Cerca una nuova versione di AniMine.', 'Controlla', 'check'],
      checking: ['Ricerca di aggiornamenti…'],
      current: ['Hai già la versione più recente.', 'Controlla di nuovo', 'check'],
      available: [`È disponibile AniMine ${version}. Puoi scaricarla ora e scegliere quando riavviare l’app.`, 'Scarica', 'download'],
      downloading: [next.progress === 100 ? 'Verifica del pacchetto in corso…' :
        `Download di AniMine ${version} in corso. Puoi chiudere questo pannello.`],
      ready: [error ? `${error} Il pacchetto scaricato è ancora pronto: puoi riprovare senza scaricarlo di nuovo.`
        : `AniMine ${version} è pronta. L’app si chiuderà e si riaprirà dopo l’installazione.`, 'Installa e riavvia', 'install'],
      installing: [`Installazione di AniMine ${version} in corso…`],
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
