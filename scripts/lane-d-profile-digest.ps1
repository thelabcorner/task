# Lane-D release evidence helper: deterministic whole-tree digest of a Windows
# directory (file set + per-file SHA-256 + size + last-write ticks).
#
# Read-only. Opens every file with FileShare ReadWrite|Delete so a directory held
# open by a live WebView2 profile can still be measured instead of throwing.
# A file that cannot be read is recorded as UNREADABLE in the manifest and makes
# the run non-clean, so a locked tree can never silently "match".
#
# Usage:
#   pwsh -NoProfile -File scripts/lane-d-profile-digest.ps1 `
#     -Path "$env:LOCALAPPDATA\dev.thelabcorner.task" `
#     -OutputPath artifacts/rc-2026-11-11/native-runtime-profile-before.json `
#     -ManifestPath artifacts/rc-2026-11-11/native-runtime-profile-before.manifest.txt
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$Path,
  [string]$OutputPath,
  [string]$ManifestPath,
  [string]$Label = 'profile'
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

$root = [IO.Path]::GetFullPath($Path)
if (-not [IO.Directory]::Exists($root)) {
  throw "Directory does not exist: $root"
}

$sha = [Security.Cryptography.SHA256]::Create()
$clock = [Diagnostics.Stopwatch]::StartNew()
$files = @([IO.Directory]::EnumerateFiles($root, '*', [IO.SearchOption]::AllDirectories) |
  Sort-Object -CaseSensitive)
$manifest = New-Object Text.StringBuilder
$unreadable = New-Object 'System.Collections.Generic.List[string]'
$bytes = 0L

foreach ($file in $files) {
  $rel = $file.Substring($root.Length)
  $length = -1L
  $ticks = -1L
  $hash = 'UNREADABLE'
  try {
    $info = [IO.FileInfo]::new($file)
    $length = $info.Length
    $ticks = $info.LastWriteTimeUtc.Ticks
    $stream = [IO.FileStream]::new(
      $file,
      [IO.FileMode]::Open,
      [IO.FileAccess]::Read,
      ([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete),
      65536,
      [IO.FileOptions]::SequentialScan)
    try {
      $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '')
    } finally {
      $stream.Dispose()
    }
    $bytes += $length
  } catch {
    $unreadable.Add("$rel :: $($_.Exception.GetType().Name)")
  }
  [void]$manifest.AppendLine("$rel|$length|$ticks|$hash")
}

$treeHash = [BitConverter]::ToString(
  $sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($manifest.ToString()))
).Replace('-', '')

$report = [pscustomobject][ordered]@{
  kind            = 'lane-d-profile-digest'
  label           = $Label
  path            = $root
  algorithm       = 'sha256(manifest of "<relpath>|<bytes>|<lastWriteUtcTicks>|<sha256>", ordinal sort)'
  observedAtUtc   = [DateTime]::UtcNow.ToString('o')
  fileCount       = $files.Count
  totalBytes      = $bytes
  unreadableCount = $unreadable.Count
  unreadable      = @($unreadable)
  treeSha256      = $treeHash
  clean           = ($unreadable.Count -eq 0)
  elapsedMs       = [math]::Round($clock.Elapsed.TotalMilliseconds, 1)
}

$json = $report | ConvertTo-Json -Depth 6
if ($ManifestPath) {
  $dest = [IO.Path]::GetFullPath($ManifestPath)
  $dir = [IO.Path]::GetDirectoryName($dest)
  if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
  [IO.File]::WriteAllText($dest, $manifest.ToString(), [Text.UTF8Encoding]::new($false))
}
if ($OutputPath) {
  $dest = [IO.Path]::GetFullPath($OutputPath)
  $dir = [IO.Path]::GetDirectoryName($dest)
  if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
  [IO.File]::WriteAllText($dest, $json, [Text.UTF8Encoding]::new($false))
}
$json
if (-not $report.clean) { exit 2 }
