# Task real Windows/WebView2 accessibility and navigation acceptance.
# Read-only unless -Navigate is explicitly supplied. -Navigate invokes only the
# allowlisted Performance and Processes navigation buttons and restores Processes.
[CmdletBinding()]
param(
  [switch]$SelfTest,
  [switch]$Navigate,
  [int]$TaskPid = 0,
  [ValidateRange(100, 20000)][int]$MaxNodes = 6000,
  [ValidateRange(4, 60)][int]$MaxDepth = 32,
  [ValidateRange(2, 60)][int]$BudgetSeconds = 12,
  [ValidateRange(0, 20)][int]$ReadinessSeconds = 5,
  [string]$OutputPath
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'

function Same-Identity($a, $b) {
  return ($null -ne $a -and $null -ne $b -and
    $a.Pid -eq $b.Pid -and $a.CreatedFiletime -eq $b.CreatedFiletime -and
    $a.Hwnd -eq $b.Hwnd -and $a.Hwnd -gt 0)
}

if ($SelfTest) {
  $a = [pscustomobject]@{ Pid = 123; CreatedFiletime = '134000000000000001'; Hwnd = 999 }
  $b = [pscustomobject]@{ Pid = 123; CreatedFiletime = '134000000000000001'; Hwnd = 999 }
  $recycled = [pscustomobject]@{ Pid = 123; CreatedFiletime = '134000000000000002'; Hwnd = 999 }
  $replacedWindow = [pscustomobject]@{ Pid = 123; CreatedFiletime = '134000000000000001'; Hwnd = 1000 }
  $tests = @(
    [pscustomobject]@{ name = 'same process/window identity'; pass = (Same-Identity $a $b) }
    [pscustomobject]@{ name = 'recycled PID rejected'; pass = -not (Same-Identity $a $recycled) }
    [pscustomobject]@{ name = 'recreated HWND rejected'; pass = -not (Same-Identity $a $replacedWindow) }
    [pscustomobject]@{ name = 'missing process rejected'; pass = -not (Same-Identity $a $null) }
  )
  $report = [pscustomobject]@{ kind = 'task-native-uia-selftest'; passed = @($tests | Where-Object { -not $_.pass }).Count -eq 0; tests = $tests }
  $report | ConvertTo-Json -Depth 8 -Compress
  if (-not $report.passed) { exit 1 }
  exit 0
}

if (-not [Environment]::OSVersion.Platform.Equals([PlatformID]::Win32NT)) {
  throw 'Native UIA acceptance requires Windows.'
}
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function Get-Target {
  if ($TaskPid -gt 0) {
    $p = Get-Process -Id $TaskPid -ErrorAction Stop
    if ($p.ProcessName -ine 'task') { throw "PID $TaskPid is not task.exe." }
  } else {
    $candidates = @(Get-Process -Name task -ErrorAction SilentlyContinue | Where-Object { $_.MainWindowHandle -ne [IntPtr]::Zero })
    if ($candidates.Count -ne 1) {
      throw "Found $($candidates.Count) Task windows; pass -TaskPid explicitly."
    }
    $p = $candidates[0]
  }
  if ($p.MainWindowHandle -eq [IntPtr]::Zero) { throw "Task PID $($p.Id) has no top-level window." }
  return [pscustomobject]@{
    Pid = [int]$p.Id
    CreatedFiletime = $p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString([Globalization.CultureInfo]::InvariantCulture)
    Hwnd = [long]$p.MainWindowHandle
    Title = [string]$p.MainWindowTitle
  }
}

$initial = Get-Target

function Assert-Target {
  $current = Get-Target
  if (-not (Same-Identity $initial $current)) {
    throw "Task process/window identity changed; aborting UIA operation (PID reuse, restart or HWND replacement)."
  }
}

function Get-Snapshot {
  Assert-Target
  $window = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$initial.Hwnd)
  if ($null -eq $window) { throw 'UIAutomation could not resolve Task HWND.' }
  $raw = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $control = [System.Windows.Automation.TreeWalker]::ControlViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue([pscustomobject]@{ Node = $window; Depth = 0; InApp = $false })
  $records = New-Object 'System.Collections.Generic.List[object]'
  $buttons = @{}
  $scanned = 0
  $appRoots = 0
  $providerErrors = 0
  $clock = [Diagnostics.Stopwatch]::StartNew()
  while ($queue.Count -gt 0 -and $scanned -lt $MaxNodes -and $clock.Elapsed.TotalSeconds -lt $BudgetSeconds) {
    $item = $queue.Dequeue()
    $node = $item.Node
    $depth = [int]$item.Depth
    $scanned++
    try {
      $c = $node.Current
      $kind = $c.ControlType.ProgrammaticName
      $name = [string]$c.Name
      $isAppRoot = ($kind -eq 'ControlType.Document' -and $name -match '^Task' -and $c.AutomationId -eq 'RootWebArea')
      $inApp = ($item.InApp -or $isAppRoot)
      if ($isAppRoot) { $appRoots++ }
      if ($inApp) {
        $records.Add([pscustomobject]@{
          name = $name
          type = $kind
          control = [bool]$c.IsControlElement
          content = [bool]$c.IsContentElement
          enabled = [bool]$c.IsEnabled
          offscreen = [bool]$c.IsOffscreen
          depth = $depth
        })
        if ($kind -eq 'ControlType.Button' -and $name -and -not $buttons.ContainsKey($name)) {
          $buttons[$name] = $node
        }
      }
      if ($depth -ge $MaxDepth) { continue }
      $child = $raw.GetFirstChild($node)
      $siblings = 0
      while ($null -ne $child -and $siblings -lt 500) {
        $queue.Enqueue([pscustomobject]@{ Node = $child; Depth = $depth + 1; InApp = $inApp })
        $child = $raw.GetNextSibling($child)
        $siblings++
      }
    } catch {
      $providerErrors++
    }
  }
  # Independent control-view walk, to distinguish raw DOM accessibility from
  # accessibility actually reachable by ordinary Windows UIA consumers.
  $controlQueue = New-Object System.Collections.Queue
  $controlQueue.Enqueue([pscustomobject]@{ Node = $window; InApp = $false })
  $controlScanned = 0
  $controlButtons = 0
  while ($controlQueue.Count -gt 0 -and $controlScanned -lt $MaxNodes -and $clock.Elapsed.TotalSeconds -lt $BudgetSeconds) {
    $item = $controlQueue.Dequeue()
    $node = $item.Node
    $controlScanned++
    try {
      $c = $node.Current
      $inApp = ($item.InApp -or ($c.ControlType -eq [System.Windows.Automation.ControlType]::Document -and
        $c.AutomationId -eq 'RootWebArea' -and $c.Name -match '^Task'))
      if ($inApp -and $c.ControlType -eq [System.Windows.Automation.ControlType]::Button) { $controlButtons++ }
      $child = $control.GetFirstChild($node)
      $siblings = 0
      while ($null -ne $child -and $siblings -lt 500) {
        $controlQueue.Enqueue([pscustomobject]@{ Node = $child; InApp = $inApp })
        $child = $control.GetNextSibling($child)
        $siblings++
      }
    } catch { $providerErrors++ }
  }
  $required = @('Processes', 'Performance', 'Flight Recorder', 'Services', 'Startup apps', 'Settings')
  $missing = @($required | Where-Object { -not $buttons.ContainsKey($_) })
  $namedButtons = @($records | Where-Object { $_.type -eq 'ControlType.Button' -and $_.name })
  return [pscustomobject]@{
    summary = [pscustomobject]@{
      rawNodesScanned = $scanned
      rawNodeBudgetExhausted = ($queue.Count -gt 0)
      appDocumentRoots = $appRoots
      appNodes = $records.Count
      appNamedButtons = $namedButtons.Count
      rawControlElements = @($records | Where-Object { $_.control }).Count
      controlViewNodes = $controlScanned
      controlViewButtons = $controlButtons
      providerErrors = $providerErrors
      missingRequiredNavigation = $missing
      durationMs = [math]::Round($clock.Elapsed.TotalMilliseconds, 2)
    }
    records = $records
    buttons = $buttons
  }
}

