# Lane-D release evidence orchestrator: launch the canonical native Task exe with an
# ISOLATED WebView2 profile, prove live IPC, hold >=60 s, exit cleanly, and verify
# no orphaned webview processes and an unchanged real user profile.
#
# Safety envelope (deliberate, do not widen):
#   * no elevation: Process.Start with UseShellExecute=false inherits the harness token,
#     and the launched token's integrity level is measured and recorded;
#   * no installer, no MSI/NSIS, no registry writes, no IFEO, no Taskmgr changes;
#   * the real %LOCALAPPDATA% profile is digested before and after and never targeted;
#   * WEBVIEW2_USER_DATA_FOLDER points at a fresh temp directory, and isolation is
#     PROVEN from the launched msedgewebview2 child command lines, not assumed.
#
# Usage:
#   pwsh -NoProfile -File scripts/lane-d-native-runtime.ps1 `
#     -ExePath src-tauri/target/rc-20261111b/release/task.exe `
#     -OutDir artifacts/rc-2026-11-11 -HoldSeconds 75
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ExePath,
  [string]$OutDir = 'artifacts/rc-2026-11-11',
  [string]$Tag = 'native-runtime',
  [ValidateRange(60, 600)][int]$HoldSeconds = 75,
  [ValidateRange(5, 120)][int]$IpcGapSeconds = 15,
  [ValidateRange(0, 300)][int]$SettleBeforeAgentSeconds = 0,
  [string]$ProfilePath = "$env:LOCALAPPDATA\dev.thelabcorner.task",
  [string]$IsolatedAppDataPath = "$env:LOCALAPPDATA\dev.thelabcorner.task.isolated.rc20261111",
  [string]$McpExe = '',
  [switch]$SkipAgentAccess,
  [switch]$DefectProbeToggle,
  [switch]$SelfTest
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
$script:runError = $null
$script:mcpEndpoint = $null
$scriptRoot = Split-Path -Parent $PSCommandPath
$repoRoot = Split-Path -Parent $scriptRoot
$OutDir = if ([IO.Path]::IsPathRooted($OutDir)) { $OutDir } else { Join-Path $repoRoot $OutDir }
$ExePath = if ([IO.Path]::IsPathRooted($ExePath)) { $ExePath } else { Join-Path $repoRoot $ExePath }
if (-not [IO.Directory]::Exists($OutDir)) { [void][IO.Directory]::CreateDirectory($OutDir) }

function Write-Json($value, [string]$name) {
  $path = Join-Path $OutDir $name
  [IO.File]::WriteAllText($path, ($value | ConvertTo-Json -Depth 12), [Text.UTF8Encoding]::new($false))
  return $path
}

