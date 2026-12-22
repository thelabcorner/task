<#
.SYNOPSIS
  At-decision verification of the vendored VectorIPC native sources.

.DESCRIPTION
  For every vendor/MANIFEST.sha256 entry, checks BOTH:
    1. SHA-256(file) == manifest digest
    2. git blob hash(file) == canonical merged VectorIPC commit:<path>
       (default pinned PR #4 merge SHA, independent of the local main branch).
  Fully offline (local git object reads only, no network).
  Exit codes: 0 = all entries match, 1 = mismatch, 2 = prerequisite/usage error.

.PARAMETER CanonicalRepo
  Path to the canonical vector-ipc checkout. Default resolves the sibling
  checkout relative to this script: <WebstormProjects>\vector-ipc where this
  crate lives at <WebstormProjects>\task\crates\vectoripc-sys.

.PARAMETER Ref
  Canonical ref to compare blobs against. Default: HEAD.

.EXAMPLE
  powershell -NoProfile -File vendor\verify-vendor.ps1
  powershell -NoProfile -File vendor\verify-vendor.ps1 -CanonicalRepo C:\path\to\vector-ipc -Ref daf0d4f955b30fa6786181642caa036e3dc81b7d
#>
param(
    [string]$CanonicalRepo = (Join-Path $PSScriptRoot '..\..\..\..\vector-ipc'),
    [string]$Ref = 'fab6e9397ddcdb63b2faa5a30742a42bb5514d67'
)

$ErrorActionPreference = 'Stop'
$vendor = $PSScriptRoot
$manifestPath = Join-Path $vendor 'MANIFEST.sha256'

if (-not (Test-Path -LiteralPath $manifestPath)) {
    Write-Error "MANIFEST.sha256 not found at $manifestPath"
    exit 2
}
if (-not (Test-Path -LiteralPath (Join-Path $CanonicalRepo '.git'))) {
    Write-Error "Canonical repo not found at $CanonicalRepo (pass -CanonicalRepo)"
    exit 2
}
$null = Get-Command git -ErrorAction Stop

$refCommit = (git -C $CanonicalRepo rev-parse $Ref).Trim()
Write-Host "canonical repo : $CanonicalRepo"
Write-Host "ref $Ref : $refCommit"

$lines = Get-Content -LiteralPath $manifestPath | Where-Object { $_ -notmatch '^\s*#' -and $_ -match '\S' }
$failures = 0
foreach ($line in $lines) {
    $parts = $line -split '  ', 2
    if ($parts.Count -ne 2) {
        Write-Host "MALFORMED manifest line: $line"
        $failures++
        continue
    }
    $expectedSha = $parts[0].Trim().ToLower()
    $rel = $parts[1].Trim()
    $file = Join-Path $vendor ($rel -replace '/', '\')
    if (-not (Test-Path -LiteralPath $file)) {
        Write-Host "MISSING  $rel"
        $failures++
        continue
    }
    $actualSha = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLower()
    $blob = (git -C $CanonicalRepo hash-object $file).Trim()
    $refBlob = (git -C $CanonicalRepo rev-parse "${refCommit}:$rel").Trim()
    if ($actualSha -eq $expectedSha -and $blob -eq $refBlob) {
        Write-Host "MATCH    $rel sha256=$actualSha"
    } else {
        Write-Host "MISMATCH $rel sha256=$actualSha manifest=$expectedSha blob=$blob ref=$refBlob"
        $failures++
    }
}

$total = @($lines).Count
if ($failures -eq 0) {
    Write-Host "vendor verification PASS ($total/$total)"
    exit 0
}
Write-Host "vendor verification FAIL ($($total - $failures)/$total ok, $failures mismatch)"
exit 1
