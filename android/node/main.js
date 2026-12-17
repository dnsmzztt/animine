'use strict';

// Avvio di AnyMine dentro l'app Android. Riusa server.js, fonti e download del desktop.
// L'app passa cartelle, porta e una chiave segreta nuova a ogni avvio: il server ascolta solo
// sul dispositivo e risponde solo a chi presenta la chiave, così le altre app installate non
// possono usarlo né leggere la libreria.
const crypto = require('node:crypto');
const fs = require('node:fs');

// Un errore va scritto subito: all'avvio l'app lo mostra a schermo. Dopo l'avvio non ferma il server,
// perché Node non si può riavviare dentro l'app.
let started = false;
process.on('uncaughtException', error => {
  fs.writeSync(2, 'Errore: ' + (error && error.stack || error) + '\n');
  if (!started) process.exit(1);
});

// La configurazione arriva da un file privato dell'app, non dalle variabili d'ambiente: sulle TV
// che traducono le app ARM l'ambiente impostato dall'app non sempre arriva a Node.
const config = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
fs.rmSync(process.argv[2], { force: true });
const token = String(config.token || '');
if (token.length < 32 || !config.portFile) throw new Error('Avvio Android senza chiave o file della porta');

process.env.ANYMINE_BUILD = 'android';
process.env.ANYMINE_DATA_DIR = config.dataDir;
process.env.ANYMINE_DOWNLOADS_DIR = config.downloadsDir;
process.env.TMPDIR = config.tmpDir;
process.env.HOME = config.homeDir;
const server = require('./server');
const handle = server.listeners('request')[0];
server.removeAllListeners('request');

const COOKIE = 'anymine_session';
const expected = Buffer.from(token);
const sameToken = value => {
  const given = Buffer.from(String(value || ''));
  return given.length === expected.length && crypto.timingSafeEqual(given, expected);
};
const cookieToken = header => {
  for (const part of String(header || '').split(';')) {
    const [name, ...rest] = part.trim().split('=');
    if (name === COOKIE) return rest.join('=');
  }
  return '';
};

server.on('request', (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  // L'app apre /__start?t=<chiave>: il server la scambia con un cookie di sessione e porta alla Home.
  if (url.pathname === '/__start') {
    if (!sameToken(url.searchParams.get('t'))) {
      res.writeHead(403).end();
      return;
    }
    res.writeHead(302, {
      'Set-Cookie': `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Strict`,
      Location: '/',
      'Cache-Control': 'no-store',
    }).end();
    return;
  }
  const header = req.headers['x-anymine-token'];
  if (!sameToken(header) && !sameToken(cookieToken(req.headers.cookie))) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' }).end('Accesso riservato all’app AnyMine');
    return;
  }
  handle(req, res);
});

// Node sceglie una porta libera e la comunica all'app con un file privato: l'app non può confondere
// un altro programma in ascolto con il proprio server, né mandargli la chiave.
server.listen(0, '127.0.0.1', () => {
  const { port } = server.address();
  fs.writeFileSync(config.portFile + '.tmp', String(port));
  fs.renameSync(config.portFile + '.tmp', config.portFile);
  started = true;
  console.log(`AnyMine pronto sulla porta ${port}`);
});
