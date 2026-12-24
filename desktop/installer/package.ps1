param(
    [string]$MakeNsis = "makensis.exe",
    [switch]$SandboxTest,
    [switch]$ReuseBuild
)
$ErrorActionPreference = "Stop"
$desktop = (Resolve-Path -LiteralPath "$PSScriptRoot\..").Path
$config = Get-Content -LiteralPath "$desktop\tauri.conf.json" -Raw -Encoding UTF8 | ConvertFrom-Json
$version = $config.version
if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Invalid product version" }
$compiler = (Get-Command $MakeNsis -CommandType Application -ErrorAction Stop).Source
if (!$ReuseBuild) {
    & cargo build --manifest-path "$desktop\Cargo.toml" --release --locked
    if ($LASTEXITCODE) { throw "Cargo build failed" }
}
$exe = Get-Item -LiteralPath "$desktop\target\release\agenttree-desktop.exe"
if ($exe.VersionInfo.ProductVersion -ne $version) { throw "Desktop versions disagree" }
if ((& rustc -vV) -notcontains 'host: x86_64-pc-windows-msvc') { throw "Expected the Windows x64 MSVC toolchain" }

$folder = "$desktop\target\release\bundle"
New-Item -ItemType Directory -Path $folder -Force | Out-Null
$suffix = if ($SandboxTest) { 'sandbox' } else { 'setup' }
$name = "AgentTree-$version-x64-$suffix.exe"
$arguments = @('/INPUTCHARSET','UTF8','/V2',"/DVERSION=$version","/DOUTPUT=$folder\$name")
if ($SandboxTest) { $arguments += '/DSANDBOX_TEST' }
& $compiler @arguments "$PSScriptRoot\AgentTree.nsi"
if ($LASTEXITCODE) { throw "NSIS compilation failed" }
$hash = (Get-FileHash -LiteralPath "$folder\$name" -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$folder\$name.sha256" -Encoding ASCII -Value "$hash  $name"
Write-Output "$folder\$name"
Write-Output $hash
