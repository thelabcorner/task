#Requires -Version 5.1
<#
.SYNOPSIS
  Read-only live footprint audit of Task's native process and WebView2 descendants.
.DESCRIPTION
  Samples the existing Task and (if running) Microsoft's Task Manager without
  launching, focusing, minimizing, killing, or changing either application.
  Uses Win32_Process parentage plus creation time and validates process starts
  against Get-Process before attributing CPU and memory. CPU is machine-normalized
  total process time, not Windows' Processor Utility, and should not be treated
  as visual/CPU-accounting parity. Get-CimInstance itself has measurement cost;
  that cost is reported explicitly. Working sets share pages across processes.
.EXAMPLE
  powershell -NoProfile -File scripts/audit-task-footprint.ps1 -Samples 12 -IntervalMs 1000
.EXAMPLE
  powershell -NoProfile -File scripts/audit-task-footprint.ps1 -TaskPid 1234 -Samples 20 -OutputPath W:\Temp\task-footprint.json
#>
[CmdletBinding()]
param(
  [ValidateRange(1,4294967295)][uint32]$TaskPid=0,
  [ValidateRange(4,180)][int]$Samples=12,
  [ValidateRange(500,5000)][int]$IntervalMs=1000,
  [string]$OutputPath='',
  [switch]$SelfTest
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TaskFootprintWindow {
  [DllImport("user32.dll")]
  [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool IsIconic(IntPtr hwnd);
}
'@

function Get-Inventory {
  @(Get-CimInstance Win32_Process -Property ProcessId,ParentProcessId,CreationDate,Name)
}
function Get-Birth($row) {
  if ($null -eq $row -or $null -eq $row.CreationDate) { return '' }
  return ([datetime]$row.CreationDate).ToUniversalTime().ToString('o')
}
function Get-Descendants($rows,$root) {
  $children=@{}
  foreach ($row in $rows) {
    $parent=[int64]$row.ParentProcessId
    if (-not $children.ContainsKey($parent)) {
      $children[$parent]=[System.Collections.ArrayList]::new()
    }
    [void]$children[$parent].Add($row)
  }
  $seen=@{}
  $queue=[System.Collections.Queue]::new()
  $queue.Enqueue($root)
  $result=[System.Collections.ArrayList]::new()
  while ($queue.Count -gt 0) {
    $current=$queue.Dequeue()
    $pidValue=[int64]$current.ProcessId
    if ($seen.ContainsKey($pidValue)) { continue }
    $seen[$pidValue]=$true
    [void]$result.Add($current)
    if (-not $children.ContainsKey($pidValue)) { continue }
    foreach ($child in $children[$pidValue]) {
      if ($child.ProcessId -eq $current.ProcessId) { continue }
      if ($null -eq $current.CreationDate -or $null -eq $child.CreationDate) { continue }
      if ([datetime]$child.CreationDate -lt [datetime]$current.CreationDate) { continue }
      $queue.Enqueue($child)
    }
  }
  return $result.ToArray()
}
function Get-Reading($rows,$root,$identity) {
  $current=@($rows | Where-Object { [uint32]$_.ProcessId -eq [uint32]$root.ProcessId })
  if ($current.Count -ne 1 -or (Get-Birth $current[0]) -ne $identity) {
    throw "ROOT_IDENTITY_LOST: PID $($root.ProcessId) changed or exited"
  }
  $entries=@(Get-Descendants $rows $current[0])
  $cpu=@{}
  $private=0.0
  $working=0.0
  $rejected=0
  $accepted=0
  $windowMinimized=$null
  foreach ($entry in $entries) {
    $birth=Get-Birth $entry
    if (-not $birth) { $rejected++; continue }
    $process=Get-Process -Id ([int]$entry.ProcessId) -ErrorAction SilentlyContinue
    if ($null -eq $process) { $rejected++; continue }
    try {
      # WMI may round creation times to milliseconds; this tolerance is for
      # non-mutating measurement only, never for process-control identity.
      $start=$process.StartTime.ToUniversalTime()
      $expected=([datetime]$entry.CreationDate).ToUniversalTime()
      if ([math]::Abs(($start-$expected).TotalMilliseconds) -gt 2) {
        $rejected++
        continue
      }
      $key="$($entry.ProcessId)/$birth"
      $cpu[$key]=[double]$process.CPU
      $private += [double]$process.PrivateMemorySize64
      $working += [double]$process.WorkingSet64
      $accepted++
      if ($entry.ProcessId -eq $root.ProcessId -and $process.MainWindowHandle -ne [intptr]::Zero) {
        $windowMinimized=[TaskFootprintWindow]::IsIconic($process.MainWindowHandle)
      }
    } catch {
      $rejected++
    } finally {
      $process.Dispose()
    }
  }
  return [pscustomobject]@{
    processCount=$accepted
    rejectedProcesses=$rejected
    privateMiB=[math]::Round($private/1MB,2)
    workingSetMiB=[math]::Round($working/1MB,2)
    windowMinimized=$windowMinimized
    cpuLifetimeByIdentity=$cpu
  }
}
function Get-DeltaCpu($current,$previous,[double]$elapsed,[int]$cores) {
  if ($null -eq $previous -or $elapsed -le 0) {return $null}
  $cpuSeconds=0.0
  $matched=0
  $new=0
  foreach ($key in $current.cpuLifetimeByIdentity.Keys) {
    if ($previous.cpuLifetimeByIdentity.ContainsKey($key)) {
      $difference=[double]$current.cpuLifetimeByIdentity[$key]-[double]$previous.cpuLifetimeByIdentity[$key]
      if ($difference -ge 0) {$cpuSeconds+=$difference;$matched++}
    } else {$new++}
  }
  return [pscustomobject]@{
    normalizedCpuPct=[math]::Round(100*$cpuSeconds/($elapsed*$cores),4)
    cpuSeconds=[math]::Round($cpuSeconds,5)
    matchedProcesses=$matched
    newProcessesExcluded=$new
  }
}
function Percentile($values,[double]$percentile) {
  $numbers=@($values | Where-Object { $null -ne $_ } | Sort-Object)
  if ($numbers.Count -eq 0) { return $null }
  $index=[int][math]::Ceiling($numbers.Count*$percentile)-1
  return [double]$numbers[[math]::Max(0,$index)]
}
function Get-Summary($samples,[string]$group) {
  $valid=@($samples | Where-Object { $null -ne $_.$group })
  if ($valid.Count -eq 0) {return $null}
  $cpu=@($valid | ForEach-Object { $_.$group.normalizedCpuPct } | Where-Object { $null -ne $_ })
  return [ordered]@{
    sampleCount=$valid.Count
    cpuIntervals=$cpu.Count
    normalizedCpuP50Pct=Percentile $cpu 0.50
    normalizedCpuP95Pct=Percentile $cpu 0.95
    privateP50MiB=Percentile @($valid | ForEach-Object { $_.$group.privateMiB }) 0.50
    privateP95MiB=Percentile @($valid | ForEach-Object { $_.$group.privateMiB }) 0.95
    workingSetP50MiB=Percentile @($valid | ForEach-Object { $_.$group.workingSetMiB }) 0.50
    workingSetP95MiB=Percentile @($valid | ForEach-Object { $_.$group.workingSetMiB }) 0.95
    processCountP95=Percentile @($valid | ForEach-Object { $_.$group.processCount }) 0.95
    rejectedProcessObservations=(@($valid | ForEach-Object { $_.$group.rejectedProcesses } | Measure-Object -Sum)[0]).Sum
  }
}
if ($SelfTest) {
  # Offline test fixtures: no process enumeration and no changes to Task.
  $origin=[datetime]'2026-10-31T12:00:00Z'
  $fixture=@(
    [pscustomobject]@{ProcessId=100;ParentProcessId=0;CreationDate=$origin;Name='task.exe'}
    [pscustomobject]@{ProcessId=101;ParentProcessId=100;CreationDate=$origin.AddSeconds(2);Name='msedgewebview2.exe'}
    [pscustomobject]@{ProcessId=102;ParentProcessId=100;CreationDate=$origin.AddSeconds(-2);Name='stale.exe'}
    [pscustomobject]@{ProcessId=103;ParentProcessId=999;CreationDate=$origin.AddSeconds(3);Name='unrelated.exe'}
  )
  $tree=@(Get-Descendants $fixture $fixture[0])
  if ($tree.Count -ne 2 -or $tree[0].ProcessId -ne 100 -or $tree[1].ProcessId -ne 101) {
    throw 'SELFTEST_FAILED: lineage must exclude stale-parent and unrelated PIDs'
  }
  $previous=[pscustomobject]@{cpuLifetimeByIdentity=@{'100/a'=1.0;'101/b'=2.0}}
  $current=[pscustomobject]@{cpuLifetimeByIdentity=@{'100/a'=2.0;'101/b'=3.0;'101/c'=99.0}}
  $delta=Get-DeltaCpu $current $previous 1.0 4
  if ($delta.normalizedCpuPct -ne 50 -or $delta.matchedProcesses -ne 2 -or $delta.newProcessesExcluded -ne 1) {
    throw 'SELFTEST_FAILED: exact-identity CPU delta and new-process exclusion'
  }
  if ((Percentile @(1,2,3,4,5) 0.95) -ne 5 -or $null -ne (Percentile @() 0.50)) {
    throw 'SELFTEST_FAILED: nearest-rank quantile'
  }
  $testSamples=@(
    [pscustomobject]@{task=[pscustomobject]@{normalizedCpuPct=$null;privateMiB=20;workingSetMiB=30;processCount=2;rejectedProcesses=0}}
    [pscustomobject]@{task=[pscustomobject]@{normalizedCpuPct=50;privateMiB=21;workingSetMiB=31;processCount=2;rejectedProcesses=1}}
  )
  $summary=Get-Summary $testSamples 'task'
  if ($summary.sampleCount -ne 2 -or $summary.cpuIntervals -ne 1 -or $summary.privateP95MiB -ne 21 -or $summary.rejectedProcessObservations -ne 1) {
    throw 'SELFTEST_FAILED: statistics, startup null and rejected process count'
  }
  [pscustomobject]@{schema='task-footprint-selftest-v1';passed=$true;checks=4} | ConvertTo-Json -Compress
  exit 0
}
$initial=Get-Inventory
$candidates=@($initial | Where-Object { $_.Name -ieq 'task.exe' -and ($TaskPid -eq 0 -or [uint32]$_.ProcessId -eq $TaskPid) })
if ($candidates.Count -ne 1) {
  throw "Expected one Task process (found $($candidates.Count)); pass -TaskPid to disambiguate."
}
$taskRoot=$candidates[0]
$taskBirth=Get-Birth $taskRoot
if (-not $taskBirth) {throw 'Task process creation time unavailable'}
$taskmgrCandidates=@($initial | Where-Object { $_.Name -ieq 'Taskmgr.exe' })
$taskmgrRoot=$null
$taskmgrBirth=''
if ($taskmgrCandidates.Count -eq 1) {
  $taskmgrRoot=$taskmgrCandidates[0]
  $taskmgrBirth=Get-Birth $taskmgrRoot
}
$cores=[Environment]::ProcessorCount
$clock=[Diagnostics.Stopwatch]::StartNew()
$auditCpuAtStart=[double](Get-Process -Id $PID).CPU
$records=[System.Collections.ArrayList]::new()
$prevTask=$null
$prevTaskmgr=$null
$lastAt=$null
for ($i=0;$i -lt $Samples;$i++) {
  if ($i -gt 0) {Start-Sleep -Milliseconds $IntervalMs}
  $started=$clock.Elapsed.TotalSeconds
  $inventory=Get-Inventory
  $at=$clock.Elapsed.TotalSeconds
  $elapsed=if ($null -eq $lastAt) {0.0} else {$at-$lastAt}
  $task=Get-Reading $inventory $taskRoot $taskBirth
  $mgr=$null
  if ($null -ne $taskmgrRoot) {
    try {
      $mgr=Get-Reading $inventory $taskmgrRoot $taskmgrBirth
    } catch {
      $taskmgrRoot=$null
      $prevTaskmgr=$null
    }
  }
  $taskCpu=Get-DeltaCpu $task $prevTask $elapsed $cores
  $mgrCpu=if($null -ne $mgr){Get-DeltaCpu $mgr $prevTaskmgr $elapsed $cores}else{$null}
  $reading=[pscustomobject][ordered]@{
    index=$i
    timestampUtc=[DateTime]::UtcNow.ToString('o')
    elapsedSeconds=[math]::Round($elapsed,3)
    inventoryCostMs=[math]::Round(1000*($at-$started),2)
    task=[pscustomobject][ordered]@{
      normalizedCpuPct=if($null -eq $taskCpu){$null}else{$taskCpu.normalizedCpuPct}
      matchedCpuProcesses=if($null -eq $taskCpu){0}else{$taskCpu.matchedProcesses}
      newCpuProcessesExcluded=if($null -eq $taskCpu){0}else{$taskCpu.newProcessesExcluded}
      privateMiB=$task.privateMiB
      workingSetMiB=$task.workingSetMiB
      processCount=$task.processCount
      rejectedProcesses=$task.rejectedProcesses
      windowMinimized=$task.windowMinimized
    }
    taskManager=if($null -eq $mgr){$null}else{
      [pscustomobject][ordered]@{
        normalizedCpuPct=if($null -eq $mgrCpu){$null}else{$mgrCpu.normalizedCpuPct}
        matchedCpuProcesses=if($null -eq $mgrCpu){0}else{$mgrCpu.matchedProcesses}
        newCpuProcessesExcluded=if($null -eq $mgrCpu){0}else{$mgrCpu.newProcessesExcluded}
        privateMiB=$mgr.privateMiB
        workingSetMiB=$mgr.workingSetMiB
        processCount=$mgr.processCount
        rejectedProcesses=$mgr.rejectedProcesses
        windowMinimized=$mgr.windowMinimized
      }
    }
  }
  [void]$records.Add($reading)
  $prevTask=$task
  $prevTaskmgr=$mgr
  $lastAt=$at
}
$inventoryP95Ms=Percentile @($records | ForEach-Object { $_.inventoryCostMs }) 0.95
$auditCpuSeconds=[math]::Max(0,([double](Get-Process -Id $PID).CPU-$auditCpuAtStart))
$auditCpuPct=if($clock.Elapsed.TotalSeconds -gt 0){[math]::Round(100*$auditCpuSeconds/($clock.Elapsed.TotalSeconds*$cores),4)}else{0}
$warnings=@(
  'Nonintrusive, observational developer-session measurements; controls, activity and window visibility may differ.'
  'CPU is machine-normalized lifetime CPU-time delta, not Task Manager Processor Utility.'
  'Descendant working sets overlap in shared pages. Private bytes and working sets have different semantics.'
  'New/vanished processes lack complete CPU intervals; no CPU value is extrapolated.'
  'CIM inventory and PowerShell probe consume CPU; treat close comparisons as inconclusive.'
)
if($inventoryP95Ms -gt ($IntervalMs*0.20)){
  $warnings+= 'HIGH_OBSERVER_COST: CIM collection exceeds 20% of the requested interval; use a longer interval or a lower-level profiler for low-overhead confirmation.'
}
$report=[ordered]@{
  schema='task-footprint-audit-v1'
  dateUtc=[datetime]::UtcNow.ToString('o')
  taskPid=[int64]$taskRoot.ProcessId
  taskCreationUtc=$taskBirth
  taskManagerPid=if($null -eq $taskmgrCandidates -or $taskmgrCandidates.Count -ne 1){$null}else{[int64]$taskmgrCandidates[0].ProcessId}
  logicalProcessors=$cores
  intervalRequestedMs=$IntervalMs
  samplesRequested=$Samples
  warnings=$warnings
  observerCpuMachineNormalizedPct=$auditCpuPct
  observerCpuSeconds=[math]::Round($auditCpuSeconds,4)
  task=Get-Summary $records 'task'
  taskManager=Get-Summary $records 'taskManager'
  inventoryP95Ms=$inventoryP95Ms
  records=@($records)
}
$json=ConvertTo-Json -InputObject $report -Depth 10
if ($OutputPath) {
  $resolved=[IO.Path]::GetFullPath($OutputPath)
  $directory=[IO.Path]::GetDirectoryName($resolved)
  if(-not [IO.Directory]::Exists($directory)){throw "Output directory does not exist: $directory"}
  [IO.File]::WriteAllText($resolved,$json,[Text.UTF8Encoding]::new($false))
}
Write-Output $json
