#Requires -Version 5.1
<#
.SYNOPSIS
  Low-overhead, read-only Win32 Task/Taskmgr process-family CPU and memory audit.
.DESCRIPTION
  Uses Toolhelp32 + GetProcessTimes + GetProcessMemoryInfo, not CIM/WMI.
  Exact PID+FILETIME birth identity guards against silent PID reuse.
  Readings cover current descendants; orphaned/reparented child processes are not included.
  Does not launch, close, foreground, minimize, or change any target process.
  This is not a synchronized CPU Utility or equivalent-load comparison.
.EXAMPLE
  powershell -NoProfile -NonInteractive -File scripts/audit-task-footprint-native.ps1 -Samples 20 -IntervalMs 2000 -OutputPath W:\Temp\task-native-footprint.json
#>
[CmdletBinding()]
param(
  [uint32]$TaskPid=0,
  [ValidateRange(4,180)][int]$Samples=12,
  [ValidateRange(500,10000)][int]$IntervalMs=1500,
  [string]$OutputPath='',
  [switch]$SelfTest
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
Add-Type -Path (Join-Path $PSScriptRoot 'task-footprint-native.cs') -ErrorAction Stop

function Percentile($values,[double]$fraction) {
  $v=@($values | Where-Object { $null -ne $_ } | Sort-Object)
  if($v.Count -eq 0){return $null}
  return [double]$v[[math]::Max(0,([int][math]::Ceiling($v.Count*$fraction)-1))]
}
function Summary($records,[string]$name) {
  $valid=@($records | Where-Object { $null -ne $_.$name })
  if(!$valid.Count){return $null}
  return [ordered]@{
    samples=$valid.Count
    cpuIntervals=@($valid | Where-Object { $null -ne $_.$name.normalizedCpuPct }).Count
    normalizedCpuP50Pct=Percentile @($valid | ForEach-Object { $_.$name.normalizedCpuPct }) 0.5
    normalizedCpuP95Pct=Percentile @($valid | ForEach-Object { $_.$name.normalizedCpuPct }) 0.95
    privateP50MiB=Percentile @($valid | ForEach-Object { $_.$name.privateMiB }) 0.5
    privateP95MiB=Percentile @($valid | ForEach-Object { $_.$name.privateMiB }) 0.95
    workingSetP50MiB=Percentile @($valid | ForEach-Object { $_.$name.workingSetMiB }) 0.5
    workingSetP95MiB=Percentile @($valid | ForEach-Object { $_.$name.workingSetMiB }) 0.95
    processCountP95=Percentile @($valid | ForEach-Object { $_.$name.processCount }) 0.95
    rejectedObservations=(@($valid | ForEach-Object { $_.$name.rejected } | Measure-Object -Sum)[0]).Sum
  }
}
if($SelfTest) {
  $before=[System.Collections.Generic.Dictionary[string,long]]::new()
  $after=[System.Collections.Generic.Dictionary[string,long]]::new()
  $before.Add('42/100',10000000L)
  $after.Add('42/100',20000000L)
  $after.Add('42/200',90000000L)
  $percent=[TaskNativeFootprint]::CpuPercent($after,$before,1.0,4)
  if([math]::Abs($percent-25.0) -gt 0.00001){throw "SELFTEST_FAILED: CPU normalization/PID reuse ($percent)"}
  if(-not [double]::IsNaN([TaskNativeFootprint]::CpuPercent($after,$before,0.0,4))){
    throw 'SELFTEST_FAILED: nonpositive interval rejected'
  }
  if((Percentile @(1,2,3,4,5) .95) -ne 5){throw 'SELFTEST_FAILED: quantiles'}
  if([TaskNativeFootprint]::ValidDescendant(99L,100L) -or -not [TaskNativeFootprint]::ValidDescendant(101L,100L)){
    throw 'SELFTEST_FAILED: stale parent ancestry'
  }
  $self=Get-Process -Id $PID
  $live=[TaskNativeFootprint]::Capture([uint32]$PID,0)
  if($live.Task.ProcessCount -lt 1 -or $live.Task.RootBirthTicks -ne $self.StartTime.ToUniversalTime().ToFileTimeUtc() -or $live.Task.PrivateBytes -le 0 -or $live.Task.Members.Count -ne $live.Task.ProcessCount -or $live.Task.Members[0].Pid -ne $PID){
    throw 'SELFTEST_FAILED: read-only live Win32 capture and birth identity'
  }
  $self.Dispose()
  Write-Output 'PASS native footprint checks: CPU identity/normalization, invalid interval, quantiles, ancestry, live Win32 process identity'
  return
}
if($TaskPid -eq 0) {
  $found=@(Get-Process -Name task -ErrorAction SilentlyContinue)
  if($found.Count -ne 1){throw "Expected exactly one Task root, found $($found.Count). Pass -TaskPid explicitly."}
  $TaskPid=[uint32]$found[0].Id
}
$managerFound=@(Get-Process -Name Taskmgr -ErrorAction SilentlyContinue)
if($managerFound.Count -gt 1){throw 'Multiple Task Manager roots: resolve independently before comparing.'}
[uint32]$managerPid=if($managerFound.Count -eq 1){[uint32]$managerFound[0].Id}else{0}
$taskProcess=Get-Process -Id $TaskPid -ErrorAction Stop
if($taskProcess.ProcessName -ine 'task'){throw "TaskPid $TaskPid is $($taskProcess.ProcessName), not task.exe"}
$taskBirth=$taskProcess.StartTime.ToUniversalTime()
$taskMinimized=$null
$mgrMinimized=$null
Add-Type -TypeDefinition @'
using System; using System.Runtime.InteropServices;
public static class TaskNativeWindowState {
  [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hWnd);
}
'@ -ErrorAction Stop
if($taskProcess.MainWindowHandle -ne [IntPtr]::Zero){
  $taskMinimized=[TaskNativeWindowState]::IsIconic($taskProcess.MainWindowHandle)
}
if($managerPid -ne 0 -and $managerFound[0].MainWindowHandle -ne [IntPtr]::Zero){
  $mgrMinimized=[TaskNativeWindowState]::IsIconic($managerFound[0].MainWindowHandle)
}
$logical=[Environment]::ProcessorCount
$records=[System.Collections.Generic.List[object]]::new()
$prior=$null
$rootFiletime=$null
$managerFiletime=$null
$lastBreakdown=@()
$probe=Get-Process -Id $PID
$probeStartCpu=[double]$probe.CPU
$start=[Diagnostics.Stopwatch]::GetTimestamp()
try {
  for($i=0;$i -lt $Samples;$i++) {
    if($i -gt 0){Start-Sleep -Milliseconds $IntervalMs}
    $snap=[TaskNativeFootprint]::Capture($TaskPid,$managerPid)
    if($null -eq $rootFiletime){
      if($snap.Task.RootBirthTicks -ne $taskBirth.ToFileTimeUtc()){throw "ROOT_IDENTITY_LOST: PID changed before first native sample"}
      $rootFiletime=$snap.Task.RootBirthTicks
    }
    if($snap.Task.RootBirthTicks -ne $rootFiletime){throw "ROOT_IDENTITY_LOST: Task process identity changed"}
    if($managerPid -ne 0) {
      if($null -eq $managerFiletime){
        if($snap.Manager.RootBirthTicks -ne $managerFound[0].StartTime.ToUniversalTime().ToFileTimeUtc()){throw "MANAGER_IDENTITY_LOST: changed before first sample"}
        $managerFiletime=$snap.Manager.RootBirthTicks
      }
      if($snap.Manager.RootBirthTicks -ne $managerFiletime){throw 'MANAGER_IDENTITY_LOST'}
    }
    $elapsed=if($null -eq $prior){$null}else{($snap.ClockTicks-$prior.ClockTicks)/[double][Diagnostics.Stopwatch]::Frequency}
    $taskCpu=if($null -eq $prior){$null}else{[math]::Round([TaskNativeFootprint]::CpuPercent($snap.Task.Cpu100ns,$prior.Task.Cpu100ns,$elapsed,$logical),4)}
    $mgrCpu=if($null -eq $prior -or $managerPid -eq 0){$null}else{[math]::Round([TaskNativeFootprint]::CpuPercent($snap.Manager.Cpu100ns,$prior.Manager.Cpu100ns,$elapsed,$logical),4)}
    $task=[pscustomobject]@{
      normalizedCpuPct=$taskCpu
      privateMiB=[math]::Round($snap.Task.PrivateBytes/1MB,2)
      workingSetMiB=[math]::Round($snap.Task.WorkingSetBytes/1MB,2)
      processCount=$snap.Task.ProcessCount
      rejected=$snap.Task.Rejected
    }
    $manager=if($managerPid -eq 0){$null}else{[pscustomobject]@{
      normalizedCpuPct=$mgrCpu
      privateMiB=[math]::Round($snap.Manager.PrivateBytes/1MB,2)
      workingSetMiB=[math]::Round($snap.Manager.WorkingSetBytes/1MB,2)
      processCount=$snap.Manager.ProcessCount
      rejected=$snap.Manager.Rejected
    }}
    $records.Add([pscustomobject]@{
      index=$i
      timestampUtc=$snap.TimestampUtc.ToString('o')
      elapsedSeconds=if($null -eq $elapsed){$null}else{[math]::Round($elapsed,4)}
      nativeCollectionMs=[math]::Round($snap.EnumerationMs,3)
      task=$task
      taskManager=$manager
    })
    # Last-interval attribution; no process control and no guessed CPU for newcomers.
    $lastBreakdown=@($snap.Task.Members | ForEach-Object {
      $m=$_
      $key="$($m.Pid)/$($m.BirthTicks)"
      $memberCpu=$null
      if($null -ne $prior -and $elapsed -gt 0 -and $prior.Task.Cpu100ns.ContainsKey($key)){
        $delta100ns=$m.Cpu100ns - [long]$prior.Task.Cpu100ns[$key]
        if($delta100ns -ge 0){$memberCpu=[math]::Round(100*$delta100ns/(10000000.0*$elapsed*$logical),4)}
      }
      [pscustomobject]@{
        pid=$m.Pid
        parentPid=$m.ParentPid
        image=$m.Image
        birthFiletime=$m.BirthTicks
        normalizedCpuPct=$memberCpu
        privateMiB=[math]::Round($m.PrivateBytes/1MB,2)
        workingSetMiB=[math]::Round($m.WorkingSetBytes/1MB,2)
      }
    } | Sort-Object -Property privateMiB -Descending)
    $prior=$snap
  }
} finally {$probe.Dispose();$taskProcess.Dispose()}
$runSeconds=([Diagnostics.Stopwatch]::GetTimestamp()-$start)/[double][Diagnostics.Stopwatch]::Frequency
$probeNow=Get-Process -Id $PID
$probeCpu=[double]$probeNow.CPU-$probeStartCpu
$probeNow.Dispose()
$inventory=@($records | ForEach-Object { $_.nativeCollectionMs })
$result=[ordered]@{
  schema='task-footprint-native-v1'
  dateUtc=[DateTime]::UtcNow.ToString('o')
  taskPid=$TaskPid
  taskCreationUtc=$taskBirth.ToString('o')
  taskManagerPid=$managerPid
  taskWindowMinimizedAtStart=$taskMinimized
  taskManagerMinimizedAtStart=$mgrMinimized
  logicalProcessors=$logical
  requestedIntervalMs=$IntervalMs
  totalWallSeconds=[math]::Round($runSeconds,3)
  observerCpuSeconds=[math]::Round($probeCpu,4)
  observerCpuMachineNormalizedPct=[math]::Round(100*$probeCpu/($runSeconds*$logical),4)
  nativeCollectionP50Ms=Percentile $inventory 0.5
  nativeCollectionP95Ms=Percentile $inventory 0.95
  actualIntervalP50Seconds=Percentile @($records | ForEach-Object {$_.elapsedSeconds}) 0.5
  task=Summary $records 'task'
  taskManager=Summary $records 'taskManager'
  taskProcessBreakdownLast=$lastBreakdown
  warnings=@(
    'Observational development-session comparison; workload/window states are not equivalent.',
    'CPU is normalized elapsed process time, NOT Processor Utility or Task Manager display parity.',
    'Working sets double-count shared pages; private bytes and working sets differ.',
    'Only live descendants are counted; orphaned/reparented WebView2 processes may be missed.',
    'Per-process CPU attribution reflects the last valid interval; newly started processes have null CPU.',
    'Measurement overhead includes PowerShell execution; native collection timings exclude script serialization.'
  )
  records=$records.ToArray()
}
$json=$result|ConvertTo-Json -Depth 8
if($OutputPath){
  $target=[IO.Path]::GetFullPath($OutputPath)
  $dir=[IO.Path]::GetDirectoryName($target)
  if(!$dir -or !(Test-Path $dir)){throw "Output directory does not exist: $dir"}
  [IO.File]::WriteAllText($target,$json,[Text.UTF8Encoding]::new($false))
}
# Emit concise JSON summary. The optional saved file contains full interval records.
$result.Remove('records')
$result|ConvertTo-Json -Depth 8
