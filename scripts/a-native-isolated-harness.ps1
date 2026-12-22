# A-owned native test isolation harness.
#
# Builds a release-optimized Task with a DISTINCT Tauri identifier. On Windows
# Tauri forces the WebView2 data directory to app_local_data_dir() when the
# builder sets none; that path, the archive DB, the icon cache and the
# window-state config are all identifier-derived. A different identifier
# therefore isolates every Tauri-managed path together.
#
# Safety contract:
# - Preflight is the default; it builds/launches nothing and writes nothing.
# - Build/Measure require explicit -AuthorizeBuild/-AuthorizeLaunch.
# - The real app-data tree, %LOCALAPPDATA%\Task (fixed dump folder) and any
#   *.WebView2 fallback directory are snapshotted before/after Measure. Any
#   change fails the run; nothing is repaired.
# - A running real Task.exe refuses the run; it is never stopped.
# - Dumps and VirusTotal/sigcheck helpers are never exercised here.

[CmdletBinding()]
param(
  [ValidateSet("Preflight", "Build", "Measure")]
  [string]$Mode = "Preflight",
  [switch]$AuthorizeBuild,
  [switch]$AuthorizeLaunch,
  [switch]$ResetIsolatedProfile,
  [switch]$RequireBinaryIdentifier,
  [string]$ExpectedSourceHash = "",
  [string]$ExpectedExeSha256 = "",
  [int]$WarmupSeconds = 120,
  [int]$Samples = 10,
  [int]$SampleIntervalMs = 1000,
  [string]$EvidencePath = ""
)

$ErrorActionPreference = "Stop"

$repo = Split-Path -Parent $PSScriptRoot
$configPath = Join-Path $repo "src-tauri\tauri.isolated-test.conf.json"
$targetDir = Join-Path $repo "src-tauri\target\a-isolated-test"
$testExe = Join-Path $targetDir "release\task.exe"
$realIdentifier = "dev.thelabcorner.task"
$mutexName = "Local\TaskParityCargo_20261101_v1"

function Fail([string]$Message) {
  [Console]::Error.WriteLine($Message)
  exit 2
}

if (!(Test-Path -LiteralPath $configPath)) {
  Fail "Missing isolated test config: $configPath"
}
$config = Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$identifier = [string]$config.identifier
if ([string]::IsNullOrWhiteSpace($identifier) -or $identifier -eq $realIdentifier) {
  Fail "Isolated config must declare a non-empty identifier different from '$realIdentifier'."
}
if ($config.bundle.active -ne $false) {
  Fail "Isolated config must set bundle.active=false; it must never build an installer."
}
if (![string]::IsNullOrWhiteSpace([string]$config.build.beforeBuildCommand)) {
  Fail "Isolated config must set beforeBuildCommand='' so the build cannot overwrite shared dist/."
}
if ([string]::IsNullOrWhiteSpace($env:LOCALAPPDATA) -or [string]::IsNullOrWhiteSpace($env:APPDATA)) {
  Fail "LOCALAPPDATA/APPDATA are required for Windows profile isolation checks."
}

$realRoot = Join-Path $env:LOCALAPPDATA $realIdentifier
$realConfig = Join-Path $env:APPDATA $realIdentifier
$dumpRoot = Join-Path $env:LOCALAPPDATA "Task"
$isolatedRoot = Join-Path $env:LOCALAPPDATA $identifier
$isolatedConfig = Join-Path $env:APPDATA $identifier
if ($isolatedRoot -eq $realRoot -or $isolatedConfig -eq $realConfig) {
  Fail "Isolated paths collide with the real profile; refusing."
}

function Get-WebViewDirNames {
  if (!(Test-Path -LiteralPath $env:LOCALAPPDATA)) { return @() }
  return @(Get-ChildItem -LiteralPath $env:LOCALAPPDATA -Directory -Force -ErrorAction SilentlyContinue |
    Where-Object { $_.Name -match '(?i)\.WebView2$' } |
    Select-Object -ExpandProperty Name |
    Sort-Object)
}

