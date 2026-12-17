'use strict';

// Lettura e riscrittura delle playlist HLS per i download. Nessuna dipendenza da Node:
// lo stesso codice servirà alle app mobili.

function attributes(line) {
  const out = {};
  const re = /([A-Z0-9-]+)=("[^"]*"|[^,]*)/g;
  let match;
  while ((match = re.exec(line))) out[match[1]] = match[2].replace(/^"|"$/g, '');
  return out;
}

// Restituisce le varianti di una master playlist, oppure segmenti e chiavi di una media playlist.
function parsePlaylist(text, baseUrl) {
  const lines = String(text).split(/\r?\n/).map(line => line.trim());
  if (lines[0] !== '#EXTM3U') throw new Error('Playlist HLS non valida');
  if (lines.some(line => line.startsWith('#EXT-X-STREAM-INF'))) {
    const variants = [];
    lines.forEach((line, index) => {
      if (!line.startsWith('#EXT-X-STREAM-INF')) return;
      const next = lines.slice(index + 1).find(value => value && !value.startsWith('#'));
      if (!next) return;
      const attrs = attributes(line.slice(18));
      const height = Number((attrs.RESOLUTION || '').split('x')[1]) || 0;
      variants.push({ url: new URL(next, baseUrl).href, height, bandwidth: Number(attrs.BANDWIDTH) || 0 });
    });
    variants.sort((a, b) => b.height - a.height || b.bandwidth - a.bandwidth);
    return { variants };
  }
  if (lines.some(line => line.startsWith('#EXT-X-BYTERANGE'))) throw new Error('Formato HLS non supportato');
  const keys = [];
  const segments = [];
  let key = null;
  let map = null;
  let duration = 0;
  let sequence = 0;
  let targetDuration = 10;
  for (const line of lines) {
    if (line.startsWith('#EXT-X-MEDIA-SEQUENCE:')) sequence = Number(line.split(':')[1]) || 0;
    else if (line.startsWith('#EXT-X-TARGETDURATION:')) targetDuration = Number(line.split(':')[1]) || targetDuration;
    else if (line.startsWith('#EXT-X-KEY:')) {
      const attrs = attributes(line.slice(11));
      if (attrs.METHOD === 'NONE') key = null;
      else if (attrs.METHOD === 'AES-128' && attrs.URI) {
        const url = new URL(attrs.URI, baseUrl).href;
        const iv = attrs.IV || null;
        key = keys.find(k => k.url === url && k.iv === iv);
        if (!key) keys.push(key = { index: keys.length, url, iv });
      } else throw new Error('Cifratura HLS non supportata');
    } else if (line.startsWith('#EXT-X-MAP:')) {
      const attrs = attributes(line.slice(11));
      if (attrs.BYTERANGE || !attrs.URI) throw new Error('Formato HLS non supportato');
      map = { url: new URL(attrs.URI, baseUrl).href };
    } else if (line.startsWith('#EXTINF:')) duration = Number(line.slice(8).split(',')[0]) || 0;
    else if (line && !line.startsWith('#')) {
      segments.push({ url: new URL(line, baseUrl).href, duration, key: key ? key.index : null,
        sequence: sequence + segments.length });
      duration = 0;
    }
  }
  if (!segments.length) throw new Error('La playlist non contiene segmenti');
  return { keys, map, segments, targetDuration, sequence };
}

const segmentName = index => 's' + String(index).padStart(5, '0') + '.ts';
const keyName = index => 'key' + index + '.bin';

// Playlist locale con nomi relativi: il player la legge dalla cartella del download.
function localPlaylist(parsed) {
  const out = ['#EXTM3U', '#EXT-X-VERSION:' + (parsed.map ? 6 : 3),
    '#EXT-X-TARGETDURATION:' + Math.ceil(parsed.targetDuration),
    '#EXT-X-MEDIA-SEQUENCE:' + parsed.sequence, '#EXT-X-PLAYLIST-TYPE:VOD'];
  if (parsed.map) out.push('#EXT-X-MAP:URI="init.mp4"');
  let current = null;
  parsed.segments.forEach((segment, index) => {
    if (segment.key !== current) {
      current = segment.key;
      if (current === null) out.push('#EXT-X-KEY:METHOD=NONE');
      else {
        const key = parsed.keys[current];
        out.push(`#EXT-X-KEY:METHOD=AES-128,URI="${keyName(current)}"${key.iv ? ',IV=' + key.iv : ''}`);
      }
    }
    out.push('#EXTINF:' + segment.duration.toFixed(3) + ',', segmentName(index));
  });
  out.push('#EXT-X-ENDLIST', '');
  return out.join('\n');
}

function ivFor(key, segment) {
  const iv = new Uint8Array(16);
  if (key.iv) {
    const hex = key.iv.replace(/^0x/i, '').padStart(32, '0').slice(-32);
    for (let i = 0; i < 16; i++) iv[i] = parseInt(hex.slice(2 * i, 2 * i + 2), 16);
  } else {
    let value = segment.sequence;
    for (let i = 15; i >= 8 && value > 0; i--) { iv[i] = value % 256; value = Math.floor(value / 256); }
  }
  return iv;
}

// Un segmento valido non è una pagina d'errore e, se è TS, inizia con il byte di sincronia 0x47.
function validSegment(bytes, { key = null, iv = null, ts = true, decryptBlock } = {}) {
  if (!bytes || bytes.length < 1024) return false;
  // Il primo byte cifrato può essere 0x3c anche per un video valido.
  // Controlla la firma del contenuto solo dopo aver decifrato il primo blocco.
  if (key && bytes.length % 16 !== 0) return false;
  const first = key ? decryptBlock(key, iv, bytes.subarray(0, 16))[0] : bytes[0];
  return ts ? first === 0x47 : first !== 0x3c;
}

module.exports = { parsePlaylist, localPlaylist, segmentName, keyName, ivFor, validSegment };
