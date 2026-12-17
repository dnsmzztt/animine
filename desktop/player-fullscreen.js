'use strict';

// La finestra può essere già a schermo intero prima dell'apertura del player.
// In tal caso cambia solo l'interfaccia, senza uscire dallo spazio di macOS.
function createPlayerFullscreen(win, onChange) {
  let requested = false;
  let owned = false;
  let pending = null;

  function reconcile(fullscreen) {
    if (win.isDestroyed()) return;
    if (requested ? !fullscreen : owned && fullscreen) {
      // Su Windows l'evento può arrivare dentro setFullScreen. Su macOS
      // attendiamo l'evento prima di avviare un'eventuale transizione inversa.
      pending = requested;
      owned = true;
      win.setFullScreen(requested);
      return;
    }
    if (!requested) owned = false;
    onChange(requested);
  }

  win.on('enter-full-screen', () => {
    if (pending !== true) return; // Il pulsante verde non attiva da solo il player.
    pending = null;
    reconcile(true);
  });
  win.on('leave-full-screen', () => {
    if (pending === null && requested) requested = false; // Uscita manuale.
    else if (pending !== false) return;
    pending = null;
    owned = false;
    reconcile(false);
  });

  return function setFullscreen(enabled) {
    if (win.isDestroyed()) return false;
    if (requested === enabled) return requested;
    requested = enabled;
    if (pending === null) reconcile(win.isFullScreen());
    return requested;
  };
}

module.exports = { createPlayerFullscreen };