function Get-ReadySnapshot {
  # A freshly launched WebView2 may expose an HWND before its app document.
  # Retry only missing/unready navigation; never retry changed process identity.
  $watch = [Diagnostics.Stopwatch]::StartNew()
  do {
    $snapshot = Get-Snapshot
    if ($snapshot.summary.appDocumentRoots -ge 1 -and
        $snapshot.summary.missingRequiredNavigation.Count -eq 0 -and
        -not $snapshot.summary.rawNodeBudgetExhausted) {
      return $snapshot
    }
    if ($watch.Elapsed.TotalSeconds -ge $ReadinessSeconds) { return $snapshot }
    Start-Sleep -Milliseconds 250
  } while ($true)
}

function Invoke-Navigation($snapshot, [string]$name) {
  if ($name -notin @('Performance', 'Processes', 'Flight Recorder', 'Services', 'Startup apps', 'Settings')) {
    throw "Navigation is not allowlisted: $name"
  }
  Assert-Target
  if (-not $snapshot.buttons.ContainsKey($name)) { throw "No '$name' UIA button." }
  $node = $snapshot.buttons[$name]
  if (-not $node.Current.IsEnabled) { throw "'$name' is disabled." }
  $pattern = $null
  if (-not $node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
    throw "'$name' does not expose InvokePattern."
  }
  ([System.Windows.Automation.InvokePattern]$pattern).Invoke()
}

