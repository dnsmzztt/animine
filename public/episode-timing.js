'use strict';

const EpisodeTiming = (() => {
  const delay = 8;

  function parseTime(value) {
    const text = value.trim();
    if (!text) return null;
    if (!/^\d{1,3}:[0-5]\d$/.test(text)) return NaN;
    const [minutes, seconds] = text.split(':').map(Number);
    return minutes * 60 + seconds;
  }

  // La stessa serie può avere episodi speciali e versioni con montaggi diversi.
  function matchesDuration(duration, saved) {
    return saved && Math.abs(duration - saved.duration) <= Math.min(60, duration * 0.06);
  }

  function segments(duration, native, community, saved) {
    if (!Number.isFinite(duration) || duration <= 0) return [];
    const result = [];
    function add(segment, source) {
      const { type, start, end } = segment || {};
      if (!['op', 'recap', 'ed'].includes(type) || !Number.isFinite(start) || !Number.isFinite(end) ||
          start < 0 || end <= start || start >= duration || end > duration + 2) return;
      if (type === 'ed' ? start < duration * 0.65 : end > duration * 0.6) return;
      if (result.some(s => s.type === type || (s.start < end && s.end > start))) return;
      result.push({ type, start, end: Math.min(end, duration), source });
    }
    for (const s of native || []) add(s, 'native');
    for (const s of community || []) add(s, 'community');
    if (matchesDuration(duration, saved)) {
      if (saved.end) {
        add({ type: 'op', start: saved.start, end: saved.end }, 'custom');
      }
      if (saved.credits) add({ type: 'ed', start: duration - saved.credits, end: duration }, 'custom');
    }
    return result.sort((a, b) => a.start - b.start);
  }

  // Usa il tempo realmente riprodotto. Pausa e buffering non consumano il conto
  // alla rovescia e una ricerca nel video non equivale a tempo di visione.
  function countdown(previous, { time, duration, rate, credits, enabled, seeking }) {
    if (!enabled || seeking || !Number.isFinite(duration) || duration <= 0) return null;
    const remaining = Math.max(0, (duration - time) / rate);
    if (!credits) {
      // Senza titoli verificati non anticipare nemmeno di un fotogramma il finale.
      return remaining > delay ? null : { left: remaining, time };
    }
    if (time < credits.start) return null;
    const elapsed = previous && previous.start === credits.start && time >= previous.time
      ? previous.elapsed + (time - previous.time) / rate : 0;
    return { start: credits.start, time, elapsed, left: Math.max(0, Math.min(remaining, delay - elapsed)) };
  }

  return { delay, parseTime, matchesDuration, segments, countdown };
})();

if (typeof module !== 'undefined') module.exports = EpisodeTiming;
