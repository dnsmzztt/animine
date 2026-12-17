param(
  [Parameter(Mandatory)][string]$Archive,
  [Parameter(Mandatory)][string]$Stage,
  [Parameter(Mandatory)][string]$AppDir,
  [Parameter(Mandatory)][string]$Version,
  [Parameter(Mandatory)][ValidateSet('x64','arm64')][string]$Arch
)
$ErrorActionPreference = 'Stop'
$current = Get-Item -LiteralPath $AppDir -Force
$work = Get-Item -LiteralPath $Stage -Force
$newApp = Join-Path $Stage 'AnyMine'

# La cartella portatile viene sostituita per intero. Non spostare mai una
# cartella generica (ad esempio Download), un collegamento o la libreria.
if (!$current.Parent -or $current.Parent.FullName -ne $work.Parent.FullName -or
    $current.Name -notmatch '^AnyMine([ ._-]|$)' -or $work.Name -notmatch '^\.anymine-update-[a-zA-Z0-9]{6}$' -or
    ($current.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    ($work.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    !(Test-Path -LiteralPath (Join-Path $AppDir 'AnyMine.exe') -PathType Leaf) -or
    (Test-Path -LiteralPath $newApp) -or (Test-Path -LiteralPath (Join-Path $Stage 'previous'))) {
  throw 'Per aggiornare, usa la cartella AnyMine estratta dallo ZIP in una posizione scrivibile.'
}
if ($env:ANYMINE_DATA_DIR -and ([IO.Path]::GetFullPath($env:ANYMINE_DATA_DIR) + '\').StartsWith(
    $current.FullName + '\', [StringComparison]::OrdinalIgnoreCase)) {
  throw 'Sposta la libreria fuori dalla cartella del programma prima di aggiornare.'
}

# L'app ha gia verificato SHA-256. Consenti solo la radice prevista nello ZIP.
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip = [IO.Compression.ZipFile]::OpenRead($Archive)
try {
  $size = 0L
  foreach ($entry in $zip.Entries) {
    $name = $entry.FullName.Replace('\', '/')
    $size += $entry.Length
    if (!$name.StartsWith('AnyMine/', [StringComparison]::Ordinal) -or
        $name -match ':|//|[ .](/|$)' -or $size -gt 2GB) {
      throw 'Archivio di aggiornamento non valido.'
    }
  }
  [IO.Compression.ZipFileExtensions]::ExtractToDirectory($zip, $Stage)
} finally {
  $zip.Dispose()
}

$exe = Join-Path $newApp 'AnyMine.exe'
$app = Join-Path $newApp 'resources\app'
$metadata = [IO.File]::ReadAllText((Join-Path $app 'package.json')) | ConvertFrom-Json
if ($metadata.name -cne 'anymine' -or $metadata.productName -cne 'AnyMine' -or $metadata.anyminePreview -or
    $metadata.version -cne $Version -or
    $metadata.main -cne 'desktop/main.js' -or
    ![IO.File]::Exists((Join-Path $app 'desktop\main.js')) -or
    ![IO.File]::Exists((Join-Path $app 'desktop\preload.js')) -or
    ![IO.File]::Exists((Join-Path $app 'public\index.html')) -or
    [Diagnostics.FileVersionInfo]::GetVersionInfo($exe).ProductVersion -cne $Version) {
  throw 'La versione del pacchetto non corrisponde alla release di AnyMine.'
}
$reader = [IO.BinaryReader]::new([IO.File]::OpenRead($exe))
try {
  $machine = if ($Arch -eq 'arm64') { 0xAA64 } else { 0x8664 }
  $reader.BaseStream.Position = 0x3c
  $reader.BaseStream.Position = $reader.ReadUInt32()
  if ($reader.ReadUInt32() -ne 0x4550 -or $reader.ReadUInt16() -ne $machine) {
    throw 'Il programma non corrisponde all''architettura di Windows.'
  }
} finally {
  $reader.Dispose()
}

foreach ($item in $current.GetFileSystemInfos()) {
  if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
      !(Test-Path -LiteralPath (Join-Path $newApp $item.Name))) {
    throw 'La cartella di AnyMine contiene altri file. Spostali prima di aggiornare.'
  }
}
