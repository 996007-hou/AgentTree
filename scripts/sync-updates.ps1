# Run after a verified desktop version commit. PublishNow is for explicit releases.
param([switch]$CheckOnly, [switch]$PublishNow)
$ErrorActionPreference = 'Stop'

function Invoke-ProjectGit {
    $output = & git -c http.version=HTTP/1.1 @args
    if ($LASTEXITCODE -ne 0) { throw "git $($args[0]) failed" }
    return $output
}
function Get-DesktopVersion([string]$Revision) {
    $json = (Invoke-ProjectGit show "${Revision}:desktop/tauri.conf.json") -join [Environment]::NewLine
    $version = ($json | ConvertFrom-Json).version
    if ($version -notmatch '^\d+\.\d+\.\d+$') { throw "Missing version in $Revision" }
    return $version
}
Push-Location -LiteralPath "$PSScriptRoot\.."
try {
    if ((Invoke-ProjectGit branch --show-current) -ne 'main') { throw 'Run on main only' }
    $remote = 'https://github.com/996007-hou/AgentTree.git'
    if ((Invoke-ProjectGit remote get-url origin) -ne $remote -or
        ((Invoke-ProjectGit remote get-url --push --all origin) -join ',') -ne $remote) { throw 'Unexpected origin' }
    if (!$CheckOnly) { Invoke-ProjectGit fetch origin main }
    $base = Invoke-ProjectGit rev-parse origin/main
    Invoke-ProjectGit merge-base --is-ancestor $base HEAD
    $version = Get-DesktopVersion $base
    $pending = 0
    $target = $null
    foreach ($rev in (Invoke-ProjectGit rev-list --reverse --first-parent "$base..HEAD" -- desktop/tauri.conf.json)) {
        $next = Get-DesktopVersion $rev
        if ($next -eq $version) { continue }
        if ([version]$next -lt [version]$version) { throw 'Version decreased. Review the history.' }
        $version = $next
        $pending++
        if ($pending % 5 -eq 0) { $target = $rev }
    }
    Write-Output "Pending desktop updates: $pending. Batch size: 5."
    if ($PublishNow) { $target = Invoke-ProjectGit rev-parse HEAD }
    if (!$target -or $CheckOnly) { return }
    if (Invoke-ProjectGit status --porcelain) { throw 'Review uncommitted changes first' }
    Invoke-ProjectGit diff --check $base $target
    Invoke-ProjectGit push origin "${target}:refs/heads/main"
    $actual = (Invoke-ProjectGit ls-remote origin refs/heads/main) -split '\s+'
    if ($actual[0] -ne $target) { throw 'Remote verification failed' }
    Write-Output "Verified origin/main at $target"
} finally {
    Pop-Location
}
