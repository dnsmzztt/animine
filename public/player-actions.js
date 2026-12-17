'use strict';

/* global $, $, playbackMedia, state, api, fmtTime, finishEpisode, EpisodeTiming */

function timingKey(p) {
  const language = p.version?.language || p.item.editions?.[0] || 'default';
  return 'anymine:timing:' + p.animeKey + ':' + language;
}

function savedTimings(p) {
  try { return JSON.parse(localStorage.getItem(timingKey(p))); }
  catch { return null; }
}

async function loadEpisodeTimings(p) {
  const duration = playbackMedia().duration;
  if (!Number.isFinite(duration) || duration <= 0) return;
  const malId = p.catalog ? null : state.detail.malId;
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
    localStorage.getItem('anymine:aniskip') !== 'off');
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
  const video = playbackMedia();
  const { currentTime: time, duration } = video;
  if (state.player !== p || (p.catalog && p.item.type === 'film') || !p.ready || $('.player-dock').inert || !Number.isFinite(duration) || duration <= 0) return;
  const active = p.segments.find(s => time >= s.start && time < s.end);
  const outro = p.segments.find(s => s.type === 'ed');
  const inOutro = active?.type === 'ed';
  const hasNext = p.hasNext !== false && p.idx < p.epList.length - 1;
  const canAdvance = hasNext && !p.stay && $('#auto-next').checked;
  const isIntro = active && active.type !== 'ed';
  const left = duration - time;
  const interacting = video.seeking || p.resolvingEdition || $('#player-language').open || $('#timing-dialog').open;

  // Un ritorno volontario dentro la sigla deve permettere di guardarla.
  if (isIntro && p.rewindTarget >= active.start && p.rewindTarget < active.end) p.autoSkipped.add(active.type);
  if (isIntro && !interacting && !video.paused && localStorage.getItem('anymine:auto-intro') === 'on' &&
      !p.autoSkipped.has(active.type)) {
    p.autoSkipped.add(active.type);
    video.currentTime = active.end;
    return;
  }

  // Senza metadati il salto è relativo, visibilmente indicato e solo manuale.
  const fallback = !active && !p.lookupPending && !p.segments.some(s => s.type === 'op') && !p.jumped &&
    duration >= 240 && time < Math.min(300, duration * 0.3);
  const showEnd = outro ? inOutro : left <= Math.min(180, duration * 0.15);
  const skipOutro = !hasNext && inOutro;
  p.skipTo = isIntro || skipOutro ? active.end : fallback ? time + 90 : null;
  p.countdown = EpisodeTiming.countdown(p.countdown, {
    time, duration, outro, rate: video.playbackRate, enabled: canAdvance && !interacting, seeking: video.seeking,
  });
  const countdown = p.countdown;
  const showNext = hasNext && (showEnd || Boolean(countdown));
  if (inOutro && countdown?.left === 0 && !interacting && !video.paused) {
    finishEpisode(p, true);
    return;
  }
  const actions = $('.episode-actions');
  const skip = $('#skip-intro');
  const next = $('#nav-next');
  const stay = $('#stay-here');
  const seconds = $('#next-seconds');
  actions.hidden = !showNext && p.skipTo === null;
  actions.classList.toggle('persistent', Boolean(isIntro || skipOutro || (fallback && time < 20 && !p.mediaAdapter) ||
    (showNext && !p.stay && (countdown || left <= 20 || (inOutro && time < outro.start + 20)))));
  skip.hidden = p.skipTo === null;
  if (!skip.hidden) {
    const label = skipOutro ? 'Salta outro' : fallback ? 'Salta intro · +1:30' :
      active.type === 'recap' ? 'Salta recap' : 'Salta intro';
    if (skip.textContent !== label) skip.textContent = label;
  }
  next.hidden = !showNext;
  stay.hidden = !countdown;
  const remaining = countdown ? Math.max(1, Math.ceil(countdown.left)) + ' s' : '';
  if (seconds.textContent !== remaining) seconds.textContent = remaining;
  if (countdown) next.style.setProperty('--elapsed', 1 - countdown.left / EpisodeTiming.delay);
  if (actions.contains(document.activeElement) && (actions.hidden || document.activeElement.hidden)) {
    $('#player').focus({ preventScroll: true });
  }
}

function showTimingInfo(p) {
  const names = { op: 'Intro', recap: 'Recap', ed: 'Outro' };
  const intervals = p.segments.map(s => names[s.type] + ' ' + fmtTime(s.start) + '–' + fmtTime(s.end));
  $('#timing-info').textContent = intervals.join(' · ') ||
    (p.lookupPending ? 'Ricerca dei tempi della puntata…' : 'Nessun tempo disponibile per questa puntata.');
}

