# Lane-A passive, read-only Task-minimized sampler.
# Waits for a USER-STARTED Task process, pins exact PID + creation FILETIME, and
# samples Task + WebView2 descendants. It never launches, closes, minimizes,
# restores, foregrounds, or otherwise mutates Task, and it never writes app data.
# The user must minimize/restore Task themselves to populate both states.
#Requires -Version 5.1
[CmdletBinding()]
param(
  [ValidateRange(1,120)][int]$TimeoutMinutes = 20,
  [ValidateRange(500,5000)][int]$IntervalMs = 1000,
  [ValidateRange(2,120)][int]$MinSamplesPerState = 8,
  [string]$OutputPath = ''
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$scriptDir=Split-Path -Parent $PSCommandPath
Add-Type -Path (Join-Path $scriptDir 'task-footprint-native.cs') -ErrorAction Stop
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class LaneAPassiveWindowState {
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
'@ -ErrorAction Stop

function Percentile($values,[double]$fraction){
  $v=@($values | Where-Object { $null -ne $_ } | Sort-Object)
  if($v.Count -eq 0){return $null}
  return [double]$v[[math]::Max(0,([int][math]::Ceiling($v.Count*$fraction)-1))]
}
function StateSummary($records){
  $cpu=@($records | ForEach-Object { $_.normalizedCpuPct } | Where-Object { $null -ne $_ })
  return [ordered]@{
    samples=$records.Count
    cpuIntervals=$cpu.Count
    normalizedCpuP50Pct=Percentile $cpu 0.5
    normalizedCpuP95Pct=Percentile $cpu 0.95
    privateP50MiB=Percentile @($records | ForEach-Object { $_.privateMiB }) 0.5
    privateP95MiB=Percentile @($records | ForEach-Object { $_.privateMiB }) 0.95
    workingSetP50MiB=Percentile @($records | ForEach-Object { $_.workingSetMiB }) 0.5
    workingSetP95MiB=Percentile @($records | ForEach-Object { $_.workingSetMiB }) 0.95
    taskHostPrivateP50MiB=Percentile @($records | ForEach-Object { $_.taskHostPrivateMiB }) 0.5
    webView2PrivateP50MiB=Percentile @($records | ForEach-Object { $_.webView2PrivateMiB }) 0.5
    processCountP50=Percentile @($records | ForEach-Object { $_.processCount }) 0.5
  }
}

$deadline=(Get-Date).AddMinutes($TimeoutMinutes)
$rootPid=0
while((Get-Date) -lt $deadline){
  $found=@(Get-Process -Name task -ErrorAction SilentlyContinue)
  if($found.Count -eq 1 -and $found[0].MainWindowHandle -ne [IntPtr]::Zero){
    $rootPid=[int]$found[0].Id
    break
  }
  Start-Sleep -Seconds 1
}
if($rootPid -eq 0){
  $out=[ordered]@{schema='lane-a-task-minimized-passive-v1';completed=$false;reason='No single user-started Task window appeared before timeout';dateUtc=[DateTime]::UtcNow.ToString('o');timeoutMinutes=$TimeoutMinutes}
  if($OutputPath){[IO.File]::WriteAllText([IO.Path]::GetFullPath($OutputPath),($out|ConvertTo-Json -Depth 6),[Text.UTF8Encoding]::new($false))}
  $out|ConvertTo-Json -Depth 6
  exit 2
}

$root=Get-Process -Id $rootPid
$rootBirth=[long]$root.StartTime.ToUniversalTime().ToFileTimeUtc()
$rootPath=$null
try{$rootPath=$root.Path}catch{}
$root.Dispose()
$logical=[Environment]::ProcessorCount
$records=[System.Collections.Generic.List[object]]::new()
$prior=$null
$visibleCount=0
$minimizedCount=0
$lastState=$null
$completed=$false
while((Get-Date) -lt $deadline){
  $p=Get-Process -Id $rootPid -ErrorAction SilentlyContinue
  if($null -eq $p){break}
  $isMin=$false
  if($p.MainWindowHandle -ne [IntPtr]::Zero){$isMin=[LaneAPassiveWindowState]::IsIconic($p.MainWindowHandle)}
  $p.Dispose()
  $snap=[TaskNativeFootprint]::Capture([uint32]$rootPid,0)
  if($snap.Task.RootBirthTicks -ne $rootBirth){throw "ROOT_IDENTITY_LOST: Task PID $rootPid was reused"}
  $elapsed=if($null -eq $prior){$null}else{($snap.ClockTicks-$prior.ClockTicks)/[double][Diagnostics.Stopwatch]::Frequency}
  $cpu=if($null -eq $prior){$null}else{[TaskNativeFootprint]::CpuPercent($snap.Task.Cpu100ns,$prior.Task.Cpu100ns,$elapsed,$logical)}
  $hostPrivate=0.0; $wvPrivate=0.0; $hostCpu=0.0; $wvCpu=0.0
  foreach($m in $snap.Task.Members){
    if($m.Image -ieq 'task.exe'){$hostPrivate+=$m.PrivateBytes/1MB}
    elseif($m.Image -ieq 'msedgewebview2.exe'){$wvPrivate+=$m.PrivateBytes/1MB}
    $key="$($m.Pid)/$($m.BirthTicks)"
    if($null -ne $prior -and $elapsed -gt 0 -and $prior.Task.Cpu100ns.ContainsKey($key)){
      $delta=$m.Cpu100ns-[long]$prior.Task.Cpu100ns[$key]
      if($delta -ge 0){
        $pct=100*$delta/(10000000.0*$elapsed*$logical)
        if($m.Image -ieq 'task.exe'){$hostCpu+=$pct}
        elseif($m.Image -ieq 'msedgewebview2.exe'){$wvCpu+=$pct}
      }
    }
  }
  $record=[pscustomobject]@{
    index=$records.Count
    timestampUtc=$snap.TimestampUtc.ToString('o')
    elapsedSeconds=if($null -eq $elapsed){$null}else{[math]::Round($elapsed,4)}
    isMinimized=$isMin
    normalizedCpuPct=if($null -eq $cpu){$null}else{[math]::Round($cpu,4)}
    taskHostCpuPct=if($null -eq $prior){$null}else{[math]::Round($hostCpu,4)}
    webView2CpuPct=if($null -eq $prior){$null}else{[math]::Round($wvCpu,4)}
    privateMiB=[math]::Round($snap.Task.PrivateBytes/1MB,2)
    workingSetMiB=[math]::Round($snap.Task.WorkingSetBytes/1MB,2)
    taskHostPrivateMiB=[math]::Round($hostPrivate,2)
    webView2PrivateMiB=[math]::Round($wvPrivate,2)
    processCount=$snap.Task.ProcessCount
    rejected=$snap.Task.Rejected
  }
  $records.Add($record)
  if($isMin){$minimizedCount++}else{$visibleCount++}
  if($lastState -ne $isMin){
    $lastState=$isMin
    Write-Output ("[LaneA] state=" + $(if($isMin){'minimized'}else{'visible'}) + " visible=" + $visibleCount + " minimized=" + $minimizedCount)
  }
  $prior=$snap
  if($visibleCount -ge $MinSamplesPerState -and $minimizedCount -ge $MinSamplesPerState){$completed=$true;break}
  Start-Sleep -Milliseconds $IntervalMs
}
$visible=@($records | Where-Object { -not $_.isMinimized })
$minimized=@($records | Where-Object { $_.isMinimized })
$out=[ordered]@{
  schema='lane-a-task-minimized-passive-v1'
  completed=$completed
  dateUtc=[DateTime]::UtcNow.ToString('o')
  rootPid=$rootPid
  rootBirthFiletime="$rootBirth"
  rootPath=$rootPath
  logicalProcessors=$logical
  requestedIntervalMs=$IntervalMs
  minSamplesPerState=$MinSamplesPerState
  visibleCount=$visibleCount
  minimizedCount=$minimizedCount
  visible=StateSummary $visible
  minimized=StateSummary $minimized
  observations=$records.ToArray()
  limitations=@(
    'Read-only passive observation of a user-started Task; lane A did not launch or change window state.'
    'CPU is process CPU time normalized to logical processors, not Task Manager Processor Utility.'
    'Private bytes are committed private memory, not unique resident memory; working sets double-count shared pages.'
    'Only live descendants of the exact root PID are counted; orphaned/reparented WebView2 processes are missed.'
    'Task host and WebView2 are reported separately; task.exe alone is not whole-app footprint.'
    'The observer (PowerShell + Toolhelp32/PSAPI) adds its own CPU and is not part of Task.'
  )
}
$json=$out|ConvertTo-Json -Depth 10
if($OutputPath){
  $target=[IO.Path]::GetFullPath($OutputPath)
  $dir=[IO.Path]::GetDirectoryName($target)
  if($dir -and !(Test-Path -LiteralPath $dir)){New-Item -ItemType Directory -Path $dir | Out-Null}
  [IO.File]::WriteAllText($target,$json,[Text.UTF8Encoding]::new($false))
}
$out.Remove('observations')
$out|ConvertTo-Json -Depth 8
if(!$completed){exit 3}