function Get-Sha256([string]$file) {
  $sha = [Security.Cryptography.SHA256]::Create()
  $stream = [IO.File]::OpenRead($file)
  try { return [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-', '') }
  finally { $stream.Dispose(); $sha.Dispose() }
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class LaneDToken {
  [DllImport("kernel32.dll", SetLastError=true)] static extern IntPtr OpenProcess(uint access, bool inherit, int pid);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr handle, uint access, out IntPtr token);
  [DllImport("advapi32.dll", SetLastError=true)] static extern bool GetTokenInformation(IntPtr token, int cls, IntPtr buffer, int length, out int returned);
  [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr handle);
  public static string IntegrityRid(int pid) {
    IntPtr process = OpenProcess(0x1000, false, pid);
    if (process == IntPtr.Zero) return "UNAVAILABLE(" + Marshal.GetLastWin32Error() + ")";
    IntPtr token;
    if (!OpenProcessToken(process, 0x0008, out token)) { CloseHandle(process); return "UNAVAILABLE_TOKEN"; }
    int needed = 0;
    GetTokenInformation(token, 25, IntPtr.Zero, 0, out needed);
    if (needed <= 0) { CloseHandle(token); CloseHandle(process); return "UNAVAILABLE_SIZE"; }
    IntPtr buffer = Marshal.AllocHGlobal(needed);
    string result;
    if (!GetTokenInformation(token, 25, buffer, needed, out needed)) {
      result = "UNAVAILABLE_INFO";
    } else {
      IntPtr sid = Marshal.ReadIntPtr(buffer);
      int count = Marshal.ReadByte(sid, 1);
      if (count < 1) { result = "UNAVAILABLE_SID"; }
      else { result = "0x" + Marshal.ReadInt32((IntPtr)((long)sid + 8 + (count - 1) * 4)).ToString("X4"); }
    }
    Marshal.FreeHGlobal(buffer);
    CloseHandle(token);
    CloseHandle(process);
    return result;
  }
}
public static class LaneDWindow {
  [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left; public int Top; public int Right; public int Bottom; }
  [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr hwnd, ref RECT rect);
  [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr hwnd, IntPtr hdc, uint flags);
}
'@

function Get-IntegrityLabel([string]$rid) {
  switch ($rid) {
    '0x0000' { return 'Untrusted' }
    '0x1000' { return 'Low' }
    '0x2000' { return 'Medium' }
    '0x2100' { return 'MediumPlus' }
    '0x3000' { return 'High(elevated)' }
    '0x4000' { return 'System' }
    default { return "Unknown($rid)" }
  }
}

function Get-Nested($value, [string[]]$path) {
  $current = $value
  foreach ($name in $path) {
    if ($null -eq $current) { return $null }
    $property = $current.PSObject.Properties[$name]
    if ($null -eq $property) { return $null }
    $current = $property.Value
  }
  return $current
}

function Get-AgentEndpointFromClipboard {
  # Reads the app's own "Copy configuration" payload. The 64-hex bearer token is
  # returned for immediate use as an environment variable only; callers must never
  # print or persist it.
  $clip = $null
  for ($attempt = 0; $attempt -lt 6 -and -not $clip; $attempt++) {
    Start-Sleep -Milliseconds 400
    try { $clip = Get-Clipboard -Raw -ErrorAction Stop } catch { $clip = $null }
  }
  if (-not ($clip -and $clip -match 'TASK_MCP_PIPE')) {
    return [pscustomobject]@{ ok = $false; error = if ($clip) { 'Clipboard did not contain a Task MCP configuration payload.' } else { 'Clipboard was empty or unavailable.' }; pipe = $null; token = $null; tokenValid = $false; tokenLength = 0 }
  }
  $parsed = $null
  try { $parsed = $clip | ConvertFrom-Json } catch { return [pscustomobject]@{ ok = $false; error = 'Clipboard text was not valid JSON.'; pipe = $null; token = $null; tokenValid = $false; tokenLength = 0 } }
  $envBlock = $null
  foreach ($candidate in @(
    (Get-Nested $parsed @('mcp', 'task', 'environment')),
    (Get-Nested $parsed @('mcp', 'servers', 'task', 'environment')),
    (Get-Nested $parsed @('mcpServers', 'task', 'env')))) {
    if ($null -ne $candidate) { $envBlock = $candidate; break }
  }
  $pipeValue = if ($envBlock) { [string](Get-Nested $envBlock @('TASK_MCP_PIPE')) } else { '' }
  $tokenValue = if ($envBlock) { [string](Get-Nested $envBlock @('TASK_MCP_TOKEN')) } else { '' }
  if (-not ($pipeValue -and $tokenValue)) {
    return [pscustomobject]@{ ok = $false; error = 'Task MCP configuration payload lacked the pipe or token field.'; pipe = $null; token = $null; tokenValid = $false; tokenLength = 0 }
  }
  return [pscustomobject]@{ ok = $true; error = $null; pipe = $pipeValue; token = $tokenValue;
    tokenValid = ($tokenValue -match '^[0-9a-fA-F]{64}$'); tokenLength = $tokenValue.Length }
}

function Invoke-Bounded([string]$program, [string]$arguments, [int]$timeoutSeconds, [string]$label) {
  # Runs a child tool with a hard wall-clock ceiling. A UIA provider call against a
  # hung window can block indefinitely; that must cost one step, not the whole run.
  $stampId = [Guid]::NewGuid().ToString('N').Substring(0, 8)
  $outFile = Join-Path $env:TEMP "lane-d-child-$stampId.out"
  $errFile = Join-Path $env:TEMP "lane-d-child-$stampId.err"
  $child = Start-Process -FilePath $program -ArgumentList $arguments -PassThru -NoNewWindow `
    -RedirectStandardOutput $outFile -RedirectStandardError $errFile
  $finished = $child.WaitForExit($timeoutSeconds * 1000)
  if (-not $finished) { try { $child.Kill($true) } catch {} }
  $code = if ($finished) { $child.ExitCode } else { -999 }
  $stdout = ''
  $stderr = ''
  try { $stdout = [IO.File]::ReadAllText($outFile) } catch {}
  try { $stderr = [IO.File]::ReadAllText($errFile) } catch {}
  Remove-Item -LiteralPath $outFile, $errFile -ErrorAction SilentlyContinue
  return [pscustomobject]@{ label = $label; exitCode = $code; timedOut = (-not $finished); stdout = $stdout; stderr = $stderr }
}

function Get-WebviewArg([string]$commandLine, [string]$flag) {
  if (-not $commandLine) { return $null }
  $m = [regex]::Match($commandLine, [regex]::Escape($flag) + '=(?:"([^"]*)"|(\S+))')
  if (-not $m.Success) { return $null }
  if ($m.Groups[1].Success) { return $m.Groups[1].Value }
  return $m.Groups[2].Value
}

function Get-ProcessTree([int]$rootPid) {
  $all = @(Get-CimInstance Win32_Process -ErrorAction SilentlyContinue)
  $byParent = @{}
  foreach ($proc in $all) {
    $key = [int]$proc.ParentProcessId
    if (-not $byParent.ContainsKey($key)) { $byParent[$key] = New-Object 'System.Collections.Generic.List[object]' }
    $byParent[$key].Add($proc)
  }
  $result = New-Object 'System.Collections.Generic.List[object]'
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue([pscustomobject]@{ Pid = $rootPid; Depth = 0 })
  $seen = @{}
  while ($queue.Count -gt 0) {
    $item = $queue.Dequeue()
    if ($seen.ContainsKey($item.Pid)) { continue }
    $seen[$item.Pid] = $true
    $proc = $all | Where-Object { [int]$_.ProcessId -eq $item.Pid } | Select-Object -First 1
    if ($null -eq $proc) { continue }
    $cmd = [string]$proc.CommandLine
    $result.Add([pscustomobject][ordered]@{
      pid             = [int]$proc.ProcessId
      parentPid       = [int]$proc.ParentProcessId
      depth           = [int]$item.Depth
      image           = [string]$proc.Name
      createdUtc      = if ($proc.CreationDate) { ([DateTime]$proc.CreationDate).ToUniversalTime().ToString('o') } else { $null }
      executablePath  = [string]$proc.ExecutablePath
      webviewExeName  = Get-WebviewArg $cmd '--webview-exe-name'
      userDataDir     = Get-WebviewArg $cmd '--user-data-dir'
      utilitySubType  = Get-WebviewArg $cmd '--utility-sub-type'
      commandLine     = $cmd
    })
    if ($byParent.ContainsKey($item.Pid)) {
      foreach ($child in $byParent[$item.Pid]) {
        $queue.Enqueue([pscustomobject]@{ Pid = [int]$child.ProcessId; Depth = $item.Depth + 1 })
      }
    }
  }
  return $result
}

function Get-OsSnapshot {
  # Independent, out-of-process measurement of the same quantities the app shows.
  # If Task's numbers are fabricated they will not track these.
  $total = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -ErrorAction SilentlyContinue
  Start-Sleep -Milliseconds 600
  $total2 = Get-CimInstance Win32_PerfFormattedData_PerfOS_Processor -Filter "Name='_Total'" -ErrorAction SilentlyContinue
  $os = Get-CimInstance Win32_OperatingSystem -ErrorAction SilentlyContinue
  return [pscustomobject][ordered]@{
    atUtc        = [DateTime]::UtcNow.ToString('o')
    processCount = @(Get-Process -ErrorAction SilentlyContinue).Count
    cpuPercent   = if ($total2) { [double]$total2.PercentProcessorTime } elseif ($total) { [double]$total.PercentProcessorTime } else { $null }
    freeMemoryKb = if ($os) { [double]$os.FreePhysicalMemory } else { $null }
    totalMemoryKb = if ($os) { [double]$os.TotalVisibleMemorySize } else { $null }
  }
}

function Save-WindowPng([IntPtr]$hwnd, [string]$path) {
  if ($hwnd -eq [IntPtr]::Zero) { return [pscustomobject]@{ ok = $false; error = 'no hwnd' } }
  try {
    Add-Type -AssemblyName System.Drawing
    $rect = New-Object LaneDWindow+RECT
    if (-not [LaneDWindow]::GetWindowRect($hwnd, [ref]$rect)) { return [pscustomobject]@{ ok = $false; error = 'GetWindowRect failed' } }
    $width = $rect.Right - $rect.Left
    $height = $rect.Bottom - $rect.Top
    if ($width -lt 100 -or $height -lt 100) {
      return [pscustomobject][ordered]@{ ok = $false; path = $null; width = $width; height = $height;
        error = "degenerate window rect ${width}x${height}; not accepted as visual evidence" }
    }
    $bitmap = New-Object System.Drawing.Bitmap($width, $height)
    $graphics = [System.Drawing.Graphics]::FromImage($bitmap)
    $hdc = $graphics.GetHdc()
    $ok = [LaneDWindow]::PrintWindow($hwnd, $hdc, 2)
    $graphics.ReleaseHdc($hdc)
    $graphics.Dispose()
    $bitmap.Save($path, [System.Drawing.Imaging.ImageFormat]::Png)
    $nonBlack = 0
    $sampled = 0
    for ($y = 0; $y -lt $height; $y += 12) {
      for ($x = 0; $x -lt $width; $x += 12) {
        $sampled++
        $pixel = $bitmap.GetPixel($x, $y)
        if ($pixel.R -ne 0 -or $pixel.G -ne 0 -or $pixel.B -ne 0) { $nonBlack++ }
      }
    }
    $bitmap.Dispose()
    return [pscustomobject][ordered]@{ ok = [bool]$ok; path = $path; width = $width; height = $height;
      sampledPixels = $sampled; nonBlackPixels = $nonBlack;
      nonBlackRatio = if ($sampled) { [math]::Round($nonBlack / $sampled, 4) } else { 0 }; error = $null }
  } catch {
    return [pscustomobject]@{ ok = $false; path = $path; error = $_.Exception.Message }
  }
}

function Get-Heartbeat([Diagnostics.Process]$proc) {
  $entry = [ordered]@{ at = [DateTime]::UtcNow.ToString('o'); elapsedMs = $null; alive = $false; responding = $null;
    privateMiB = $null; workingSetMiB = $null; threads = $null; handles = $null }
  $entry.elapsedMs = [math]::Round(((Get-Date).ToUniversalTime() - $script:launchedUtc).TotalMilliseconds, 0)
  try { $proc.Refresh() } catch {}
  if (-not $proc.HasExited) {
    $entry.alive = $true
    $entry.responding = $proc.Responding
    $entry.privateMiB = [math]::Round($proc.PrivateMemorySize64 / 1MB, 2)
    $entry.workingSetMiB = [math]::Round($proc.WorkingSet64 / 1MB, 2)
    $entry.threads = $proc.Threads.Count
    $entry.handles = $proc.HandleCount
  }
  return [pscustomobject]$entry
}

# ---------------------------------------------------------------- self test ---
if ($SelfTest) {
  # Exercises every interop path that does not require Task, against explorer.exe:
  # C# token/rect/PrintWindow bindings, process-tree BFS, CIM perf counters, digest
  # plumbing. Writes one throwaway PNG under %TEMP% and no repository state.
  $probe = Get-Process -Name explorer -ErrorAction Stop | Select-Object -First 1
  $probeTree = @(Get-ProcessTree $probe.Id)
  $pngPath = Join-Path $env:TEMP 'lane-d-selftest-window.png'
  $pngResult = Save-WindowPng ([IntPtr]$probe.MainWindowHandle) $pngPath
  $report = [pscustomobject][ordered]@{
    kind              = 'lane-d-harness-selftest'
    atUtc             = [DateTime]::UtcNow.ToString('o')
    subject           = 'explorer.exe (not task.exe)'
    subjectPid        = $probe.Id
    subjectIntegrity  = Get-IntegrityLabel ([LaneDToken]::IntegrityRid($probe.Id))
    selfIntegrity     = Get-IntegrityLabel ([LaneDToken]::IntegrityRid($PID))
    treeCount         = $probeTree.Count
    treeImages        = @($probeTree | Select-Object -ExpandProperty image -Unique)
    treeHasHwndOwner  = ($probeTree.Count -gt 0)
    osSnapshot        = (Get-OsSnapshot)
    png               = $pngResult
  }
  $report | ConvertTo-Json -Depth 8
  exit 0
}

# ---------------------------------------------------------------- preflight ---
$uacKey = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System'
$uacProps = Get-ItemProperty -LiteralPath $uacKey -ErrorAction SilentlyContinue
$uacState = [ordered]@{
  EnableLUA                  = if ($uacProps) { [int]$uacProps.EnableLUA } else { $null }
  ConsentPromptBehaviorAdmin = if ($uacProps) { [int]$uacProps.ConsentPromptBehaviorAdmin } else { $null }
  PromptOnSecureDesktop      = if ($uacProps) { [int]$uacProps.PromptOnSecureDesktop } else { $null }
  FilterAdministratorToken   = if ($uacProps) { [int]$uacProps.FilterAdministratorToken } else { $null }
}
$explorerProcess = Get-Process -Name explorer -ErrorAction SilentlyContinue | Select-Object -First 1
$explorerIntegrityLabel = if ($explorerProcess) { Get-IntegrityLabel ([LaneDToken]::IntegrityRid($explorerProcess.Id)) } else { 'no-explorer' }
$stamp = [DateTime]::UtcNow.ToString('yyyyMMddTHHmmssZ')
if (-not (Test-Path -LiteralPath $ExePath)) { throw "Executable not found: $ExePath" }
$exeItem = Get-Item -LiteralPath $ExePath
$version = [Diagnostics.FileVersionInfo]::GetVersionInfo($ExePath)
$preflight = [ordered]@{
  capturedAt        = [DateTime]::UtcNow.ToString('o')
  exePath           = $exeItem.FullName
  exeSha256         = Get-Sha256 $exeItem.FullName
  exeBytes          = $exeItem.Length
  exeLastWriteUtc   = $exeItem.LastWriteTimeUtc.ToString('o')
  productName       = $version.ProductName
  fileVersion       = $version.FileVersion
  productVersion    = $version.ProductVersion
  harnessPid        = $PID
  harnessIntegrity  = Get-IntegrityLabel ([LaneDToken]::IntegrityRid($PID))
  explorerIntegrityLabel = $explorerIntegrityLabel
  uac               = $uacState
  otherTaskInstances = @(Get-Process -Name task -ErrorAction SilentlyContinue | Select-Object Id, StartTime, Path)
  profilePath       = $ProfilePath
  isolatedAppData   = $IsolatedAppDataPath
  isolatedAppDataExistedBefore = (Test-Path -LiteralPath $IsolatedAppDataPath)
  isolatedAppDataFilesBefore = if (Test-Path -LiteralPath $IsolatedAppDataPath) { @(Get-ChildItem -LiteralPath $IsolatedAppDataPath -Recurse -File -Force -ErrorAction SilentlyContinue).Count } else { 0 }
}
if ($preflight.otherTaskInstances.Count -gt 0) { throw 'Another task.exe is already running; refusing to start an ambiguous session.' }

$beforeDigest = & pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $scriptRoot 'lane-d-profile-digest.ps1') `
  -Path $ProfilePath -Label 'real-user-profile-before' `
  -OutputPath (Join-Path $OutDir "$Tag-profile-before.json") `
  -ManifestPath (Join-Path $OutDir "$Tag-profile-before.manifest.txt") | ConvertFrom-Json
$preflight.profileBefore = $beforeDigest.treeSha256
$preflight.profileBeforeFiles = $beforeDigest.fileCount
$preflight.profileBeforeBytes = $beforeDigest.totalBytes
$preflight.profileBeforeUnreadable = $beforeDigest.unreadableCount
Write-Json $preflight "$Tag-preflight.json" | Out-Null

# ------------------------------------------------------------- isolated dirs ---
$tempRoot = Join-Path $env:TEMP ("openfork\task-rc-lane-d\{0}" -f $stamp)
$webviewDir = Join-Path $tempRoot 'webview2'
if (Test-Path -LiteralPath $tempRoot) { throw "Temp root already exists: $tempRoot" }
[void][IO.Directory]::CreateDirectory($webviewDir)

# ------------------------------------------------------------------- launch ---
$psi = New-Object Diagnostics.ProcessStartInfo
$psi.FileName = $exeItem.FullName
$psi.WorkingDirectory = $exeItem.DirectoryName
$psi.UseShellExecute = $false
$psi.RedirectStandardOutput = $true
$psi.RedirectStandardError = $true
$psi.CreateNoWindow = $false
$psi.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] = $webviewDir
$script:launchedUtc = [DateTime]::UtcNow
$proc = [Diagnostics.Process]::new()
$proc.StartInfo = $psi
if (-not $proc.Start()) { throw 'Process.Start returned false.' }
# Read both pipes concurrently through Tasks. Do NOT attach DataReceived scriptblock
# handlers: they run on a thread-pool thread with no Runspace and kill the whole
# harness with PSInvalidOperationException mid-run.
$script:stdoutTask = $proc.StandardOutput.ReadToEndAsync()
$script:stderrTask = $proc.StandardError.ReadToEndAsync()
$appPid = $proc.Id
$launchedUtc = $proc.StartTime.ToUniversalTime()
$script:launchedUtc = $launchedUtc
$createdFiletime = $launchedUtc.ToFileTimeUtc().ToString([Globalization.CultureInfo]::InvariantCulture)

$launch = [ordered]@{
  launchedAtUtc     = $launchedUtc.ToString('o')
  pid               = $appPid
  createdFiletime   = $createdFiletime
  integrityRid      = [LaneDToken]::IntegrityRid($appPid)
  session           = $proc.SessionId
  webviewDataDir    = $webviewDir
  envOverride       = @{ WEBVIEW2_USER_DATA_FOLDER = $webviewDir }
  elevationRequested = $false
}
$launch.integrityLabel = Get-IntegrityLabel $launch.integrityRid
$launch.isElevated = ($launch.integrityRid -in @('0x3000', '0x4000'))
$launch.elevationRequested = $false
$launch.elevationMechanism = 'Process.Start with UseShellExecute=false: inherited interactive-session token, no runas verb, no ShellExecute elevate verb, no consent prompt'
$launch.sameIntegrityAsExplorer = ($launch.integrityLabel -eq $explorerIntegrityLabel)
$launch.integrityContext = if ($uacState.EnableLUA -eq 0) {
  "UAC is disabled on this host (EnableLUA=0): every interactive process for this administrator account runs at High integrity, so no Medium-integrity token exists to inherit. The High integrity here is inherited from the already-High desktop session (explorer.exe=$explorerIntegrityLabel), not produced by this lane's launch mechanism."
} elseif ($launch.integrityRid -eq '0x3000') {
  'UAC is enabled but the launching shell is already elevated; the child inherits that elevated token.'
} else { 'Launched with a non-elevated token.' }

# window acquisition
$windowWatch = [Diagnostics.Stopwatch]::StartNew()
$hwnd = [IntPtr]::Zero
while ($windowWatch.Elapsed.TotalSeconds -lt 45) {
  try { $proc.Refresh() } catch { break }
  if ($proc.HasExited) { break }
  $hwnd = $proc.MainWindowHandle
  if ($hwnd -ne [IntPtr]::Zero) { break }
  Start-Sleep -Milliseconds 250
}
$launch.windowAcquiredMs = [math]::Round($windowWatch.Elapsed.TotalMilliseconds, 0)
$launch.hwnd = [long]$hwnd
$launch.windowTitle = [string]$proc.MainWindowTitle
$launch.exitedBeforeWindow = $proc.HasExited

$heartbeats = New-Object 'System.Collections.Generic.List[object]'
$heartbeats.Add((Get-Heartbeat $proc))
$uia = [ordered]@{}
$treeAtLaunch = @()
$treeMidRun = @()
$ipc = $null
$script:defectProbe = $null
$script:forcedKillUsed = $null
$script:survivorsAfterTeardown = @()
$osSamples = New-Object 'System.Collections.Generic.List[object]'
$agentAccess = [ordered]@{ attempted = $false; enabled = $false; error = $null; clipboardTokenAccepted = $false; pipeName = $null }
$stderrText = ''
$stdoutText = ''

try {
  if ($launch.exitedBeforeWindow) { throw "Task exited before creating a window (exit code $($proc.ExitCode))." }
  if ($hwnd -eq [IntPtr]::Zero) { throw 'Task never exposed a top-level window within 45 s.' }

  $treeAtLaunch = @(Get-ProcessTree $appPid)
  # Isolation must be proven, not assumed. If any launched WebView2 child is
  # pointed at the REAL user profile, stop immediately instead of continuing to
  # measure a contaminated run.
  $realProfileRoot = [IO.Path]::GetFullPath((Join-Path $ProfilePath 'EBWebView'))
  $contaminated = @($treeAtLaunch | Where-Object {
    $_.userDataDir -and ([IO.Path]::GetFullPath($_.userDataDir) -ieq $realProfileRoot -or
      [IO.Path]::GetFullPath($_.userDataDir).StartsWith($realProfileRoot, [StringComparison]::OrdinalIgnoreCase))
  })
  if ($contaminated.Count -gt 0) {
    throw "ISOLATION FAILURE: a launched WebView2 child uses the real user profile: $($contaminated[0].userDataDir)"
  }
  Start-Sleep -Seconds 2

  $uiaSampler = Join-Path $scriptRoot 'lane-d-uia-sample.ps1'

  # 1. Existing project UIA acceptance harness (read-only): control-view reachability.
  $harnessOut = Join-Path $OutDir "$Tag-uia-harness.json"
  $r1 = Invoke-Bounded 'pwsh' ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TaskPid {1} -OutputPath "{2}" -ReadinessSeconds 10' -f (Join-Path $scriptRoot 'ui-native-webview2.ps1'), $appPid, $harnessOut) 120 'uia-harness'
  $uia.harnessExitCode = $r1.exitCode
  $uia.harnessTimedOut = $r1.timedOut
  $uia.harness = if (Test-Path -LiteralPath $harnessOut) { Get-Content -LiteralPath $harnessOut -Raw | ConvertFrom-Json } else { $null }
  $heartbeats.Add((Get-Heartbeat $proc))

  # 2. Sample A: Processes workspace, rendered text with geometry.
  $uiaFileA = Join-Path $OutDir "$Tag-uia-t0.json"
  $r2 = Invoke-Bounded 'pwsh' ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TaskPid {1} -Label processes-t0 -OutputPath "{2}"' -f $uiaSampler, $appPid, $uiaFileA) 120 'uia-t0'
  $uia.t0ExitCode = $r2.exitCode
  $uia.t0TimedOut = $r2.timedOut
  $uia.t0 = if (Test-Path -LiteralPath $uiaFileA) { Get-Content -LiteralPath $uiaFileA -Raw | ConvertFrom-Json } else { $null }
  $osSamples.Add((Get-OsSnapshot))
  $uia.screenshot0 = Save-WindowPng ([IntPtr]$hwnd) (Join-Path $OutDir "$Tag-window-t0.png")
  $heartbeats.Add((Get-Heartbeat $proc))
  Start-Sleep -Seconds 3

  # 3. Performance workspace sample (live system CPU/memory values via IPC).
  $uiaFilePerf = Join-Path $OutDir "$Tag-uia-performance.json"
  $r3 = Invoke-Bounded 'pwsh' ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TaskPid {1} -Label performance -OutputPath "{2}" -InvokeSequence Performance -InvokeDelayMs 1200' -f $uiaSampler, $appPid, $uiaFilePerf) 120 'uia-performance'
  $uia.performanceExitCode = $r3.exitCode
  $uia.performanceTimedOut = $r3.timedOut
  $uia.performance = if (Test-Path -LiteralPath $uiaFilePerf) { Get-Content -LiteralPath $uiaFilePerf -Raw | ConvertFrom-Json } else { $null }
  $heartbeats.Add((Get-Heartbeat $proc))

  # 4. Enable the app's own agent bridge through its own UI, then harvest the
  #    session credential from the app's own "Copy configuration" clipboard payload.
  if (-not $SkipAgentAccess) {
    if ($SettleBeforeAgentSeconds -gt 0) {
      # Deliberate settle: proves the survival floor BEFORE the toggle, so a toggle
      # failure cannot be confused with a failure to stay alive.
      $settleWatch = [Diagnostics.Stopwatch]::StartNew()
      while (-not $proc.HasExited -and $settleWatch.Elapsed.TotalSeconds -lt $SettleBeforeAgentSeconds) {
        Start-Sleep -Seconds 5
        $heartbeats.Add((Get-Heartbeat $proc))
      }
      if ($proc.HasExited) { throw "Task exited while settling before the agent-access toggle (exit code $($proc.ExitCode))." }
    }
    $agentAccess.attempted = $true
    $uiaFileSettings = Join-Path $OutDir "$Tag-uia-agent-enable.json"
    $r4 = Invoke-Bounded 'pwsh' ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TaskPid {1} -Label agent-enable -OutputPath "{2}" -InvokeSequence "{3}" -InvokeDelayMs 1100' -f $uiaSampler, $appPid, $uiaFileSettings, 'Settings|Integrations|Allow local MCP agents to connect|Copy configuration') 150 'uia-agent-enable'
    $uia.agentEnableExitCode = $r4.exitCode
    $uia.agentEnableTimedOut = $r4.timedOut
    $uia.agentEnable = if (Test-Path -LiteralPath $uiaFileSettings) { Get-Content -LiteralPath $uiaFileSettings -Raw | ConvertFrom-Json } else { $null }
    $agentAccess.stepError = Get-Nested $uia.agentEnable @('error')
    $endpoint = Get-AgentEndpointFromClipboard
    if (-not $endpoint.ok) {
      # One bounded retry: the session-credential block only renders after the
      # switch's async invoke returns, so a single slow state update is expected
      # on a cold instance. Re-invoking "Copy configuration" is the whole retry.
      $agentAccess.copyRetry = $true
      $uiaFileRetry = Join-Path $OutDir "$Tag-uia-agent-copy.json"
      $r5 = Invoke-Bounded 'pwsh' ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TaskPid {1} -Label agent-copy -OutputPath "{2}" -InvokeSequence "Copy configuration" -InvokeDelayMs 1200' -f $uiaSampler, $appPid, $uiaFileRetry) 120 'uia-agent-copy'
      $uia.agentCopyExitCode = $r5.exitCode
      $uia.agentCopyTimedOut = $r5.timedOut
      $uia.agentCopy = if (Test-Path -LiteralPath $uiaFileRetry) { Get-Content -LiteralPath $uiaFileRetry -Raw | ConvertFrom-Json } else { $null }
      $endpoint = Get-AgentEndpointFromClipboard
    }
    if ($endpoint.ok) {
      $agentAccess.enabled = $true
      $agentAccess.pipeName = $endpoint.pipe
      $agentAccess.clipboardTokenAccepted = $endpoint.tokenValid
      $agentAccess.tokenLength = $endpoint.tokenLength
      $agentAccess.tokenValue = '<redacted: read from app clipboard, used as env only, never persisted>'
      $script:mcpEndpoint = [pscustomobject]@{ TASK_MCP_PIPE = $endpoint.pipe; TASK_MCP_TOKEN = $endpoint.token }
    } else {
      $agentAccess.error = $endpoint.error
    }
    $heartbeats.Add((Get-Heartbeat $proc))
  }

  # 5. Live authenticated IPC sampling over Task's named pipe (two samples).
  if ($agentAccess.enabled) {
    $mcpPath = if ($McpExe) { $McpExe } else { Join-Path $repoRoot 'src-tauri\binaries\task-mcp-x86_64-pc-windows-msvc.exe' }
    if (-not (Test-Path -LiteralPath $mcpPath)) { $mcpPath = Join-Path $repoRoot 'agent-mcp\target\debug\task-mcp.exe' }
    $ipcFile = Join-Path $OutDir "$Tag-ipc-samples.json"
    $ipcExit = $null
    $ipcStdout = ''
    $ipcStderr = ''
    $savedPipe = $env:TASK_MCP_PIPE
    $savedToken = $env:TASK_MCP_TOKEN
    $savedExe = $env:TASK_MCP_EXE
    $env:TASK_MCP_PIPE = [string]$script:mcpEndpoint.TASK_MCP_PIPE
    $env:TASK_MCP_TOKEN = [string]$script:mcpEndpoint.TASK_MCP_TOKEN
    $env:TASK_MCP_EXE = $mcpPath
    $env:LANE_D_GAP_MS = [string]($IpcGapSeconds * 1000)
    try {
      $r6 = Invoke-Bounded 'node' ('"{0}" "{1}"' -f (Join-Path $scriptRoot 'lane-d-mcp-sample.mjs'), $ipcFile) 180 'ipc-samples'
      $ipcExit = $r6.exitCode
      $ipcStdout = $r6.stdout
      $ipcStderr = $r6.stderr
    } finally {
      $env:TASK_MCP_PIPE = $savedPipe
      $env:TASK_MCP_TOKEN = $savedToken
      $env:TASK_MCP_EXE = $savedExe
      Remove-Item Env:LANE_D_GAP_MS -ErrorAction SilentlyContinue
    }
    $ipc = [ordered]@{
      exitCode = $ipcExit
      sidecarPath = $mcpPath
      sidecarSha256 = Get-Sha256 $mcpPath
      samplerStdout = $ipcStdout
      samplerStderr = $ipcStderr
      report = if (Test-Path -LiteralPath $ipcFile) { Get-Content -LiteralPath $ipcFile -Raw | ConvertFrom-Json } else { $null }
    }
    $heartbeats.Add((Get-Heartbeat $proc))
  }

  # 6. Sample B: back on Processes, rendered text with geometry, to compare live values.
  $uiaFileB = Join-Path $OutDir "$Tag-uia-t1.json"
  $r7 = Invoke-Bounded 'pwsh' ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TaskPid {1} -Label processes-t1 -OutputPath "{2}" -InvokeSequence Processes -InvokeDelayMs 1200' -f $uiaSampler, $appPid, $uiaFileB) 120 'uia-t1'
  $uia.t1ExitCode = $r7.exitCode
  $uia.t1TimedOut = $r7.timedOut
  $uia.t1 = if (Test-Path -LiteralPath $uiaFileB) { Get-Content -LiteralPath $uiaFileB -Raw | ConvertFrom-Json } else { $null }
  $osSamples.Add((Get-OsSnapshot))
  $uia.screenshot1 = Save-WindowPng ([IntPtr]$hwnd) (Join-Path $OutDir "$Tag-window-t1.png")

  # 6b. Renderer-console capture inside the native run (harness-only).
  # The host streams are already drained in teardown; persist both to a run
  # artifact so the focus window's renderer lines (`task-agent-navigate`
  # receipt, `agent_ack_focus` rejection warnings) are observable without
  # touching product source. Writes the file even when both streams are empty,
  # so a MISSING file can never again be misread as a result: empty file =
  # the WebView2 host process emitted zero console bytes during the run.
  $consoleCaptureFile = Join-Path $OutDir "$Tag-host-console.log"

  $diffPrefix = Join-Path $OutDir "$Tag-uia-diff"
  & node (Join-Path $scriptRoot 'lane-d-uia-diff.mjs') $uiaFileA $uiaFileB $diffPrefix | Out-Null
  $uia.diffExitCode = $LASTEXITCODE
  if (Test-Path -LiteralPath "$diffPrefix.json") {
    $diff = Get-Content -LiteralPath "$diffPrefix.json" -Raw | ConvertFrom-Json
    $uia.diffSummary = [ordered]@{
      pairedNumericRows = $diff.pairedNumericRows
      changedNumericRows = $diff.changedNumericRows
      textNodesA = $diff.sampleA.textNodes
      textNodesB = $diff.sampleB.textNodes
      rowsA = $diff.sampleA.rows
      rowsB = $diff.sampleB.rows
      changedRows = $diff.changedRows
    }
  } else {
    $uia.diffSummary = $null
  }

  # 7. Hold to the required floor, heartbeating, and confirm it stays alive.
  while (-not $proc.HasExited -and ((Get-Date).ToUniversalTime() - $launchedUtc).TotalSeconds -lt $HoldSeconds) {
    Start-Sleep -Seconds 5
    $heartbeats.Add((Get-Heartbeat $proc))
  }
  $treeMidRun = @(Get-ProcessTree $appPid)

  # 7b. Defect probe (opt-in, after the survival floor is already proven): toggle the
  #     app's own agent bridge through its own UI and record what happens next.
  if ($DefectProbeToggle) {
    $probe = [ordered]@{ attempted = $true; invoked = @(); samplerError = $null;
      aliveBeforeToggle = (-not $proc.HasExited); aliveAfterToggle = $null;
      diedWithinSeconds = $null; exitCode = $null; stderrAfter = $null; crashObservedAt = $null }
    $probe.aliveBeforeToggle = -not $proc.HasExited
    $probeFile = Join-Path $OutDir "$Tag-uia-defect-probe.json"
    $probeStart = [DateTime]::UtcNow
    $r8 = Invoke-Bounded 'pwsh' ('-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "{0}" -TaskPid {1} -Label agent-enable-probe -OutputPath "{2}" -InvokeSequence "Settings|Integrations|Allow local MCP agents to connect" -InvokeDelayMs 1200' -f $uiaSampler, $appPid, $probeFile) 150 'uia-defect-probe'
    $probe.exitCodeFromSampler = $r8.exitCode
    $probe.samplerTimedOut = $r8.timedOut
    if (Test-Path -LiteralPath $probeFile) {
      $probeReport = Get-Content -LiteralPath $probeFile -Raw | ConvertFrom-Json
      $probe.invoked = @($probeReport.invoked)
      $probe.samplerError = $probeReport.error
    }
    $deathWatch = [Diagnostics.Stopwatch]::StartNew()
    while (-not $proc.HasExited -and $deathWatch.Elapsed.TotalSeconds -lt 20) { Start-Sleep -Milliseconds 250 }
    $probe.aliveAfterToggle = -not $proc.HasExited
    $probe.diedWithinSeconds = if ($proc.HasExited) { [math]::Round($deathWatch.Elapsed.TotalSeconds, 2) } else { $null }
    $probe.crashObservedAt = [DateTime]::UtcNow.ToString('o')
    $probe.probeStartedAt = $probeStart.ToString('o')
    if ($proc.HasExited) {
      $probe.exitCode = $proc.ExitCode
      try { $probe.stderrAfter = $script:stderrTask.GetAwaiter().GetResult() } catch {}
    }
    $script:defectProbe = [pscustomobject]$probe
    $heartbeats.Add((Get-Heartbeat $proc))
  }
} catch {
  $script:runError = $_.Exception.Message
} finally {
  $script:alreadyExitedBeforeClose = $proc.HasExited
  # Teardown must ALWAYS terminate the subject. A leaked instance holds an image
  # lock on task.exe and blocks the next link step of any rebuild.
  if (-not $proc.HasExited -and $hwnd -ne [IntPtr]::Zero) {
    [void]$proc.CloseMainWindow()
  }
  $exitWatch = [Diagnostics.Stopwatch]::StartNew()
  while (-not $proc.HasExited -and $exitWatch.Elapsed.TotalSeconds -lt 12) { Start-Sleep -Milliseconds 250 }
  $script:exitedOnClose = $proc.HasExited
  if (-not $proc.HasExited) {
    & taskkill.exe /PID $appPid /F /T 2>$null | Out-Null
    $exitWatch.Restart()
    while (-not $proc.HasExited -and $exitWatch.Elapsed.TotalSeconds -lt 10) { Start-Sleep -Milliseconds 250 }
  }
  $script:forcedKillUsed = (-not $script:exitedOnClose)
  $script:exitCode = if ($proc.HasExited) { try { $proc.ExitCode } catch { $null } } else { $null }
  try { $proc.WaitForExit(5000) | Out-Null } catch {}
  # Bounded stream drain: never block forever waiting on a still-live subject.
  $stdoutText = if ($script:stdoutTask.Wait(5000)) { try { $script:stdoutTask.GetAwaiter().GetResult() } catch { '' } } else { '<truncated: stdout stream did not complete within 5 s>' }
  $stderrText = if ($script:stderrTask.Wait(5000)) { try { $script:stderrTask.GetAwaiter().GetResult() } catch { '' } } else { '<truncated: stderr stream did not complete within 5 s>' }
  $stdioLines = @()
  $stdioLines += '--- task.exe stdout ---'
  $stdioLines += if ($stdoutText) { $stdoutText } else { '<empty: 0 bytes>' }
  $stdioLines += '--- task.exe stderr ---'
  $stdioLines += if ($stderrText) { $stderrText } else { '<empty: 0 bytes>' }
  try { [IO.File]::WriteAllLines($consoleCaptureFile, $stdioLines, [Text.UTF8Encoding]::new($false)) } catch { }
  $heartbeats.Add((Get-Heartbeat $proc))
  if (-not $proc.HasExited) { try { $proc.Kill($true) } catch { try { $proc.Kill() } catch {} } }
  # Hard assertion: no task.exe may survive this harness, whatever happened above.
  $leakWatch = [Diagnostics.Stopwatch]::StartNew()
  while (@(Get-Process -Name task -ErrorAction SilentlyContinue).Count -gt 0 -and $leakWatch.Elapsed.TotalSeconds -lt 12) {
    foreach ($survivor in @(Get-Process -Name task -ErrorAction SilentlyContinue)) {
      & taskkill.exe /PID $survivor.Id /F /T 2>$null | Out-Null
    }
    Start-Sleep -Milliseconds 500
  }
  $script:survivorsAfterTeardown = @(Get-Process -Name task -ErrorAction SilentlyContinue | Select-Object Id, StartTime, Path)
}

Start-Sleep -Seconds 3
$orphans = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue |
  Where-Object { $_.CommandLine -and $_.CommandLine.Contains($webviewDir) } |
  Select-Object ProcessId, ParentProcessId, @{n = 'userDataDir'; e = { Get-WebviewArg ([string]$_.CommandLine) '--user-data-dir' } }, @{n = 'webviewExeName'; e = { Get-WebviewArg ([string]$_.CommandLine) '--webview-exe-name' } })
$survivingTask = @(Get-Process -Name task -ErrorAction SilentlyContinue | Select-Object Id, StartTime, Path)
$allTaskWebview = @(Get-CimInstance Win32_Process -Filter "Name='msedgewebview2.exe'" -ErrorAction SilentlyContinue |
  Where-Object { (Get-WebviewArg ([string]$_.CommandLine) '--webview-exe-name') -eq 'task.exe' } |
  Select-Object ProcessId, ParentProcessId, @{n = 'userDataDir'; e = { Get-WebviewArg ([string]$_.CommandLine) '--user-data-dir' } })

$afterDigest = & pwsh -NoProfile -NonInteractive -ExecutionPolicy Bypass -File (Join-Path $scriptRoot 'lane-d-profile-digest.ps1') `
  -Path $ProfilePath -Label 'real-user-profile-after' `
  -OutputPath (Join-Path $OutDir "$Tag-profile-after.json") `
  -ManifestPath (Join-Path $OutDir "$Tag-profile-after.manifest.txt") | ConvertFrom-Json

$eventSince = $launchedUtc.AddMinutes(-1)
$crashEvents = @(Get-WinEvent -FilterHashtable @{ LogName = 'Application'; StartTime = $eventSince } -ErrorAction SilentlyContinue |
  Where-Object { $_.ProviderName -match 'Application Error|Windows Error Reporting|Application Hang' -and $_.Message -match 'task\.exe|msedgewebview2' } |
  Select-Object -First 10 @{n = 'timeUtc'; e = { $_.TimeCreated.ToUniversalTime().ToString('o') } }, ProviderName, Id, @{n = 'message'; e = { $_.Message.Substring(0, [Math]::Min(600, $_.Message.Length)) } })

$isolatedAfter = @(Get-ChildItem -LiteralPath $IsolatedAppDataPath -Recurse -File -Force -ErrorAction SilentlyContinue)
$webviewProfileAfter = @(Get-ChildItem -LiteralPath $webviewDir -Recurse -File -Force -ErrorAction SilentlyContinue)

$summary = [ordered]@{
  kind           = 'lane-d-native-runtime'
  tag            = $Tag
  observedAt     = [DateTime]::UtcNow.ToString('o')
  preflight      = $preflight
  launch         = $launch
  approval       = [ordered]@{ elevationRequested = $false; installerRun = $false; registryWrites = $false; ifeoChanges = $false; taskmgrChanges = $false; integrityInheritedFromInteractiveSession = $true }
  processTreeAtLaunch = $treeAtLaunch
  processTreeMidRun   = $treeMidRun
  isolation     = [ordered]@{
    requestedWebviewDataDir = $webviewDir
    childUserDataDirs       = @(@($treeAtLaunch) + @($treeMidRun) | Where-Object { $_.userDataDir } | Select-Object -ExpandProperty userDataDir -Unique)
    childWebviewExeNames    = @(@($treeAtLaunch) + @($treeMidRun) | Where-Object { $_.webviewExeName } | Select-Object -ExpandProperty webviewExeName -Unique)
    realProfileWebviewDir   = (Join-Path $ProfilePath 'EBWebView')
    requestedDirUsedByChildren = (@(@($treeAtLaunch) + @($treeMidRun) | Where-Object { $_.userDataDir -and ([IO.Path]::GetFullPath($_.userDataDir) -like ([IO.Path]::GetFullPath($webviewDir) + '*')) }).Count -gt 0)
    isolatedProfileFileCountAfter = $webviewProfileAfter.Count
    isolatedProfileBytesAfter     = ($webviewProfileAfter | Measure-Object Length -Sum).Sum
    isolatedAppDataPath = $IsolatedAppDataPath
    isolatedAppDataFileCountAfter = $isolatedAfter.Count
    isolatedAppDataBytesAfter = ($isolatedAfter | Measure-Object Length -Sum).Sum
  }
  uia            = $uia
  osSamples      = $osSamples
  agentAccess    = $agentAccess
  ipc            = $ipc
  heartbeats     = $heartbeats
  liveness       = [ordered]@{
    targetHoldSeconds = $HoldSeconds
    observedSeconds   = [math]::Round(((Get-Date).ToUniversalTime() - $launchedUtc).TotalSeconds, 1)
    sampleCount       = $heartbeats.Count
    aliveAtEnd        = [bool]$heartbeats[$heartbeats.Count - 1].alive
    respondingSamples = @($heartbeats | Where-Object { $_.responding -eq $true }).Count
  }
  shutdown       = [ordered]@{
    alreadyExitedBeforeCloseRequest = $script:alreadyExitedBeforeClose
    closeMainWindowRequested        = (-not $script:alreadyExitedBeforeClose)
    exited                          = $proc.HasExited
    exitCode                        = $script:exitCode
    exitCodeHex                     = if ($null -ne $script:exitCode) { '0x{0:X8}' -f ([uint32]([int64]$script:exitCode -band 0xFFFFFFFFL)) } else { $null }
    crashLike                       = ($null -ne $script:exitCode -and ([int64]$script:exitCode -lt 0 -or [int64]$script:exitCode -gt 128))
    forcedTerminationUsed           = $script:forcedKillUsed
    survivorsAfterTeardown          = $script:survivorsAfterTeardown
    noLeakedTaskProcess             = ($script:survivorsAfterTeardown.Count -eq 0)
  }
  defectProbe    = $script:defectProbe
  orphans        = [ordered]@{
    webviewWithOurProfileDir = $orphans
    anyTaskWebviewRemaining  = $allTaskWebview
    survivingTaskProcesses   = $survivingTask
  }
  realProfile    = [ordered]@{
    path            = $ProfilePath
    sha256Before    = $beforeDigest.treeSha256
    sha256After     = $afterDigest.treeSha256
    filesBefore     = $beforeDigest.fileCount
    filesAfter      = $afterDigest.fileCount
    bytesBefore     = $beforeDigest.totalBytes
    bytesAfter      = $afterDigest.totalBytes
    unreadableBefore = $beforeDigest.unreadableCount
    unreadableAfter  = $afterDigest.unreadableCount
    identical       = ($beforeDigest.treeSha256 -eq $afterDigest.treeSha256 -and $beforeDigest.fileCount -eq $afterDigest.fileCount)
  }
  crashEvents    = $crashEvents
  stdio          = [ordered]@{ stdout = $stdoutText; stderr = $stderrText; stdoutLength = $stdoutText.Length; stderrLength = $stderrText.Length }
  runError       = $script:runError
  webviewRuntime = [ordered]@{
    installedClientVersion = (Get-ItemProperty 'HKLM:\SOFTWARE\WOW6432Node\Microsoft\EdgeUpdate\Clients\{F3017226-FE2A-4295-8BDF-00C3A9A7E4C5}' -ErrorAction SilentlyContinue).pv
    childVersions = @(@($treeAtLaunch) + @($treeMidRun) | Where-Object { $_.image -eq 'msedgewebview2.exe' } | ForEach-Object {
      if ($_.executablePath -match 'EdgeWebView\\Application\\([^\\]+)\\') { $Matches[1] } } | Sort-Object -Unique)
  }
}

$path = Write-Json $summary "$Tag.json"
Write-Output "ARTIFACT $path"
Write-Output ("VERDICT window={0}s aliveAtEnd={1} uiaT0={2} uiaT1={3} ipc={4} profileIdentical={5} orphans={6} exitCode={7} runError={8}" -f `
  $summary.liveness.observedSeconds, $summary.liveness.aliveAtEnd,
  ($null -ne $summary.uia.t0), ($null -ne $summary.uia.t1), ($null -ne $summary.ipc),
  $summary.realProfile.identical, $summary.orphans.webviewWithOurProfileDir.Count,
  $summary.shutdown.exitCode, $summary.runError)
if ($script:runError) { exit 1 }