function Get-SourceHash {
  $files = @()
  foreach ($relative in @("src", "src-tauri\src", "dist")) {
    $path = Join-Path $repo $relative
    if (Test-Path -LiteralPath $path) {
      $files += Get-ChildItem -LiteralPath $path -Recurse -File -ErrorAction SilentlyContinue
    }
  }
  foreach ($relative in @(
    "package.json",
    "pnpm-lock.yaml",
    "src-tauri\Cargo.toml",
    "src-tauri\tauri.conf.json",
    "src-tauri\tauri.isolated-test.conf.json"
  )) {
    $path = Join-Path $repo $relative
    if (Test-Path -LiteralPath $path) {
      $files += Get-Item -LiteralPath $path
    }
  }
  $lines = foreach ($file in ($files | Sort-Object FullName -Unique)) {
    $relative = $file.FullName.Substring($repo.Length).TrimStart('\')
    $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
    "$relative`t$hash"
  }
  $bytes = [Text.Encoding]::UTF8.GetBytes(($lines -join "`n"))
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    ([BitConverter]::ToString($sha.ComputeHash($bytes)) -replace '-','')
  } finally {
    $sha.Dispose()
  }
}

function Test-BinaryContains([string]$Path, [string]$Needle) {
  $bytes = [IO.File]::ReadAllBytes($Path)
  $text = [Text.Encoding]::UTF8.GetString($bytes)
  return $text.IndexOf($Needle, [StringComparison]::Ordinal) -ge 0
}

function Get-ProfileSnapshot([string]$Path) {
  if (!(Test-Path -LiteralPath $Path)) {
    return [ordered]@{
      exists = $false
      fileCount = 0
      totalLength = 0
      newestWriteUtc = $null
      manifestSha256 = $null
      sqlite = @()
    }
  }
  $files = @(Get-ChildItem -LiteralPath $Path -Recurse -File -Force -ErrorAction SilentlyContinue)
  $sqlite = @()
  $lines = foreach ($file in ($files | Sort-Object FullName)) {
    $relative = $file.FullName.Substring($Path.Length).TrimStart('\')
    $hash = ""
    if ($file.Name -match '(?i)\.sqlite(?:-wal|-shm)?$') {
      $hash = (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash
      $sqlite += [ordered]@{
        relative = $relative
        length = $file.Length
        lastWriteUtc = $file.LastWriteTimeUtc.ToString("o")
        sha256 = $hash
      }
    }
    "$relative`t$($file.Length)`t$($file.LastWriteTimeUtc.ToString('o'))`t$hash"
  }
  $manifest = [Text.Encoding]::UTF8.GetBytes(($lines -join "`n"))
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    $manifestHash = ([BitConverter]::ToString($sha.ComputeHash($manifest)) -replace '-','')
  } finally {
    $sha.Dispose()
  }
  $newest = $files | Sort-Object LastWriteTimeUtc -Descending | Select-Object -First 1
  [ordered]@{
    exists = $true
    fileCount = $files.Count
    totalLength = ($files | Measure-Object -Property Length -Sum).Sum
    newestWriteUtc = if ($newest) { $newest.LastWriteTimeUtc.ToString("o") } else { $null }
    manifestSha256 = $manifestHash
    sqlite = @($sqlite | Sort-Object { $_.relative })
  }
}

function Get-SnapshotHash($Snapshot) {
  $json = ConvertTo-Json -InputObject @($Snapshot) -Depth 6 -Compress
  $sha = [Security.Cryptography.SHA256]::Create()
  try {
    ([BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($json))) -replace '-','')
  } finally {
    $sha.Dispose()
  }
}

function Get-ProfileState {
  [ordered]@{
    local = Get-ProfileSnapshot $realRoot
    roaming = Get-ProfileSnapshot $realConfig
    dumps = Get-ProfileSnapshot $dumpRoot
    webViewDirs = @(Get-WebViewDirNames)
  }
}

