# Source-bound, fail-closed VectorIPC vendoring from a VERIFIED merged commit.
# Neither the local vector-ipc main working tree nor any installed executable is modified.
param(
  [string]$Upstream = (Join-Path $PSScriptRoot '..\..\vector-ipc'),
  [string]$SourceTree = 'W:\Dev\vectoripc-w15-release-integration',
  [string]$Ref = 'fab6e9397ddcdb63b2faa5a30742a42bb5514d67'
)
$ErrorActionPreference='Stop'
$task=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$commit=(& git -C $Upstream rev-parse "$Ref^{commit}").Trim()
if($LASTEXITCODE -ne 0 -or $commit -ne $Ref) { throw "Upstream commit not available: $Ref" }
$sourceHead=(& git -C $SourceTree rev-parse HEAD).Trim()
if($LASTEXITCODE -ne 0 -or !$sourceHead) { throw 'Missing source candidate checkout' }
$native=@(
  'LICENSE',
  'include/vectoripc/vipc.h',
  'include/vectoripc/vipc_protocol.h',
  'src/core/vipc_protocol.c',
  'src/core/vipc_status.c',
  'src/platform/posix/vipc_posix_unimplemented.c',
  'src/platform/win/vipc_win_pipe.c'
)
$checked=@()
foreach($path in $native){
  $source=Join-Path $SourceTree ($path.Replace('/','\'))
  $blob=(& git -C $Upstream rev-parse "${commit}:$path").Trim()
  $actual=(& git -C $Upstream hash-object $source).Trim()
  if($LASTEXITCODE -ne 0 -or $blob -ne $actual){throw "Merged-commit source mismatch: $path"}
  $checked+=@{Relative=$path;Source=$source;Digest=(Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.ToLowerInvariant()}
}
$vendor=Join-Path $task 'crates\vectoripc-sys\vendor'
$backup=Join-Path $task ('artifacts\vectoripc-promote-'+(Get-Date -Format 'yyyyMMdd-HHmmss')+'-'+$PID)
New-Item -ItemType Directory -Path $backup -Force | Out-Null
foreach($item in $checked){
  $relative=$item.Relative.Replace('/','\')
  $destination=Join-Path $vendor $relative
  $prior=Join-Path $backup $relative
  New-Item -ItemType Directory -Path (Split-Path -Parent $prior) -Force | Out-Null
  Copy-Item -LiteralPath $destination -Destination $prior -ErrorAction Stop
}
Copy-Item -LiteralPath (Join-Path $vendor 'MANIFEST.sha256') -Destination (Join-Path $backup 'MANIFEST.sha256')
foreach($item in $checked){
  $destination=Join-Path $vendor $item.Relative.Replace('/','\')
  Copy-Item -LiteralPath $item.Source -Destination $destination -Force
  $actual=(Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
  if($actual -ne $item.Digest){throw "Copy integrity mismatch: $($item.Relative); original files backed up at $backup"}
}
$header=@(
  '# Task vendored VectorIPC native sources: merged upstream Windows W17 hardening (ABI VIPC/1.0)',
  '# upstream-repository: https://github.com/thelabcorner/vector-ipc',
  "# upstream-commit: $commit",
  '# upstream-pr: 4 (merged 2026-12-15)',
  '# local-crate-version: 0.1.4 (Task offline vendor snapshot; upstream manifests may differ)',
  "# source-tree-at-vendoring: $sourceHead",
  '# license: MIT (../LICENSE and LICENSE)',
  '# format: <sha256>  <path relative to vendor/> sorted by path'
)
$manifestLines=@($header)+@($checked | Sort-Object Relative | ForEach-Object {"$($_.Digest)  $($_.Relative)"})
[IO.File]::WriteAllText((Join-Path $vendor 'MANIFEST.sha256'),($manifestLines -join "`n")+"`n",[Text.UTF8Encoding]::new($false))
Write-Output "MERGED_COMMIT $commit"
Write-Output "VENDORED_NATIVE_FILES $($checked.Count)"
Write-Output "BACKUP_PATH $backup"
Write-Output "VENDORED_MANIFEST_SHA256 $((Get-FileHash (Join-Path $vendor 'MANIFEST.sha256') -Algorithm SHA256).Hash.ToLowerInvariant())"
