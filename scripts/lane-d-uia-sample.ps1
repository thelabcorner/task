# Lane-D release evidence helper: read-only Windows UI Automation snapshot of the
# running Task WebView2 window, with element geometry so rendered table rows can
# be reconstructed and compared between samples.
#
# The target is pinned to PID + exact creation FILETIME + HWND for the whole
# operation; recycled PIDs, restarted processes and replaced windows abort.
#
# Only buttons named explicitly with -InvokeButton are activated, in the order
# given, using UIA InvokePattern. No coordinate clicks, no synthetic keyboard.
#
# Usage:
#   pwsh -NoProfile -File scripts/lane-d-uia-sample.ps1 -TaskPid 1234 `
#     -OutputPath artifacts/rc-2026-11-11/native-runtime-uia-t0.json
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][int]$TaskPid,
  [string]$OutputPath,
  [string]$Label = 'uia',
  [string]$InvokeSequence = '',
  [ValidateRange(0, 20000)][int]$InvokeDelayMs = 600,
  [ValidateRange(100, 40000)][int]$MaxNodes = 12000,
  [ValidateRange(4, 120)][int]$MaxDepth = 48,
  [ValidateRange(2, 120)][int]$BudgetSeconds = 20
)

Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName UIAutomationClient, UIAutomationTypes

function Get-Target {
  $p = Get-Process -Id $TaskPid -ErrorAction Stop
  if ($p.ProcessName -ine 'task') { throw "PID $TaskPid is not task.exe." }
  if ($p.MainWindowHandle -eq [IntPtr]::Zero) { throw "Task PID $TaskPid has no top-level window." }
  return [pscustomobject]@{
    pid             = [int]$p.Id
    createdFiletime = $p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString([Globalization.CultureInfo]::InvariantCulture)
    hwnd            = [long]$p.MainWindowHandle
    title           = [string]$p.MainWindowTitle
  }
}

$target = Get-Target

function Assert-Target {
  $now = Get-Target
  if ($now.pid -ne $target.pid -or $now.createdFiletime -ne $target.createdFiletime -or $now.hwnd -ne $target.hwnd) {
    throw 'Task process/window identity changed; aborting UIA snapshot.'
  }
}

function Round-Rect($rect) {
  if ($null -eq $rect) { return $null }
  return [pscustomobject]@{
    x = [math]::Round($rect.X, 0)
    y = [math]::Round($rect.Y, 0)
    w = [math]::Round($rect.Width, 0)
    h = [math]::Round($rect.Height, 0)
  }
}

function Get-Snapshot {
  Assert-Target
  $window = [System.Windows.Automation.AutomationElement]::FromHandle([IntPtr]$target.hwnd)
  if ($null -eq $window) { throw 'UIAutomation could not resolve the Task HWND.' }
  $raw = [System.Windows.Automation.TreeWalker]::RawViewWalker
  $queue = New-Object System.Collections.Queue
  $queue.Enqueue([pscustomobject]@{ Node = $window; Depth = 0; InApp = $false })
  $records = New-Object 'System.Collections.Generic.List[object]'
  $buttons = @{}
  $scanned = 0
  $providerErrors = 0
  $appRoots = 0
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
      $isAppRoot = ($kind -eq 'ControlType.Document' -and $c.AutomationId -eq 'RootWebArea')
      if ($isAppRoot -and $name -match '^Task') { $appRoots++ }
      $inApp = ($item.InApp -or ($isAppRoot -and $name -match '^Task'))
      if ($inApp) {
        $records.Add([pscustomobject][ordered]@{
          type       = $kind
          name       = $name
          automation = [string]$c.AutomationId
          class      = [string]$c.ClassName
          enabled    = [bool]$c.IsEnabled
          offscreen  = [bool]$c.IsOffscreen
          depth      = $depth
          rect       = Round-Rect $c.BoundingRectangle
        })
        $actionable = @('ControlType.Button', 'ControlType.CheckBox', 'ControlType.RadioButton',
          'ControlType.Hyperlink', 'ControlType.TabItem', 'ControlType.MenuItem', 'ControlType.ListItem')
        if ($kind -in $actionable -and $name -and -not $buttons.ContainsKey($name)) {
          $buttons[$name] = $node
        }
      }
      if ($depth -ge $MaxDepth) { continue }
      $child = $raw.GetFirstChild($node)
      $siblings = 0
      while ($null -ne $child -and $siblings -lt 800) {
        $queue.Enqueue([pscustomobject]@{ Node = $child; Depth = $depth + 1; InApp = $inApp })
        $child = $raw.GetNextSibling($child)
        $siblings++
      }
    } catch {
      $providerErrors++
    }
  }
  return [pscustomobject][ordered]@{
    summary = [ordered]@{
      nodesScanned            = $scanned
      nodeBudgetExhausted     = ($queue.Count -gt 0)
      timeBudgetExhausted     = ($clock.Elapsed.TotalSeconds -ge $BudgetSeconds)
      appDocumentRoots        = $appRoots
      appNodes                = $records.Count
      providerErrors          = $providerErrors
      buttonNames             = @($buttons.Keys | Sort-Object)
      durationMs              = [math]::Round($clock.Elapsed.TotalMilliseconds, 1)
    }
    records  = $records
    buttons  = $buttons
  }
}

