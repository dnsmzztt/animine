'use strict';

const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { execFileSync } = require('node:child_process');
const { version, productName } = require('../package.json');
const copyApp = require('./copy-app');

if (process.platform !== 'darwin') throw new Error('Esegui la build macOS su un Mac.');

const root = path.resolve(__dirname, '..');
const preview = process.argv.includes('--preview');
const dist = path.join(root, 'dist', preview ? 'preview' : '');
const bundleId = preview ? 'it.anymine.preview' : 'it.anymine.desktop';

// Un Node x64 sotto Rosetta può avere un'architettura diversa dal Mac e da Electron.
function hardwareArch() {
  if (process.arch !== 'x64') return process.arch;
  const flags = execFileSync('/usr/sbin/sysctl', ['-in', 'hw.optional.arm64', 'sysctl.proc_translated'], { encoding: 'utf8' });
  return flags.trim().split(/\s+/).includes('1') ? 'arm64' : 'x64';
}

const nativeArch = hardwareArch();
const arch = process.argv.find(arg => arg.startsWith('--arch='))?.slice(7) ?? nativeArch;
if (!['arm64', 'x64'].includes(arch)) throw new Error('Architettura non valida: ' + arch);
const electronVersion = require('electron/package.json').version;

function verifyArchitecture(app, executable) {
  const expected = arch === 'x64' ? 'x86_64' : 'arm64';
  const contents = path.join(app, 'Contents');
  for (const binary of [
    path.join(contents, 'MacOS', executable),
    path.join(contents, 'Frameworks', 'Electron Framework.framework', 'Electron Framework'),
  ]) {
    const actual = execFileSync('lipo', ['-archs', binary], { encoding: 'utf8' }).trim();
    if (actual !== expected) throw new Error(`Architettura di ${binary}: attesa ${expected}, trovata ${actual}`);
  }
}

function checkedRuntime(folder) {
  const runtime = path.join(folder, 'Electron.app');
  const plist = path.join(runtime, 'Contents', 'Info.plist');
  const installed = execFileSync('plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', plist],
    { encoding: 'utf8' }).trim();
  if (installed !== electronVersion) throw new Error(`Versione Electron attesa ${electronVersion}, trovata ${installed}`);
  verifyArchitecture(runtime, 'Electron');
  return runtime;
}

async function resolveRuntime(temp) {
  // require('electron') può installare un runtime in base all'architettura di Node.
  const local = process.env.ELECTRON_OVERRIDE_DIST_PATH || path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
  if (fs.existsSync(path.join(local, 'Electron.app'))) {
    try { return checkedRuntime(local); }
    catch (error) { console.warn('Runtime Electron locale non utilizzabile.', error.message); }
  }
  const { downloadArtifact } = require('@electron/get');
  const zip = await downloadArtifact({
    artifactName: 'electron', version: electronVersion, platform: 'darwin', arch,
    checksums: require('electron/checksums.json'),
  });
  const folder = path.join(temp, 'runtime');
  fs.mkdirSync(folder);
  execFileSync('ditto', ['-x', '-k', zip, folder]);
  return checkedRuntime(folder);
}

function configureBundle(bundle, oldName, name, id, extra = {}) {
  const contents = path.join(bundle, 'Contents');
  const bin = path.join(contents, 'MacOS');
  fs.renameSync(path.join(bin, oldName), path.join(bin, name));
  const plist = path.join(contents, 'Info.plist');
  const info = {
    CFBundleExecutable: name, CFBundleName: name, CFBundleDisplayName: name,
    CFBundleIdentifier: id, CFBundleVersion: version, CFBundleShortVersionString: version,
    ...extra,
  };
  for (const [key, value] of Object.entries(info)) {
    execFileSync('plutil', ['-replace', key, '-string', value, plist]);
  }
}

