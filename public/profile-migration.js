'use strict';

(() => {
  // L'unico riferimento al nome precedente serve a importare i dati esistenti.
  const previousName = 'AniMine';
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = { previousName };
    return;
  }

  const prefix = previousName.toLowerCase() + ':';
  const preferences = new Set(['speed', 'aniskip', 'auto-next', 'auto-intro', 'new-episodes', 'notified-episodes']);
  let storage, keys;
  try {
    storage = window.localStorage;
    // Acquisisci le chiavi prima di iniziare a spostarle.
    keys = Array.from({ length: storage.length }, (_, i) => storage.key(i));
  } catch { return; }

  for (const key of keys) {
    let name;
    if (key === 'animaflow:source') name = 'source';
    else if (key?.startsWith(prefix)) {
      name = key.slice(prefix.length);
      if (!preferences.has(name) && !name.startsWith('timing:')) continue;
    } else continue;

    const target = 'anymine:' + name;
    try {
      const value = storage.getItem(key);
      if (value === null) continue;
      if (storage.getItem(target) === null) storage.setItem(target, value);
      // Una preferenza già salvata col nuovo nome ha la precedenza.
      storage.removeItem(key);
    } catch { /* Se lo spazio è esaurito, conserva la chiave e riprova al prossimo avvio. */ }
  }
})();
