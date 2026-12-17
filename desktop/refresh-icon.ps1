param([Parameter(Mandatory)][string]$Executable)

Add-Type -Namespace AnyMine -Name Shell -MemberDefinition @'
[System.Runtime.InteropServices.DllImport("shell32.dll", CharSet = System.Runtime.InteropServices.CharSet.Unicode)]
public static extern void SHChangeNotify(int change, uint flags, string path, System.IntPtr unused);
'@
$exePath = (Resolve-Path -LiteralPath $Executable).Path
$pathAndFlush = 0x1005
[AnyMine.Shell]::SHChangeNotify(0x2000, $pathAndFlush, $exePath, [IntPtr]::Zero)
[AnyMine.Shell]::SHChangeNotify(0x1000, $pathAndFlush, (Split-Path -Parent $exePath), [IntPtr]::Zero)
