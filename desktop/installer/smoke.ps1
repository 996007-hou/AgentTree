param([string]$MakeNsis = "makensis.exe")
$ErrorActionPreference = "Stop"
& "$PSScriptRoot\package.ps1" -MakeNsis $MakeNsis -SandboxTest
$desktop = (Resolve-Path -LiteralPath "$PSScriptRoot\..").Path
$build = (Resolve-Path -LiteralPath "$desktop\target\release").Path
$version = (Get-Item -LiteralPath "$build\agenttree-desktop.exe").VersionInfo.ProductVersion
$setup = "$build\bundle\AgentTree-$version-x64-sandbox.exe"
$root = (New-Item -ItemType Directory -Path "$build\bundle\test $([guid]::NewGuid())").FullName
$install = "$root\Programs\AgentTree"
$exe = "$install\agenttree-desktop.exe"
$marker = "$install\keep.txt"
$expected = (Get-FileHash -LiteralPath "$build\agenttree-desktop.exe").Hash
function Invoke-AgentTreeInstaller([string]$File, [string]$Arguments) {
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru -Wait
    if ($process.ExitCode -ne 0) { throw "Installer failed with code $($process.ExitCode)" }
}
# NSIS requires /D to be the final argument without quotation marks.
Invoke-AgentTreeInstaller $setup "/S /D=$install"
if ((Get-FileHash -LiteralPath $exe).Hash -ne $expected) { throw "Payload mismatch" }
Set-Content -LiteralPath $marker -Value "keep"
Invoke-AgentTreeInstaller $setup "/S /D=$install"
if ((Get-FileHash -LiteralPath $exe).Hash -ne $expected) { throw "Reinstall failed" }
if ((Resolve-Path -LiteralPath $install).Path -ne "$root\Programs\AgentTree") { throw "Unexpected installation path" }
Invoke-AgentTreeInstaller "$install\Uninstall.exe" "/S"
if (Test-Path -LiteralPath $exe) { throw "Application still installed" }
if ((Get-Content -LiteralPath $marker) -ne "keep") { throw "User file was changed" }
Write-Output "Isolated install, reinstall and uninstall passed."