function Compare-ProfileState($Before, $After) {
  $localUnchanged = (Get-SnapshotHash $Before.local) -eq (Get-SnapshotHash $After.local)
  $roamingUnchanged = (Get-SnapshotHash $Before.roaming) -eq (Get-SnapshotHash $After.roaming)
  $dumpsUnchanged = (Get-SnapshotHash $Before.dumps) -eq (Get-SnapshotHash $After.dumps)
  $newWebViewDirs = @($After.webViewDirs | Where-Object { $Before.webViewDirs -notcontains $_ })
  [ordered]@{
    localUnchanged = $localUnchanged
    roamingUnchanged = $roamingUnchanged
    dumpsUnchanged = $dumpsUnchanged
    newWebViewFallbackDirs = $newWebViewDirs
    unchanged = $localUnchanged -and $roamingUnchanged -and $dumpsUnchanged -and ($newWebViewDirs.Count -eq 0)
    beforeHash = Get-SnapshotHash @($Before.local, $Before.roaming, $Before.dumps, $Before.webViewDirs)
    afterHash = Get-SnapshotHash @($After.local, $After.roaming, $After.dumps, $After.webViewDirs)
    before = $Before
    after = $After
  }
}

function Get-DescendantIds([int]$RootPid) {
  $all = Get-CimInstance Win32_Process -ErrorAction SilentlyContinue |
    Select-Object ProcessId, ParentProcessId
  $ids = @($RootPid)
  $changed = $true
  while ($changed) {
    $changed = $false
    foreach ($process in $all) {
      $processId = [int]$process.ProcessId
      $parentId = [int]$process.ParentProcessId
      if (($ids -contains $parentId) -and ($ids -notcontains $processId)) {
        $ids += $processId
        $changed = $true
      }
    }
  }
  return $ids
}

function Get-ProcessSample([int]$RootPid, [int]$IntervalMs) {
  $tree = Get-DescendantIds $RootPid
  $before = @{}
  foreach ($processId in $tree) {
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if ($process) {
      $before[$processId] = [ordered]@{
        cpuMs = $process.TotalProcessorTime.TotalMilliseconds
        privateBytes = $process.PrivateMemorySize64
        workingSetBytes = $process.WorkingSet64
        name = $process.ProcessName
      }
    }
  }
  Start-Sleep -Milliseconds $IntervalMs
  $rows = @()
  $totalCpuMs = 0.0
  $totalPrivate = 0L
  $totalWorkingSet = 0L
  foreach ($processId in $tree) {
    $process = Get-Process -Id $processId -ErrorAction SilentlyContinue
    if (!$process -or !$before.ContainsKey($processId)) { continue }
    $prior = $before[$processId]
    $cpuMs = [Math]::Max(0.0, $process.TotalProcessorTime.TotalMilliseconds - $prior.cpuMs)
    $totalCpuMs += $cpuMs
    $totalPrivate += $process.PrivateMemorySize64
    $totalWorkingSet += $process.WorkingSet64
    $rows += [ordered]@{
      pid = $processId
      name = $process.ProcessName
      cpuPercentOfMachine = [Math]::Round(
        ($cpuMs / [Math]::Max(1, $IntervalMs) / [Math]::Max(1, [Environment]::ProcessorCount)) * 100.0, 3)
      privateBytes = $process.PrivateMemorySize64
      workingSetBytes = $process.WorkingSet64
    }
  }
  [ordered]@{
    at = (Get-Date).ToString("o")
    processCount = $rows.Count
    totalCpuPercentOfMachine = [Math]::Round(
      ($totalCpuMs / [Math]::Max(1, $IntervalMs) / [Math]::Max(1, [Environment]::ProcessorCount)) * 100.0, 3)
    totalPrivateBytes = $totalPrivate
    totalWorkingSetBytes = $totalWorkingSet
    processes = $rows
  }
}

