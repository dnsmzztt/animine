'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFile, spawn } = require('node:child_process');
const { promisify } = require('node:util');
const { setTimeout: wait } = require('node:timers/promises');
const { downloadUpdate } = require('./update-feed');

const run = promisify(execFile);
const mac = process.platform === 'darwin';
const powershell = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
const psFlags = ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File'];
const prefix = '.anymine-update-';

function appDirectory(executable) {
  return mac ? path.resolve(path.dirname(executable), '../..') : path.dirname(executable);
}

async function prepareMac(archive, stage, version, arch) {
  const { stdout } = await run('/usr/bin/unzip', ['-Z1', archive]);
  if (!stdout.trimEnd().split('\n').every(name => name.startsWith('AnyMine.app/') && !name.split('/').includes('..'))) {
    throw new Error('Archivio macOS non valido.');
  }
  await run('/usr/bin/ditto', ['-x', '-k', archive, stage]);
  const bundle = path.join(stage, 'AnyMine.app');
  const contents = path.join(bundle, 'Contents');
  const plist = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', path.join(contents, 'Info.plist')]);
  const info = JSON.parse(plist.stdout);
  const pkg = JSON.parse(await fs.promises.readFile(path.join(contents, 'Resources/app/package.json'), 'utf8'));
  const binary = await run('/usr/bin/file', ['-b', path.join(contents, 'MacOS/AnyMine')]);
  // L'identificatore del bundle resta quello storico anche dopo la rinomina.
  if (info.CFBundleIdentifier !== 'it.animine.desktop' || info.CFBundleExecutable !== 'AnyMine' ||
      pkg.productName !== 'AnyMine' || pkg.anyminePreview ||
      info.CFBundleShortVersionString !== version || pkg.name !== 'anymine' || pkg.version !== version ||
      pkg.main !== 'desktop/main.js' || !binary.stdout.includes(arch === 'arm64' ? 'arm64' : 'x86_64')) {
    throw new Error('Pacchetto incompatibile.');
  }
  await run('/usr/bin/codesign', ['--verify', '--deep', '--strict', bundle]);
}

function createInstaller(executable = process.execPath) {
  const appDir = appDirectory(executable);
  if (mac && (!appDir.endsWith('.app') || appDir.includes('/AppTranslocation/'))) {
    throw new Error('Sposta AnyMine in Applicazioni e riaprila prima di aggiornare.');
  }
  // Una libreria personalizzata non deve finire nella copia che verrà rimossa.
  const library = process.env.ANIMINE_DATA_DIR;
  if (library) {
    const resolved = dir => fs.existsSync(dir) ? fs.realpathSync(dir) : path.resolve(dir);
    const relative = path.relative(resolved(appDir), resolved(library));
    if (relative !== '..' && !relative.startsWith('..' + path.sep) && !path.isAbsolute(relative)) {
      throw new Error('Sposta la libreria fuori dalla cartella di AnyMine prima di aggiornare.');
    }
  }
  // La cartella adiacente permette lo scambio per rinomina sullo stesso volume.
  let stage;
  try {
    stage = fs.mkdtempSync(path.join(path.dirname(appDir), prefix));
  } catch {
    throw new Error('La cartella di AnyMine non è scrivibile. Sposta l’app in una cartella personale e riprova.');
  }
  const script = mac ? 'install-mac.sh' : 'install-windows.ps1';
  const helper = path.join(stage, script);
  const archive = path.join(stage, 'update.zip');
  async function prepare(asset, onProgress) {
    await downloadUpdate(asset, archive, onProgress);
    try {
      if (mac) {
        await prepareMac(archive, stage, asset.version, process.arch);
      } else {
        await run(powershell, [...psFlags, path.join(__dirname, 'prepare-windows.ps1'),
          '-Archive', archive, '-Stage', stage, '-AppDir', appDir, '-Version', asset.version, '-Arch', process.arch],
        // L'estrazione con l'antivirus attivo può richiedere diversi minuti sui PC lenti.
        { windowsHide: true, timeout: 600000 });
      }
      await fs.promises.unlink(archive);
      await fs.promises.copyFile(path.join(__dirname, script), helper, fs.constants.COPYFILE_EXCL);
    } catch {
      throw new Error(mac ? 'Impossibile verificare l’app Mac. Controlla lo spazio libero e riprova.' :
        'Verifica non riuscita. Controlla lo spazio libero e che AnyMine sia in una cartella dedicata e scrivibile.');
    }
  }
  async function start() {
    const pid = String(process.pid);
    const args = mac ? [helper, appDir, stage, pid] :
      [...psFlags, helper, '-AppDir', appDir, '-Stage', stage, '-ParentPid', pid];
    const child = spawn(mac ? '/bin/sh' : powershell, args, {
      cwd: stage, detached: true, stdio: 'ignore', windowsHide: true,
    });
    let failed = false;
    child.once('error', () => { failed = true; });
    child.unref();
    const armed = path.join(stage, 'armed');
    // PowerShell può impiegare decine di secondi ad avviarsi con l'antivirus attivo.
    // Se il sistema blocca lo script l'app corrente deve restare aperta.
    for (let i = 0; i < 600 && !failed && child.exitCode === null; i++) {
      if (fs.existsSync(armed)) {
        fs.writeFileSync(path.join(stage, 'proceed'), '', { flag: 'wx' });
        return;
      }
      await wait(100);
    }
    // Uno script avviato in ritardo non deve installare durante un tentativo successivo.
    try { child.kill(); } catch { /* Già terminato. */ }
    fs.rmSync(armed, { force: true });
    throw new Error('Il sistema non ha avviato l’installazione. AnyMine è rimasta alla versione attuale.');
  }
  function discard() {
    try { fs.rmSync(stage, { recursive: true, force: true }); } catch { /* File ancora occupato. */ }
  }
  return { prepare, start, discard };
}

// I tentativi interrotti lasciano accanto all'app copie complete del programma.
// Dopo un avvio riuscito quelle più vecchie di un'ora non servono più.
function cleanupStages(executable = process.execPath, now = Date.now()) {
  const parent = path.dirname(appDirectory(executable));
  const active = process.argv.find(item => item.startsWith('--animine-update='))?.slice('--animine-update='.length);
  let names;
  try { names = fs.readdirSync(parent); } catch { return; }
  for (const name of names) {
    if (!/^\.anymine-update-[a-zA-Z0-9]{6}$/.test(name) || name === active) continue;
    const dir = path.join(parent, name);
    try {
      const info = fs.lstatSync(dir);
      if (!info.isDirectory() || now - info.mtimeMs < 60 * 60 * 1000) continue;
      fs.rmSync(dir, { recursive: true, force: true });
    } catch { /* File ancora occupato: riprova al prossimo avvio. */ }
  }
}

// Solo il nuovo processo conferma che la finestra si è caricata correttamente.
function confirmStartup(version) {
  const arg = process.argv.find(item => item.startsWith('--animine-update='));
  if (!arg) return;
  const name = arg.slice('--animine-update='.length);
  if (!/^\.anymine-update-[a-zA-Z0-9]{6}$/.test(name)) return;
  const stage = path.join(path.dirname(appDirectory(process.execPath)), name);
  try {
    if (!fs.lstatSync(stage).isDirectory() || !fs.existsSync(path.join(stage, 'proceed'))) return;
    fs.writeFileSync(path.join(stage, 'started'), version, { flag: 'wx' });
  } catch { /* In assenza della conferma rimane la copia di ripristino. */ }
}

module.exports = { createInstaller, confirmStartup, cleanupStages, prepareMac };
