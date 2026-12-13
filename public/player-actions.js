'use strict';

/* global $, $$, state, api, fmtTime, finishEpisode, EpisodeTiming */

function timingKey(p) {
  const language = p.version?.language || p.item.editions?.[0] || 'default';
  return 'animine:timing:' + p.animeKey + ':' + language;
}

function savedTimings(p) {
  try { return JSON.parse(localStorage.getItem(timingKey(p))); }
  catch { return null; }
}

async function loadEpisodeTimings(p) {
  const duration = $('#player').duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  const malId = state.detail.malId;
  const episode = String(p.ep.number);
  p.timedDuration = duration;
  const saved = savedTimings(p);
  p.timingRequest?.abort();
  const request = p.timingRequest = new AbortController();
  const native = EpisodeTiming.segments(duration, p.nativeSegments);
  const intro = native.find(s => s.type === 'op');
  const complete = intro && native.some(s => s.type === 'ed') &&
    (intro.start < 5 || native.some(s => s.type === 'recap'));
  p.lookupPending = Boolean(!complete && malId && /^\d+(?:\.\d+)?$/.test(episode) &&
    localStorage.getItem('animine:aniskip') !== 'off');
  function apply(community) {
    // Non anticipare una sigla usando i tempi della serie mentre attendiamo quelli dell'episodio.
    p.segments = EpisodeTiming.segments(duration, native, community, p.lookupPending ? null : saved);
    if ($('#timing-dialog').open) showTimingInfo(p);
    updateEpisodeActions(p);
  }
  apply([]);
  if (!p.lookupPending) return;
  const query = new URLSearchParams({ malId, episode, duration: duration.toFixed(3) });
  let community = [];
  try {
    const data = await api('/api/markers?' + query, {
      signal: AbortSignal.any([p.events.signal, request.signal, AbortSignal.timeout(5000)]),
    });
    if (Array.isArray(data.segments)) community = data.segments;
  } catch { /* Il player rimane utilizzabile anche senza il servizio dei tempi. */ }
  if (p !== state.player || request !== p.timingRequest) return;
  p.lookupPending = false;
  apply(community);
}

function updateEpisodeActions(p) {
  const video = $('#player');
  const { currentTime: time, duration } = video;
  if (state.player !== p || !p.ready || $('.player-dock').inert || !Number.isFinite(duration) || duration <= 0) return;
  const active = p.segments.find(s => time >= s.start && time < s.end);
  const credits = p.segments.find(s => s.type === 'ed');
  const hasNext = p.idx < p.epList.length - 1;
  const canAdvance = hasNext && !p.stay && $('#auto-next').checked;
  const isIntro = active && active.type !== 'ed';
  const left = duration - time;
  const interacting = video.seeking || p.resolvingEdition || $('#player-language').open || $('#timing-dialog').open;

  // Un ritorno volontario dentro la sigla deve permettere di guardarla.
  if (isIntro && p.rewindTarget >= active.start && p.rewindTarget < active.end) p.autoSkipped.add(active.type);
  if (isIntro && !interacting && !video.paused && localStorage.getItem('animine:auto-intro') === 'on' &&
      !p.autoSkipped.has(active.type)) {
    p.autoSkipped.add(active.type);
    video.currentTime = active.end;
    return;
  }

  // Senza metadati il salto è relativo, visibilmente indicato e solo manuale.
  const fallback = !active && !p.lookupPending && !p.segments.some(s => s.type === 'op') && !p.jumped &&
    duration >= 240 && time < Math.min(300, duration * 0.3);
  const showEnd = credits ? time >= credits.start : left <= Math.min(180, duration * 0.15);
  const skipCredits = !hasNext && active?.type === 'ed';
  p.skipTo = isIntro || skipCredits ? active.end : fallback ? time + 90 : null;
  p.countdown = EpisodeTiming.countdown(p.countdown, {
    time, duration, credits, rate: video.playbackRate, enabled: canAdvance && !interacting, seeking: video.seeking,
  });
  const countdown = p.countdown;
  const showNext = hasNext && (showEnd || Boolean(countdown));
  if (credits && countdown?.left === 0 && !interacting && !video.paused) {
    finishEpisode(p, true);
    return;
  }
  const actions = $('.episode-actions');
  const skip = $('#skip-intro');
  const next = $('#nav-next');
  const stay = $('#stay-here');
  const seconds = $('#next-seconds');
  actions.hidden = !showNext && p.skipTo === null;
  actions.classList.toggle('persistent', Boolean(isIntro || skipCredits || (fallback && time < 20) ||
    (showNext && !p.stay && (countdown || left <= 20 || (credits && time < credits.start + 20)))));
  skip.hidden = p.skipTo === null;
  if (!skip.hidden) {
    const label = skipCredits ? 'Salta titoli' : fallback ? 'Salta intro · +1:30' :
      active.type === 'recap' ? 'Salta recap' : 'Salta intro';
    if (skip.textContent !== label) skip.textContent = label;
  }
  next.hidden = !showNext;
  stay.hidden = !countdown;
  const remaining = countdown ? Math.max(1, Math.ceil(countdown.left)) + ' s' : '';
  if (seconds.textContent !== remaining) seconds.textContent = remaining;
  if (countdown) next.style.setProperty('--elapsed', 1 - countdown.left / EpisodeTiming.delay);
  if (actions.contains(document.activeElement) && (actions.hidden || document.activeElement.hidden)) {
    video.focus({ preventScroll: true });
  }
}

