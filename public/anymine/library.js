'use strict';

// Titoli originali per provare l’interfaccia. Gli ID corrispondono alle nove copertine.
(() => {
  const key = 'anymine:preview:library:v1';
  const kinds = { anime: 'Anime', film: 'Film', tv: 'Serie TV' };

  function title(id, type, name, genre, minutes, description, parts = [name]) {
    const duration = minutes * 60;
    const perSeason = type === 'tv' ? 6 : parts.length;
    const episodes = parts.map((part, i) => ({
      number: i + 1, season: Math.floor(i / perSeason) + 1, episode: i % perSeason + 1,
      title: part, duration,
    }));
    return { id, type, title: name, genre, description, duration, episodes };
  }

  const titles = [
    title(0, 'anime', 'Oltre il cielo', 'Fantascienza', 24,
      'Ogni sera, per un solo minuto, Aoi riceve un messaggio dalla Tokyo di domani.', [
        'Un minuto di luce', 'L’ultimo treno', 'Fino all’alba', 'La foto di domani',
        'Una città vuota', 'Il ponte sul fiume', 'La seconda voce', 'Senza segnale',
        'Il cielo alla rovescia', 'Un giorno in prestito', 'Sessanta secondi', 'Qui e ora',
      ]),
    title(1, 'anime', 'Redline 86', 'Azione', 24,
      'Una pilota clandestina accetta l’ultima corsa della stagione. Il traguardo è dall’altra parte di Osaka.', [
        'Motore freddo', 'Inseguimento', 'Fuori pista', 'La scommessa', 'Curva cieca',
        'Cambio di rotta', 'Il vecchio garage', 'Contromano', 'A fari spenti', 'Il traguardo',
      ]),
    title(2, 'anime', 'Il bosco dei giganti', 'Avventura', 23,
      'Sulla strada per casa, un viandante scopre che le statue della foresta si spostano ogni notte.', [
        'Il ponte sospeso', 'Sotto le radici', 'L’occhio di pietra', 'Il passo del gigante',
        'La valle sommersa', 'Il seme d’oro', 'Un sentiero di stelle', 'La via di casa',
      ]),
    title(3, 'film', 'Terra rossa', 'Fantascienza', 116,
      'A tre giorni dal rientro, un astronauta raccoglie una chiamata di soccorso dalla parte disabitata del pianeta.'),
    title(4, 'film', 'Luglio a sud', 'Romantico', 102,
      'Una casa da vendere, due vecchi amici e un’estate sulla costiera che cambia i piani di entrambi.'),
    title(5, 'film', 'Sotto il blu', 'Documentario', 88,
      'Una biologa segue il canto delle balene lungo una rotta che nessuno ha mai percorso.'),
    title(6, 'tv', 'Bassa marea', 'Thriller', 48,
      'Una telefonata anonima riporta Elena al porto di Napoli, dove sua sorella è scomparsa dieci anni prima.', [
        'Molo sette', 'Il testimone', 'Una foto di famiglia', 'Sotto coperta', 'Il turno di notte', 'La confessione',
        'Dieci anni dopo', 'Una barca vuota', 'L’altra riva', 'Doppio fondo', 'Il faro', 'A galla',
      ]),
    title(7, 'tv', 'Sala e cucina', 'Drammatico', 38,
      'Tre fratelli riaprono la trattoria di famiglia. La prima sera arrivano sessanta ospiti inattesi.', [
        'Il primo servizio', 'Fuori menu', 'Conto aperto', 'La comanda', 'Tavolo per due', 'Ultimo giro',
        'Giorno di chiusura', 'Il fornitore', 'Una stella', 'La ricetta di papà', 'Tutto esaurito', 'A porte chiuse',
        'Un altro indirizzo', 'Prova del fuoco', 'Il pranzo di Natale', 'La brigata', 'Un posto a tavola', 'Casa',
      ]),
    title(8, 'tv', 'Meridiano zero', 'Mistero', 47,
      'Al largo della costa islandese affiora una struttura nera. A Reykjavík gli orologi si fermano.', [
        'Il segnale', 'La stazione', 'Notte polare', 'Coordinate', 'La frattura', 'Ora locale',
      ]),
  ];

  function normalize(value) {
    return value.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  }

  function search(query) {
    const terms = normalize(String(query ?? '')).split(' ');
    return titles.filter(item => {
      const text = normalize([item.title, item.genre, kinds[item.type]].join(' '));
      return terms.every(term => text.includes(term));
    });
  }

  function examples() {
    const records = {};
    const yesterday = Date.now() - 86_400_000;
    // ID del titolo, episodio progressivo, minuti ancora da vedere.
    const samples = [[6, 9, 13], [1, 5, 8], [4, 1, 69], [8, 2, 33], [2, 2, 18], [7, 4, 24], [5, 1, 48], [3, 1, 44]];
    samples.forEach(([id, number, minutes], index) => {
      const { duration } = titles[id];
      records[id + ':' + number] = {
        position: duration - minutes * 60, duration, completed: false, played: false, updatedAt: yesterday - index * 3_600_000,
      };
    });
    return { records, favorites: [2, 3, 7], hidden: [] };
  }

  let data;
  function persist() {
    try { localStorage.setItem(key, JSON.stringify(data)); }
    catch { /* La prova rimane utilizzabile anche in memoria. */ }
  }

  function resetExamples() {
    data = examples();
    persist();
  }

  try { data = JSON.parse(localStorage.getItem(key)); } catch { /* Archivio non disponibile. */ }
  if (!data?.records || typeof data.records !== 'object' || Array.isArray(data.records) ||
      !Array.isArray(data.favorites) || !Array.isArray(data.hidden)) resetExamples();

  // Le prime anteprime non distinguevano i file aperti dai minuti simulati.
  const samples = examples().records;
  for (const [key, record] of Object.entries(data.records)) {
    if (!record || typeof record !== 'object' || typeof record.played === 'boolean') continue;
    const sample = samples[key];
    record.played = record.duration !== titles[key.split(':')[0]]?.duration ||
      (!record.completed && record.position !== sample?.position);
  }

  function isFavorite(id) { return data.favorites.includes(id); }
  function favorites() { return data.favorites.map(id => titles[id]).filter(Boolean); }
  function toggleFavorite(id) {
    if (!titles[id]) return false;
    if (isFavorite(id)) data.favorites = data.favorites.filter(item => item !== id);
    else data.favorites.unshift(id);
    persist();
    return isFavorite(id);
  }

  function progress(id, number) {
    const r = data.records[id + ':' + number];
    if (!r || !Number.isFinite(r.duration) || r.duration <= 0 ||
        !Number.isFinite(r.position) || r.position < 0 || r.position > r.duration ||
        !Number.isFinite(r.updatedAt) || typeof r.completed !== 'boolean') return null;
    return { ...r };
  }

  function saveProgress(id, number, position, duration, completed = false, played = true) {
    if (!titles[id]?.episodes[number - 1] || !Number.isFinite(position) ||
        !Number.isFinite(duration) || duration <= 0) return;
    const done = completed || position >= duration;
    if (!done && position <= 0) return;
    data.records[id + ':' + number] = {
      position: done ? duration : position, duration, completed: Boolean(done), played, updatedAt: Date.now(),
    };
    data.hidden = data.hidden.filter(item => item !== id);
    persist();
  }

  function removeProgress(id, number) {
    delete data.records[id + ':' + number];
    persist();
  }

  function toggleWatched(id, number) {
    const episode = titles[id]?.episodes[number - 1];
    if (!episode) return false;
    const record = progress(id, number);
    if (record?.completed) {
      removeProgress(id, number);
      return false;
    }
    const duration = record?.duration || episode.duration;
    saveProgress(id, number, duration, duration, true, !!record?.played);
    return true;
  }

  function history({ playedOnly = false } = {}) {
    const entries = [];
    for (const item of titles) {
      for (const { number } of item.episodes) {
        const record = progress(item.id, number);
        if (record && (!playedOnly || record.played)) entries.push({ item, number, record });
      }
    }
    return entries.sort((a, b) => b.record.updatedAt - a.record.updatedAt || b.number - a.number);
  }

  function resume({ playedOnly = false } = {}) {
    const seen = new Set(data.hidden);
    const entries = [];
    for (const { item, number, record } of history({ playedOnly })) {
      if (seen.has(item.id)) continue;
      seen.add(item.id);
      if (!record.completed) {
        entries.push({ item, number, record, upNext: false });
        continue;
      }
      // Non proporre un altro file locale che non è mai stato aperto.
      if (playedOnly) continue;
      // Il numero progressivo permette di passare anche alla stagione successiva.
      for (const next of item.episodes.slice(number)) {
        const saved = progress(item.id, next.number);
        if (saved?.completed) continue;
        entries.push({ item, number: next.number, record: saved, upNext: !saved });
        break;
      }
    }
    return entries;
  }

  function hide(id) {
    if (!data.hidden.includes(id)) data.hidden.push(id);
    persist();
  }

  function clearHistory() {
    data.records = {};
    data.hidden = [];
    persist();
  }

  window.anyLibrary = {
    titles, search, isFavorite, toggleFavorite, favorites, progress, saveProgress, toggleWatched,
    resume, history, hide, clearHistory, removeProgress, resetExamples,
  };
})();