function Assert-NoRealTaskRunning([string]$TestExe) {
  $running = Get-Process -Name "task" -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -and ([IO.Path]::GetFullPath($_.Path) -ne [IO.Path]::GetFullPath($TestExe)) }
  if ($running) {
    $details = ($running | ForEach-Object { "$($_.Id) $($_.Path)" }) -join "; "
    Fail "A real Task.exe is running ($details). Refusing to measure; never stop the user's app. Use a separate user/VM or close it yourself."
  }
}

$sourceHash = Get-SourceHash
$frontendIndex = Join-Path $repo "dist\index.html"
$summary = [ordered]@{
  mode = $Mode
  identifier = $identifier
  identifierSource = $configPath
  configSha256 = (Get-FileHash -LiteralPath $configPath -Algorithm SHA256).Hash
  realProfile = [ordered]@{ local = $realRoot; roaming = $realConfig; fixedDumpFolder = $dumpRoot }
  isolatedProfile = [ordered]@{ local = $isolatedRoot; roaming = $isolatedConfig }
  targetDir = $targetDir
  testExe = $testExe
  sourceHash = $sourceHash
  frontendDistPresent = Test-Path -LiteralPath $frontendIndex
}

if ($Mode -eq "Preflight") {
  Assert-NoRealTaskRunning $testExe
  $state = Get-ProfileState
  $summary.realProfileEntryCount = [int]$state.local.fileCount + [int]$state.roaming.fileCount
  $summary.fixedDumpEntryCount = [int]$state.dumps.fileCount
  $summary.webViewDirs = @($state.webViewDirs)
  $summary.realProfileSnapshotHash = Get-SnapshotHash @($state.local, $state.roaming, $state.dumps, $state.webViewDirs)
  $summary.buildCommand = "`$env:CARGO_TARGET_DIR='$targetDir'; pnpm tauri build --no-bundle --config '$configPath'"
  $summary.measureCommand = "powershell -NoProfile -File scripts\a-native-isolated-harness.ps1 -Mode Measure -AuthorizeLaunch -ExpectedSourceHash $sourceHash -ExpectedExeSha256 <Build testExeSha256>"
  $summary.note = "Dry-run only. Identifier isolation covers Tauri-managed app data; fixed dump folder and *.WebView2 fallback are snapshotted. Dumps/sigcheck are never exercised."
  $summary | ConvertTo-Json -Depth 8
  exit 0
}

if ([string]::IsNullOrWhiteSpace($ExpectedSourceHash)) {
  Fail "Build/Measure require -ExpectedSourceHash from a frozen source state. Current: $sourceHash"
}
if ($ExpectedSourceHash -ne $sourceHash) {
  Fail "Source changed since the approved freeze. expected=$ExpectedSourceHash actual=$sourceHash"
}
if (!(Test-Path -LiteralPath $frontendIndex)) {
  Fail "dist/index.html is missing. Build the frozen frontend before the isolated native build."
}