function showTimingInfo(p) {
  const names = { op: 'Intro', recap: 'Recap', ed: 'Titoli' };
  const intervals = p.segments.map(s => names[s.type] + ' ' + fmtTime(s.start) + '–' + fmtTime(s.end));
  $('#timing-info').textContent = intervals.join(' · ') ||
    (p.lookupPending ? 'Ricerca dei tempi della puntata…' : 'Nessun tempo disponibile per questa puntata.');
}

function inputTime(seconds) {
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function initEpisodeActions(video) {
  const dialog = $('#timing-dialog');
  const autoNext = $('#auto-next');
  const fields = [$('#intro-start'), $('#intro-end'), $('#credits-length')];
  autoNext.checked = localStorage.getItem('animine:auto-next') !== 'off';
  autoNext.onchange = () => {
    localStorage.setItem('animine:auto-next', autoNext.checked ? 'on' : 'off');
    if (state.player) {
      state.player.stay = false;
      updateEpisodeActions(state.player);
    }
  };
  $('#skip-intro').onclick = () => {
    const p = state.player;
    if (!p?.ready || p.skipTo == null) return;
    p.jumped = true;
    video.currentTime = Math.min(video.duration, p.skipTo);
    video.focus({ preventScroll: true });
  };
  $('#nav-next').onclick = () => finishEpisode(state.player, true);
  $('#stay-here').onclick = () => {
    const p = state.player;
    if (!p) return;
    p.stay = true;
    updateEpisodeActions(p);
    video.focus({ preventScroll: true });
  };

  let editing, resume, initialTimes;
  for (const button of $$('.timing-open')) {
    button.onclick = () => {
      const p = state.player;
      if (!p?.ready || !Number.isFinite(video.duration)) return;
      editing = p;
      resume = !video.paused;
      video.pause();
      const saved = savedTimings(p);
      $('#auto-intro').checked = localStorage.getItem('animine:auto-intro') === 'on';
      $('#timing-auto-next').checked = autoNext.checked;
      $('#use-aniskip').checked = localStorage.getItem('animine:aniskip') !== 'off';
      fields.forEach((field, i) => {
        const value = saved && [saved.start, saved.end, saved.credits][i];
        field.value = value ? inputTime(value) : '';
      });
      initialTimes = fields.map(field => field.value);
      $('#timing-error').textContent = '';
      showTimingInfo(p);
      dialog.showModal();
    };
  }
  for (const button of $$('[data-time]')) {
    button.onclick = () => {
      const key = button.dataset.time;
      const time = key === 'credits-length' ? video.duration - video.currentTime : video.currentTime;
      $('#' + key).value = inputTime(Math.round(time));
    };
  }
  $('#timing-close').onclick = () => dialog.close();
  $('#timing-reset').onclick = () => fields.forEach(field => { field.value = ''; });
  dialog.addEventListener('close', () => {
    if (editing === state.player) {
      video.focus({ preventScroll: true });
      if (resume) video.play().catch(() => {});
    }
    editing = null;
  });
  $('#timing-form').onsubmit = event => {
    event.preventDefault();
    if (!editing || editing !== state.player) return;
    const changed = fields.some((field, i) => field.value.trim() !== initialTimes[i]);
    const [from, end, credits] = fields.map(field => EpisodeTiming.parseTime(field.value));
    const start = from ?? 0;
    const duration = video.duration;
    const error = $('#timing-error');
    if ([start, end, credits].some(Number.isNaN)) {
      error.textContent = 'Scrivi i tempi in minuti e secondi, ad esempio 1:30.';
      return;
    }
    if (changed && (from != null || end != null) && (!end || end <= start || end > duration * 0.6)) {
      error.textContent = 'La fine dell’intro deve seguire l’inizio e rientrare nel primo 60% della puntata.';
      return;
    }
    if (changed && credits != null && (!credits || credits > duration * 0.35)) {
      error.textContent = 'Indica la durata dalla sigla finale alla fine della puntata, entro il 35% del video.';
      return;
    }
    try {
      if (changed) {
        if (end || credits) localStorage.setItem(timingKey(editing), JSON.stringify({ duration, start, end, credits }));
        else localStorage.removeItem(timingKey(editing));
      }
      localStorage.setItem('animine:auto-intro', $('#auto-intro').checked ? 'on' : 'off');
      localStorage.setItem('animine:aniskip', $('#use-aniskip').checked ? 'on' : 'off');
      if (autoNext.checked !== $('#timing-auto-next').checked) {
        autoNext.checked = $('#timing-auto-next').checked;
        autoNext.onchange();
      }
    } catch {
      error.textContent = 'Impossibile salvare le impostazioni sul dispositivo.';
      return;
    }
    loadEpisodeTimings(editing);
    dialog.close();
  };
}
