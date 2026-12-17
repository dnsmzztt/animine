'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const { NtExecutable, NtExecutableResource, Data, Resource } = require('resedit');
const { productName, version } = require('../package.json');
const copyApp = require('./copy-app');
const output = path.join(root, 'dist', productName);

function prepareWindows(runtime, target) {
  fs.cpSync(runtime, target, {
    recursive: true,
    filter: file => !['electron.exe', 'default_app.asar'].includes(path.basename(file)),
  });
  const exe = NtExecutable.from(fs.readFileSync(path.join(runtime, 'electron.exe')), { ignoreCert: true });
  const resources = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(fs.readFileSync(path.join(__dirname, 'AnyMine.ico')));
  const groups = Resource.IconGroupEntry.fromEntries(resources.entries);
  for (const { id, lang } of groups.length ? groups : [{ id: 1, lang: 1033 }]) {
    Resource.IconGroupEntry.replaceIconsForResource(resources.entries, id, lang, icon.icons.map(item => item.data));
  }
  for (const info of Resource.VersionInfo.fromEntries(resources.entries)) {
    info.setFileVersion(version);
    info.setProductVersion(version);
    for (const lang of info.getAllLanguagesForStringValues()) {
      info.setStringValues(lang, {
        CompanyName: productName, FileDescription: productName, ProductName: productName,
        InternalName: `${productName}.exe`, OriginalFilename: `${productName}.exe`,
        FileVersion: version, ProductVersion: version,
      });
    }
    info.outputToResourceEntries(resources.entries);
  }
  resources.outputResource(exe);
  fs.writeFileSync(path.join(target, productName + '.exe'), Buffer.from(exe.generate()));
  copyApp(path.join(target, 'resources', 'app'),
    ['desktop/AnyMine.ico', 'desktop/prepare-windows.ps1', 'desktop/install-windows.ps1']);
}

function buildWindows(runtime) {
  copyApp.buildInStage(output, target => prepareWindows(runtime, target));
  const executable = path.join(output, productName + '.exe');
  if (process.platform === 'win32') {
    try {
      execFileSync('powershell.exe', [
        '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(__dirname, 'refresh-icon.ps1'), executable,
      ], { windowsHide: true });
    } catch {
      console.warn('Pacchetto creato. Windows non ha aggiornato la cache delle icone.');
    }
  }
  console.log(executable);
}

// Scarica il runtime Windows separatamente, senza sostituire Electron per Mac.
async function buildFromMac() {
  const { downloadArtifact } = require('@electron/get');
  const zip = await downloadArtifact({
    artifactName: 'electron', version: require('electron/package.json').version,
    platform: 'win32', arch: 'x64', checksums: require('electron/checksums.json'),
  });
  const runtime = fs.mkdtempSync(path.join(require('node:os').tmpdir(), 'anymine-win-'));
  try {
    execFileSync('ditto', ['-x', '-k', zip, runtime]);
    buildWindows(runtime);
  } finally {
    fs.rmSync(runtime, { recursive: true, force: true });
  }
}

if (process.platform === 'win32') buildWindows(path.dirname(require('electron')));
else if (process.platform === 'darwin') buildFromMac().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
else throw new Error('Esegui la build Windows su Windows o macOS.');
