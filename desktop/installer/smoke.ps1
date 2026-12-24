param(
    [string]$MakeNsis = "makensis.exe",
    [ValidatePattern('^\d+\.\d+\.\d+$')][string]$FromVersion
)
$ErrorActionPreference = "Stop"
& "$PSScriptRoot\package.ps1" -MakeNsis $MakeNsis -SandboxTest
$desktop = (Resolve-Path -LiteralPath "$PSScriptRoot\..").Path
$build = (Resolve-Path -LiteralPath "$desktop\target\release").Path
$version = (Get-Item -LiteralPath "$build\agenttree-desktop.exe").VersionInfo.ProductVersion
$setup = "$build\bundle\AgentTree-$version-x64-sandbox.exe"
$bundle = (Resolve-Path -LiteralPath "$build\bundle").Path
$testName = "test $([guid]::NewGuid())"
$root = (New-Item -ItemType Directory -Path (Join-Path $bundle $testName)).FullName
$install = "$root\Programs\AgentTree"
$exe = "$install\agenttree-desktop.exe"
$marker = "$install\keep.txt"
$expected = (Get-FileHash -LiteralPath "$build\agenttree-desktop.exe").Hash
$previousDataHome = $env:AGENTTREE_HOME
function Invoke-AgentTreeInstaller([string]$File, [string]$Arguments) {
    $process = Start-Process -FilePath $File -ArgumentList $Arguments -WindowStyle Hidden -PassThru -Wait
    if ($process.ExitCode -ne 0) { throw "Installer failed with code $($process.ExitCode)" }
}
try {
    $env:AGENTTREE_HOME = "$root\AgentTreeData"
    # NSIS requires /D to be the final argument without quotation marks.
    if ($FromVersion) {
        if ($version -eq $FromVersion) { throw "Expected a different source version" }
        $previous = "$build\bundle\AgentTree-$FromVersion-x64-sandbox.exe"
        Invoke-AgentTreeInstaller $previous "/S /D=$install"
        if ((Get-Item -LiteralPath $exe).VersionInfo.ProductVersion -ne $FromVersion) { throw "Old version missing" }
    }
    Set-Content -LiteralPath "$root\index-marker.txt" -Value "keep"
    $registration = Start-Process -FilePath "$build\agenttree-desktop.exe" -ArgumentList 'register','Codex' -WorkingDirectory $root -WindowStyle Hidden -PassThru -Wait
    if ($registration.ExitCode -ne 0) { throw 'Could not create isolated index' }
    $indexHash = (Get-FileHash -LiteralPath "$env:AGENTTREE_HOME\index.sqlite").Hash
    Invoke-AgentTreeInstaller $setup "/S /D=$install"
    if (!(Get-ChildItem -LiteralPath "$env:AGENTTREE_HOME\backups" -Filter '*-upgrade.sqlite' -File)) { throw 'Upgrade backup missing' }
    if ((Get-FileHash -LiteralPath "$env:AGENTTREE_HOME\index.sqlite").Hash -ne $indexHash) { throw 'Existing index changed during installation' }
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $expected) { throw "Payload mismatch" }
    $license = "$install\AgentTree-LICENSE.txt"
    if ((Get-FileHash -LiteralPath $license).Hash -ne (Get-FileHash -LiteralPath "$desktop\..\LICENSE").Hash) { throw "License mismatch" }
    Set-Content -LiteralPath $marker -Value "keep"
    Invoke-AgentTreeInstaller $setup "/S /D=$install"
    if ((Get-FileHash -LiteralPath $exe).Hash -ne $expected) { throw "Reinstall failed" }
    if ((Resolve-Path -LiteralPath $install).Path -ne "$root\Programs\AgentTree") { throw "Unexpected installation path" }
    Invoke-AgentTreeInstaller "$install\Uninstall.exe" "/S"
    if (Test-Path -LiteralPath $exe) { throw "Application still installed" }
    if (Test-Path -LiteralPath $license) { throw "License still installed" }
    if ((Get-Content -LiteralPath "$root\index-marker.txt") -ne "keep") { throw "Marker outside installation changed" }
    if ((Get-Content -LiteralPath $marker) -ne "keep") { throw "User file was changed" }
} finally {
    $env:AGENTTREE_HOME = $previousDataHome
    $testDirectory = Get-Item -LiteralPath $root -ErrorAction SilentlyContinue
    if ($testDirectory) {
        if ($testDirectory.Parent.FullName -eq $bundle -and $testDirectory.Name -eq $testName -and
            !($testDirectory.Attributes -band [IO.FileAttributes]::ReparsePoint) -and
            !(Get-ChildItem -LiteralPath $root -Recurse -Force -Attributes ReparsePoint)) {
            Remove-Item -LiteralPath $testDirectory.FullName -Recurse -Force
        } else {
            Write-Warning "Unexpected test directory or link. Temporary files were kept."
        }
    }
}
Write-Output "Isolated install, reinstall and uninstall passed."