$navigation = [ordered]@{ attempted = [bool]$Navigate; visits = @(); restoredProcesses = $false; error = $null }
$snapshot = $null
$afterPerformance = $null
$afterRestore = $null
$anyNavigation = $false
try {
  $snapshot = Get-ReadySnapshot
  if ($Navigate) {
    if ($snapshot.summary.missingRequiredNavigation.Count -gt 0) {
      throw 'Required navigation missing from native UIA raw tree.'
    }
    if (@($snapshot.records | Where-Object {
      $_.name -eq 'Processes' -and $_.type -eq 'ControlType.Text'
    }).Count -eq 0) {
      throw 'Navigation test requires Processes to be the initial workspace; no UI changes made.'
    }
    try {
      foreach ($destination in @('Performance', 'Flight Recorder', 'Services', 'Startup apps', 'Settings')) {
        $from = if ($null -ne $afterPerformance) { $afterPerformance } else { $snapshot }
        Invoke-Navigation $from $destination
        $anyNavigation = $true
        Start-Sleep -Milliseconds 350
        $afterPerformance = Get-ReadySnapshot
        $visible = @($afterPerformance.records | Where-Object {
          $_.name -eq $destination -and $_.type -eq 'ControlType.Text'
        }).Count -gt 0
        $navigation.visits += [pscustomobject]@{
          workspace = $destination
          visible = $visible
          appNodes = $afterPerformance.summary.appNodes
          appNamedButtons = $afterPerformance.summary.appNamedButtons
        }
      }
    } finally {
      if ($anyNavigation) {
        # Restore the pre-test Processes workspace, even if validation fails.
        $restoreSource = if ($null -ne $afterPerformance) { $afterPerformance } else { Get-ReadySnapshot }
        Invoke-Navigation $restoreSource 'Processes'
        Start-Sleep -Milliseconds 350
        $afterRestore = Get-ReadySnapshot
        $navigation.restoredProcesses = @($afterRestore.records | Where-Object {
          $_.name -eq 'Processes' -and $_.type -eq 'ControlType.Text'
        }).Count -gt 0
      }
    }
  }
} catch {
  $navigation.error = $_.Exception.Message
}

$warnings = @()
if ($null -ne $snapshot -and $snapshot.summary.controlViewButtons -eq 0 -and $snapshot.summary.appNamedButtons -gt 0) {
  $warnings += 'Windows UIA ControlViewWalker cannot reach Task buttons although RawViewWalker sees controls; inspect screen-reader accessibility.'
}
if ($null -ne $snapshot -and $snapshot.summary.providerErrors -gt 0) {
  $warnings += "UIA provider errors: $($snapshot.summary.providerErrors)"
}
$passed = ($null -ne $snapshot -and $null -eq $navigation.error -and
  $snapshot.summary.appDocumentRoots -ge 1 -and $snapshot.summary.appNamedButtons -gt 0 -and
  $snapshot.summary.controlViewButtons -gt 0 -and
  $snapshot.summary.missingRequiredNavigation.Count -eq 0 -and
  -not $snapshot.summary.rawNodeBudgetExhausted -and
  (-not $Navigate -or ($navigation.visits.Count -eq 5 -and
    @($navigation.visits | Where-Object { -not $_.visible }).Count -eq 0 -and
    $navigation.restoredProcesses)))
$report = [pscustomobject]@{
  kind = 'task-native-webview2-uia'
  passed = [bool]$passed
  process = $initial
  summary = if ($null -ne $snapshot) { $snapshot.summary } else { $null }
  navigation = $navigation
  afterPerformance = if ($null -ne $afterPerformance) { $afterPerformance.summary } else { $null }
  afterRestore = if ($null -ne $afterRestore) { $afterRestore.summary } else { $null }
  warnings = $warnings
}
$json = $report | ConvertTo-Json -Depth 12
if ($OutputPath) {
  $destination = [IO.Path]::GetFullPath($OutputPath)
  $parent = [IO.Path]::GetDirectoryName($destination)
  if (-not [IO.Directory]::Exists($parent)) { [IO.Directory]::CreateDirectory($parent) | Out-Null }
  [IO.File]::WriteAllText($destination, $json, [Text.UTF8Encoding]::new($false))
}
$json
if (-not $report.passed) { exit 1 }
