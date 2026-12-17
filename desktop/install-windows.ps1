param(
  [Parameter(Mandatory)][string]$AppDir,
  [Parameter(Mandatory)][string]$Stage,
  [Parameter(Mandatory)][int]$ParentPid
)
$ErrorActionPreference = 'Stop'
$newApp = Join-Path $Stage 'AniMine'
$previous = Join-Path $Stage 'previous'
$exe = Join-Path $AppDir 'AniMine.exe'
$stageName = [IO.Path]::GetFileName($Stage)
$started = Join-Path $Stage 'started'
$proceed = Join-Path $Stage 'proceed'

function Move-AppDirectory([string]$Source, [string]$Destination) {
  # Windows puo trattenere i file di Electron per qualche secondo dopo la chiusura.
  for ($attempt = 0; ; $attempt++) {
    try {
      [IO.Directory]::Move($Source, $Destination)
      return
    } catch {
      if ($attempt -ge 119) { throw }
      Start-Sleep -Milliseconds 250
    }
  }
}

# Conserva qualunque contenuto estraneo, anche se aggiunto durante il riavvio.
function Remove-ReplacedFiles([IO.DirectoryInfo]$Old, [string]$Replacement) {
  if ($Old.Attributes -band [IO.FileAttributes]::ReparsePoint) { return }
  foreach ($item in $Old.GetFileSystemInfos()) {
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { continue }
    $peer = Join-Path $Replacement $item.Name
    if ($item -is [IO.DirectoryInfo]) {
      if ([IO.Directory]::Exists($peer)) { Remove-ReplacedFiles $item $peer }
    } elseif ([IO.File]::Exists($peer)) {
      $item.Delete()
    }
  }
  if ($Old.GetFileSystemInfos().Length -eq 0) { $Old.Delete() }
}

if ($Stage -ne $PSScriptRoot -or $stageName -notmatch '^\.animine-update-[a-zA-Z0-9]{6}$' -or
    [IO.Path]::GetDirectoryName($Stage) -ne [IO.Path]::GetDirectoryName($AppDir) -or
    ![IO.File]::Exists($exe) -or (Test-Path -LiteralPath $previous)) { exit 1 }
$version = [Diagnostics.FileVersionInfo]::GetVersionInfo((Join-Path $newApp 'AniMine.exe')).ProductVersion
$parent = [Diagnostics.Process]::GetProcessById($ParentPid)
$null = $parent.Handle
[IO.File]::WriteAllText((Join-Path $Stage 'armed'), '')
if (!$parent.WaitForExit(60000)) { exit 1 }
for ($i = 0; $i -lt 50 -and ![IO.File]::Exists($proceed); $i++) {
  Start-Sleep -Milliseconds 100
}
if (![IO.File]::Exists($proceed)) { exit 1 }

# I processi secondari di Electron (GPU, rete, crashpad) possono restare attivi
# qualche secondo dopo il principale e bloccare lo spostamento della cartella.
$appPrefix = $AppDir.TrimEnd('\') + '\'
for ($i = 0; $i -lt 120; $i++) {
  $running = @(Get-Process -ErrorAction SilentlyContinue | Where-Object {
    $_.Path -and $_.Path.StartsWith($appPrefix, [StringComparison]::OrdinalIgnoreCase)
  })
  if ($running.Count -eq 0) { break }
  Start-Sleep -Milliseconds 250
}

$moved = $false
$installed = $false
try {
  Move-AppDirectory $AppDir $previous
  $moved = $true
  Move-AppDirectory $newApp $AppDir
  $installed = $true
  $child = Start-Process -FilePath $exe -WorkingDirectory $AppDir -PassThru -ArgumentList "--animine-update=$stageName"
  # Solo l'app che ha caricato la libreria puo confermare l'avvio.
  for ($i = 0; $i -lt 240; $i++) {
    if ([IO.File]::Exists($started) -and [IO.File]::ReadAllText($started).Trim() -ceq $version) { break }
    if ($child.WaitForExit(250)) { throw 'Avvio della nuova versione interrotto.' }
  }
  # Nessun segnale, ma il programma e ancora attivo. Lascia intatto il backup.
  if ($i -ge 240) { exit 1 }
} catch {
  $message = 'Aggiornamento non riuscito. '
  try {
    if ($installed) { Move-AppDirectory $AppDir $newApp }
    if ($moved) { Move-AppDirectory $previous $AppDir }
    Start-Process -FilePath $exe -WorkingDirectory $AppDir
    $message += 'Ho riaperto la versione precedente. Riprova tra poco.'
  } catch {
    $location = if ([IO.Directory]::Exists($previous)) { $previous } else { $AppDir }
    $message += "Trovi la versione precedente in $location."
  }
  Add-Type -AssemblyName System.Windows.Forms
  [void][Windows.Forms.MessageBox]::Show($message, 'AniMine')
  exit 1
}

# Un problema di pulizia non deve annullare un aggiornamento riuscito.
Remove-ReplacedFiles ([IO.DirectoryInfo]::new($previous)) $AppDir
foreach ($file in @('armed', 'proceed', 'started', 'install-windows.ps1')) {
  [IO.File]::Delete((Join-Path $Stage $file))
}
Set-Location -LiteralPath $AppDir
[Environment]::CurrentDirectory = $AppDir
if ([IO.Directory]::GetFileSystemEntries($Stage).Length -eq 0) { [IO.Directory]::Delete($Stage) }