if ($Mode -eq "Build") {
  if (!$AuthorizeBuild) {
    Fail "Build requires -AuthorizeBuild after the coordinator approves a frozen source state."
  }
  if ((Test-Path -LiteralPath $isolatedRoot) -and !$ResetIsolatedProfile) {
    Fail "Isolated profile already exists: $isolatedRoot. Pass -ResetIsolatedProfile to remove only that test profile."
  }
  if ($ResetIsolatedProfile) {
    if (Test-Path -LiteralPath $isolatedRoot) { Remove-Item -LiteralPath $isolatedRoot -Recurse -Force }
    if (Test-Path -LiteralPath $isolatedConfig) { Remove-Item -LiteralPath $isolatedConfig -Recurse -Force }
  }
  $env:CARGO_TARGET_DIR = $targetDir
  $mutex = [Threading.Mutex]::new($false, $mutexName)
  $owned = $false
  try {
    $owned = $mutex.WaitOne([TimeSpan]::FromMinutes(15))
    if (!$owned) { Fail "Cargo mutex unavailable; another peer owns compilation." }
    Write-Output "[A-isolation] Cargo mutex acquired"
    & pnpm tauri build --no-bundle --config $configPath
    $code = $LASTEXITCODE
  } finally {
    if ($owned) {
      try { $mutex.ReleaseMutex() | Out-Null } catch {}
    }
    $mutex.Dispose()
  }
  if ($code -ne 0) { Fail "Tauri build failed with exit code $code" }
  if (!(Test-Path -LiteralPath $testExe)) { Fail "Test executable missing after build: $testExe" }
  $buildExeSha256 = (Get-FileHash -LiteralPath $testExe -Algorithm SHA256).Hash
  if (![string]::IsNullOrWhiteSpace($ExpectedExeSha256) -and $ExpectedExeSha256 -ne $buildExeSha256) {
    Fail "Built executable hash does not match -ExpectedExeSha256. expected=$ExpectedExeSha256 actual=$buildExeSha256"
  }
  $summary.testExeSha256 = $buildExeSha256
  $summary.expectedExeSha256 = if ([string]::IsNullOrWhiteSpace($ExpectedExeSha256)) { $null } else { $ExpectedExeSha256 }
  $summary.testExeSize = (Get-Item -LiteralPath $testExe).Length
  $summary.measureCommand = "powershell -NoProfile -File scripts\a-native-isolated-harness.ps1 -Mode Measure -AuthorizeLaunch -ExpectedSourceHash $sourceHash -ExpectedExeSha256 $buildExeSha256"
  $binaryProbe = [ordered]@{
    isolatedIdentifierPresent = Test-BinaryContains $testExe $identifier
    probeMethod = "UTF-8 byte scan of built task.exe for the exact isolated identifier"
  }
  $summary.binaryIdentifierProbe = $binaryProbe
  if ($RequireBinaryIdentifier -and !$binaryProbe.isolatedIdentifierPresent) {
    Fail "Built binary does not contain the isolated identifier; refusing to treat it as isolated."
  }
  $summary | ConvertTo-Json -Depth 8
  exit 0
}