function buildIcon(stage, resources) {
  const iconset = path.join(stage, productName + '.iconset');
  fs.mkdirSync(iconset);
  for (const size of [16, 32, 128, 256, 512]) {
    for (const scale of [1, 2]) {
      const file = `icon_${size}x${size}${scale === 2 ? '@2x' : ''}.png`;
      execFileSync('sips', ['-Z', String(size * scale), path.join(__dirname, 'icon-mac.png'),
        '--out', path.join(iconset, file)]);
    }
  }
  execFileSync('iconutil', ['-c', 'icns', iconset, '-o', path.join(resources, productName + '.icns')]);
}

// Firma ad hoc per uso locale, dall'interno verso l'esterno.
// I framework contengono eseguibili annidati (crashpad, shim): se il runtime arriva senza firme
// vanno firmati anche loro, altrimenti codesign rifiuta il framework.
function sign(file, { deep = false } = {}) {
  execFileSync('codesign', ['--force', ...(deep ? ['--deep'] : []), '--sign', '-', file], { stdio: 'pipe' });
}

function prepareMac(runtime, app, stage) {
  const resources = path.join(app, 'Contents', 'Resources');
  const frameworks = path.join(app, 'Contents', 'Frameworks');
  execFileSync('ditto', [runtime, app]);
  configureBundle(app, 'Electron', productName, bundleId, {
    CFBundleIconFile: productName + '.icns',
    LSApplicationCategoryType: 'public.app-category.entertainment',
  });
  fs.unlinkSync(path.join(resources, 'default_app.asar'));
  fs.unlinkSync(path.join(resources, 'electron.icns'));
  execFileSync('plutil', ['-remove', 'ElectronAsarIntegrity', path.join(app, 'Contents', 'Info.plist')]);
  buildIcon(stage, resources);
  const bundle = path.join(resources, 'app');
  copyApp(bundle, [preview ? 'desktop/preview-profile.js' : 'desktop/install-mac.sh'], preview);
  for (const license of ['LICENSE', 'LICENSES.chromium.html']) {
    fs.copyFileSync(path.join(runtime, '..', license), path.join(resources, license));
  }
  for (const entry of fs.readdirSync(frameworks)) {
    const file = path.join(frameworks, entry);
    if (entry.endsWith('.framework')) {
      sign(file, { deep: true });
    } else if (entry.startsWith('Electron Helper') && entry.endsWith('.app')) {
      const name = path.basename(entry, '.app').replace(/^Electron/, productName);
      const type = entry.match(/\((\w+)\)/)?.[1];
      const helper = path.join(frameworks, name + '.app');
      fs.renameSync(file, helper);
      configureBundle(helper, path.basename(entry, '.app'), name,
        bundleId + '.helper' + (type ? '.' + type.toLowerCase() : ''));
      sign(helper);
    }
  }
  sign(app);
  verifyApp(app);
}

function verifyApp(app) {
  verifyArchitecture(app, productName);
  execFileSync('codesign', ['--verify', '--deep', '--strict', app]);
}

async function main() {
  const temp = fs.mkdtempSync(path.join(os.tmpdir(), 'anymine-mac-'));
  try {
    const runtime = await resolveRuntime(temp);
    const native = arch === nativeArch;
    const filename = native ? productName + '.app' : `${productName}-${version}-macOS-${arch}.zip`;
    const output = path.join(dist, filename);
    copyApp.buildInStage(output, (next, stage) => {
      if (native) return prepareMac(runtime, next, stage);
      // Solo lo ZIP arriva in dist. L'altra app resta fuori dalle cartelle di lavoro del Mac.
      const app = path.join(temp, productName + '.app');
      prepareMac(runtime, app, temp);
      execFileSync('ditto', ['-c', '-k', '--norsrc', '--keepParent', app, next]);
      const check = path.join(temp, 'check');
      fs.mkdirSync(check);
      execFileSync('ditto', ['-x', '-k', next, check]);
      verifyApp(path.join(check, productName + '.app'));
    });
    console.log(output);
  } finally {
    fs.rmSync(temp, { recursive: true, force: true });
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