$invoked = @()
$InvokeButton = if ($InvokeSequence) { @($InvokeSequence -split '\|' | Where-Object { $_ }) } else { @() }
$errorText = $null
$snapshot = $null
try {
  $snapshot = Get-Snapshot
  foreach ($label in $InvokeButton) {
    Assert-Target
    $match = $snapshot.buttons.Keys | Where-Object { $_ -eq $label } | Select-Object -First 1
    if (-not $match) {
      $match = $snapshot.buttons.Keys | Where-Object { $_ -like "*$label*" } | Select-Object -First 1
    }
    if (-not $match) { throw "No UIA button matching '$label'. Available: $($snapshot.buttons.Keys -join ' | ')" }
    $node = $snapshot.buttons[$match]
    if (-not $node.Current.IsEnabled) { throw "Control '$match' is disabled." }
    $pattern = $null
    $used = $null
    if ($node.TryGetCurrentPattern([System.Windows.Automation.InvokePattern]::Pattern, [ref]$pattern)) {
      ([System.Windows.Automation.InvokePattern]$pattern).Invoke()
      $used = 'Invoke'
    } elseif ($node.TryGetCurrentPattern([System.Windows.Automation.TogglePattern]::Pattern, [ref]$pattern)) {
      ([System.Windows.Automation.TogglePattern]$pattern).Toggle()
      $used = 'Toggle'
    } elseif ($node.TryGetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern, [ref]$pattern)) {
      ([System.Windows.Automation.SelectionItemPattern]$pattern).Select()
      $used = 'Select'
    } else {
      throw "Control '$match' exposes no Invoke/Toggle/Select pattern."
    }
    $invoked += "$match [$used]"
    Start-Sleep -Milliseconds $InvokeDelayMs
    $snapshot = Get-Snapshot
  }
} catch {
  $errorText = $_.Exception.Message
}

$report = [pscustomobject][ordered]@{
  kind        = 'lane-d-uia-sample'
  label       = $Label
  observedAt  = [DateTime]::UtcNow.ToString('o')
  process     = $target
  invoked     = $invoked
  error       = $errorText
  summary     = if ($null -ne $snapshot) { $snapshot.summary } else { $null }
  records     = if ($null -ne $snapshot) { $snapshot.records } else { @() }
}
$json = $report | ConvertTo-Json -Depth 8
if ($OutputPath) {
  $dest = [IO.Path]::GetFullPath($OutputPath)
  $dir = [IO.Path]::GetDirectoryName($dest)
  if (-not [IO.Directory]::Exists($dir)) { [void][IO.Directory]::CreateDirectory($dir) }
  [IO.File]::WriteAllText($dest, $json, [Text.UTF8Encoding]::new($false))
  "WROTE $dest"
}
if (-not $OutputPath) { $json }
if ($null -ne $errorText) { exit 1 }