function inputTime(seconds) {
  seconds = Math.round(seconds);
  return Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0');
}

function initEpisodeActions(element) {
  const dialog = $('#timing-dialog');
  const autoNext = $('#auto-next');
  const fields = [$('#intro-start'), $('#intro-end'), $('#outro-start'), $('#outro-end')];
  autoNext.checked = localStorage.getItem('anymine:auto-next') !== 'off';
  autoNext.onchange = () => {
    localStorage.setItem('anymine:auto-next', autoNext.checked ? 'on' : 'off');
    if (state.player && (!state.player.catalog || state.player.item.type === 'tv')) {
      state.player.stay = false;
      updateEpisodeActions(state.player);
    }
  };
  $('#skip-intro').onclick = () => {
    const video = playbackMedia();
    const p = state.player;
    if (!p?.ready || p.skipTo == null) return;
    p.jumped = true;
    video.currentTime = Math.min(video.duration, p.skipTo);
    element.focus({ preventScroll: true });
  };
  $('#nav-next').onclick = () => finishEpisode(state.player, true);
  $('#stay-here').onclick = () => {
    const p = state.player;
    if (!p) return;
    p.stay = true;
    updateEpisodeActions(p);
    element.focus({ preventScroll: true });
  };

  let editing, resume, initialTimes;
  for (const button of $$('.timing-open')) {
    button.onclick = () => {
      const video = playbackMedia();
      const p = state.player;
      if (!p?.ready || !Number.isFinite(video.duration)) return;
      editing = p;
      resume = !video.paused;
      video.pause();
      const saved = savedTimings(p);
      $('#auto-intro').checked = localStorage.getItem('anymine:auto-intro') === 'on';
      $('#timing-auto-next').checked = autoNext.checked;
      $('#use-aniskip').checked = localStorage.getItem('anymine:aniskip') !== 'off';
      const outro = EpisodeTiming.savedOutro(video.duration, saved);
      const values = [saved?.start, saved?.end, outro.start, outro.end];
      fields.forEach((field, i) => {
        const value = values[i];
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
      $('#' + button.dataset.time).value = inputTime(playbackMedia().currentTime);
    };
  }
  $('#timing-close').onclick = () => dialog.close();
  $('#timing-reset').onclick = () => fields.forEach(field => { field.value = ''; });
  dialog.addEventListener('close', () => {
    if (editing && editing === state.player) {
      element.focus({ preventScroll: true });
      // In pausa non arriverà un timeupdate quando si chiude il pannello.
      updateEpisodeActions(editing);
      if (resume) playbackMedia().play().catch(() => {});
    }
    editing = null;
  });
  $('#timing-form').onsubmit = event => {
    event.preventDefault();
    if (!editing || editing !== state.player) return;
    const changed = fields.some((field, i) => field.value.trim() !== initialTimes[i]);
    const [from, end, outroStart, outroEnd] = fields.map(field => EpisodeTiming.parseTime(field.value));
    const start = from ?? 0;
    const duration = playbackMedia().duration;
    const error = $('#timing-error');
    if ([start, end, outroStart, outroEnd].some(Number.isNaN)) {
      error.textContent = 'Scrivi i tempi in minuti e secondi, ad esempio 1:30.';
      return;
    }
    if (changed && (from != null || end != null) && (!end || end <= start || end > duration * 0.6)) {
      error.textContent = 'La fine dell’intro deve seguire l’inizio e rientrare nel primo 60% della puntata.';
      return;
    }
    if (changed && (outroStart != null || outroEnd != null) &&
        (outroStart == null || outroStart < duration * 0.65 || outroStart >= duration)) {
      error.textContent = 'Indica l’inizio dell’outro nell’ultimo 35% della puntata.';
      return;
    }
    if (changed && outroEnd != null && (outroEnd <= outroStart || outroEnd > Math.ceil(duration))) {
      error.textContent = 'La fine dell’outro deve seguire l’inizio e rientrare nella puntata.';
      return;
    }
    try {
      if (changed) {
        const outro = outroStart == null ? null : { start: outroStart, end: outroEnd };
        if (end || outro) localStorage.setItem(timingKey(editing), JSON.stringify({ duration, start, end, outro }));
        else localStorage.removeItem(timingKey(editing));
      }
      localStorage.setItem('anymine:auto-intro', $('#auto-intro').checked ? 'on' : 'off');
      localStorage.setItem('anymine:aniskip', $('#use-aniskip').checked ? 'on' : 'off');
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