if ($Mode -eq "Measure") {
  if (!$AuthorizeLaunch) {
    Fail "Measure requires -AuthorizeLaunch. No native launch occurs by default."
  }
  if (!(Test-Path -LiteralPath $testExe)) {
    Fail "Test executable missing. Run -Mode Build with -AuthorizeBuild first."
  }
  $binaryProbe = [ordered]@{
    isolatedIdentifierPresent = Test-BinaryContains $testExe $identifier
    probeMethod = "UTF-8 byte scan of built task.exe for the exact isolated identifier"
  }
  if ([string]::IsNullOrWhiteSpace($ExpectedExeSha256)) {
    Fail "Measure requires -ExpectedExeSha256 from the authorized Build."
  }
  $actualExeSha256 = (Get-FileHash -LiteralPath $testExe -Algorithm SHA256).Hash
  if ($ExpectedExeSha256 -ne $actualExeSha256) {
    Fail "test.exe changed since the authorized Build. expected=$ExpectedExeSha256 actual=$actualExeSha256"
  }
  if ($RequireBinaryIdentifier -and !$binaryProbe.isolatedIdentifierPresent) {
    Fail "Built binary does not contain the isolated identifier; refusing to measure."
  }
  Assert-NoRealTaskRunning $testExe
  if (Test-Path -LiteralPath $isolatedRoot) {
    Fail "Isolated profile already exists before measurement: $isolatedRoot. Rebuild with -ResetIsolatedProfile or remove it deliberately."
  }
  if ([string]::IsNullOrWhiteSpace($EvidencePath)) {
    $stamp = Get-Date -Format "yyyyMMdd-HHmmss"
    $EvidencePath = Join-Path $repo "docs\coordination\task-parity-2026-11-01\A-native-isolation-evidence-$stamp.json"
  }
  $evidenceFull = [IO.Path]::GetFullPath($EvidencePath)
  if (!$evidenceFull.StartsWith([IO.Path]::GetFullPath($repo), [StringComparison]::OrdinalIgnoreCase)) {
    Fail "EvidencePath must remain inside the Task repository."
  }

  $before = Get-ProfileState
  $startedAt = Get-Date
  $psi = [Diagnostics.ProcessStartInfo]::new()
  $psi.FileName = $testExe
  $psi.WorkingDirectory = Split-Path -Parent $testExe
  $psi.UseShellExecute = $false
  $process = [Diagnostics.Process]::Start($psi)
  try {
    $isolatedCreatedAt = $null
    $deadline = (Get-Date).AddSeconds(30)
    while ((Get-Date) -lt $deadline) {
      if (Test-Path -LiteralPath $isolatedRoot) {
        $isolatedCreatedAt = (Get-Date).ToString("o")
        break
      }
      if ($process.HasExited) { Fail "Test process exited before creating the isolated profile." }
      Start-Sleep -Milliseconds 200
    }
    if (!$isolatedCreatedAt) {
      Fail "Isolated profile was not created: $isolatedRoot. Identifier isolation is not effective; aborting."
    }
    if ($WarmupSeconds -gt 0) { Start-Sleep -Seconds $WarmupSeconds }
    if ($process.HasExited) { Fail "Test process exited during warmup." }
    $measurements = @()
    for ($index = 0; $index -lt $Samples; $index++) {
      if ($process.HasExited) { break }
      $measurements += Get-ProcessSample -RootPid $process.Id -IntervalMs $SampleIntervalMs
    }
  } finally {
    if (!$process.HasExited) {
      & taskkill.exe /PID $process.Id /T /F 2>$null | Out-Null
      $process.WaitForExit(10000) | Out-Null
    }
  }
  Start-Sleep -Milliseconds 500
  $after = Get-ProfileState
  $comparison = Compare-ProfileState $before $after
  $hasWebView = Test-Path -LiteralPath (Join-Path $isolatedRoot "EBWebView")

  $summary.startedAt = $startedAt.ToString("o")
  $summary.finishedAt = (Get-Date).ToString("o")
  $summary.testExeSha256 = (Get-FileHash -LiteralPath $testExe -Algorithm SHA256).Hash
  $summary.warmupSeconds = $WarmupSeconds
  $summary.samplesRequested = $Samples
  $summary.sampleIntervalMs = $SampleIntervalMs
  $summary.measurements = @($measurements)
  $summary.isolatedProfileCreated = (Test-Path -LiteralPath $isolatedRoot)
  $summary.isolatedWebViewPresent = $hasWebView
  $summary.realProfile = $comparison
  $summary.realProfileUnchanged = $comparison.unchanged
  $summary.isolatedIdentifier = $identifier
  $summary.binaryIdentifierProbe = $binaryProbe
  $summary.expectedExeSha256 = $ExpectedExeSha256
  $summary.testExeSha256 = $actualExeSha256
  $summary.isolatedAppDataPathObserved = $isolatedRoot
  $summary.isolatedProfilePresentAfterRun = (Test-Path -LiteralPath $isolatedRoot)
  $summary.isolatedProfileCreatedAt = $isolatedCreatedAt
  $summary.isolatedAppDataPathSanityCheck = ([IO.Path]::GetFileName($isolatedRoot.TrimEnd('\')) -eq $identifier)
  $summary.verdict = if ($comparison.unchanged -and $hasWebView -and $summary.isolatedProfilePresentAfterRun) { "PASS" } else { "FAIL" }
  $summary.note = "Identifier-isolated release test build. Real profile, fixed dump folder and *.WebView2 fallback are evidence, not repair targets. This is not Taskmgr GUI parity."
  New-Item -ItemType Directory -Path (Split-Path -Parent $evidenceFull) -Force | Out-Null
  [IO.File]::WriteAllText($evidenceFull, ($summary | ConvertTo-Json -Depth 12), (New-Object Text.UTF8Encoding($false)))
  $summary | ConvertTo-Json -Depth 5
  if ($summary.verdict -ne "PASS") { exit 3 }
  exit 0
}



