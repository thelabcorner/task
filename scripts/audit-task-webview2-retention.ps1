#Requires -Version 5.1
<#
.SYNOPSIS
  Read-only WebView2 memory retention evidence for the currently running Task process.
.DESCRIPTION
  Uses the existing Win32 TaskNativeFootprint sampler. No registry, process, GUI,
  or application mutations. CIM is used only before/after the sampling interval
  for process role discovery, never on the timing-sensitive sample path.
  Process identities are serialized as decimal strings to avoid JSON's 53-bit
  integer limit for Windows FILETIME.
#>
[CmdletBinding()]
param(
  [uint32]$TaskPid=0,
  [ValidateRange(8,360)][int]$Samples=24,
  [ValidateRange(500,10000)][int]$IntervalMs=1500,
  [string]$OutputPath='',
  [switch]$SelfTest
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest

function Get-Role([string]$image,[string]$commandLine) {
  if($image -ieq 'task.exe'){return 'native-host'}
  if($image -ine 'msedgewebview2.exe'){return 'other'}
  if([string]::IsNullOrWhiteSpace($commandLine)){return 'unknown-webview2'}
  $match=[regex]::Match($commandLine,'(?:^|\s)--type=(?:"([^"]+)"|([^\s]+))','IgnoreCase')
  if(-not $match.Success){return 'browser'}
  $kind=if($match.Groups[1].Success){$match.Groups[1].Value}else{$match.Groups[2].Value}
  switch($kind.ToLowerInvariant()) {
    'renderer' {return 'renderer'}
    'gpu-process' {return 'gpu'}
    'utility' {return 'utility'}
    'crashpad-handler' {return 'crashpad'}
    default {return 'other-webview2'}
  }
}

# Win32_Process.CreationDate is quantized to microseconds, whereas
# GetProcessTimes/Get-Process can retain 100-ns FILETIME increments.
# Use native birth for identity, checking CIM's quantization explicitly.
function Test-CimBirth([long]$cimTicks,[long]$nativeTicks) {
  return $cimTicks -le $nativeTicks -and ($nativeTicks-$cimTicks) -lt 10
}

if($SelfTest) {
  $examples=@(
    @('task.exe','','native-host'),
    @('msedgewebview2.exe','msedgewebview2.exe --type=renderer --foo','renderer'),
    @('msedgewebview2.exe','msedgewebview2.exe --type="gpu-process"','gpu'),
    @('msedgewebview2.exe','msedgewebview2.exe --type=utility','utility'),
    @('msedgewebview2.exe','msedgewebview2.exe --type=crashpad-handler','crashpad'),
    @('msedgewebview2.exe','msedgewebview2.exe --no-sandbox','browser'),
    @('msedgewebview2.exe','','unknown-webview2')
  )
  foreach($ex in $examples){ if((Get-Role $ex[0] $ex[1]) -cne $ex[2]){throw "ROLE_CLASSIFICATION_FAILED $($ex[2])"} }
  if(-not (Test-CimBirth 100 109) -or (Test-CimBirth 100 110) -or (Test-CimBirth 101 100)){
    throw 'CIM_BIRTH_PRECISION_FAILED'
  }
  Write-Output 'PASS WebView2 role classification: 7 cases; microsecond birth guard'
  return
}

Add-Type -Path (Join-Path $PSScriptRoot 'task-footprint-native.cs') -ErrorAction Stop
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TaskRetentionWindowState {
  [DllImport("user32.dll")] [return: MarshalAs(UnmanagedType.Bool)]
  public static extern bool IsIconic(IntPtr hwnd);
}
'@ -ErrorAction Stop

# Role discovery is explicitly outside the timed sampling window.
$roles=[System.Collections.Generic.Dictionary[string,string]]::new()
$discoveryErrors=[System.Collections.Generic.List[string]]::new()
function Discover-Roles {
  try {
    $rows=@(Get-CimInstance Win32_Process -Filter "Name = 'msedgewebview2.exe'" -ErrorAction Stop)
    foreach($p in $rows){
      if($null -eq $p.CreationDate){continue}
      try {
        $live=Get-Process -Id ([int]$p.ProcessId) -ErrorAction Stop
        try {$nativeBirth=[long]$live.StartTime.ToUniversalTime().ToFileTimeUtc()}
        finally {$live.Dispose()}
        $cimBirth=[long]$p.CreationDate.ToUniversalTime().ToFileTimeUtc()
        if(-not (Test-CimBirth $cimBirth $nativeBirth)){continue}
        $key=([string]$p.ProcessId)+'/'+$nativeBirth.ToString([Globalization.CultureInfo]::InvariantCulture)
        $roles[$key]=Get-Role 'msedgewebview2.exe' ([string]$p.CommandLine)
      } catch {
        # The process may exit between CIM enumeration and native identity check.
        continue
      }
    }
  } catch {
    $discoveryErrors.Add('CIM role metadata unavailable; unknown-webview2 roles will remain unclassified')
  }
}
Discover-Roles

if($TaskPid -eq 0){
  $found=@(Get-Process -Name task -ErrorAction SilentlyContinue)
  if($found.Count -ne 1){throw "Expected one Task.exe, found $($found.Count); supply -TaskPid."}
  $TaskPid=[uint32]$found[0].Id
}
$rootProcess=Get-Process -Id $TaskPid -ErrorAction Stop
if($rootProcess.ProcessName -ine 'task'){throw 'Specified process is not Task.exe'}
$rootBirthUtc=$rootProcess.StartTime.ToUniversalTime()
$birthString=$rootBirthUtc.ToFileTimeUtc().ToString([Globalization.CultureInfo]::InvariantCulture)
$uptimeAtStartSeconds=[math]::Max(0,[math]::Round(([DateTime]::UtcNow-$rootBirthUtc).TotalSeconds,3))
$windowMinimized=$null
if($rootProcess.MainWindowHandle -ne [IntPtr]::Zero){
  $windowMinimized=[TaskRetentionWindowState]::IsIconic($rootProcess.MainWindowHandle)
}
$rootProcess.Dispose()

$rows=[System.Collections.Generic.List[object]]::new()
$frequency=[double][Diagnostics.Stopwatch]::Frequency
$started=[Diagnostics.Stopwatch]::GetTimestamp()
$abortReason=$null
try {
  for($i=0;$i -lt $Samples;$i++){
    # Absolute cadence, rather than interval+collection latency drift.
    $target=$started + [long][math]::Round($i*$IntervalMs*$frequency/1000)
    $remaining=($target-[Diagnostics.Stopwatch]::GetTimestamp())*1000/$frequency
    if($remaining -gt 1){Start-Sleep -Milliseconds ([int][math]::Floor($remaining))}
    $snapshot=[TaskNativeFootprint]::Capture($TaskPid,0)
    $observedBirth=$snapshot.Task.RootBirthTicks.ToString([Globalization.CultureInfo]::InvariantCulture)
    if($observedBirth -cne $birthString){throw 'ROOT_IDENTITY_LOST: Task PID or creation time changed'}
    $members=@($snapshot.Task.Members | ForEach-Object {
      [pscustomobject]@{
        pid=[uint32]$_.Pid
        parentPid=[uint32]$_.ParentPid
        birthFiletime=$_.BirthTicks.ToString([Globalization.CultureInfo]::InvariantCulture)
        image=[string]$_.Image
        privateMiB=[math]::Round($_.PrivateBytes/1MB,4)
        workingSetMiB=[math]::Round($_.WorkingSetBytes/1MB,4)
      }
    })
    $rows.Add([pscustomobject]@{
      index=$i
      elapsedSeconds=[math]::Round(($snapshot.ClockTicks-$started)/$frequency,4)
      timestampUtc=$snapshot.TimestampUtc.ToString('o')
      enumerationMs=[math]::Round($snapshot.EnumerationMs,3)
      processCount=$snapshot.Task.ProcessCount
      rejected=$snapshot.Task.Rejected
      totalPrivateMiB=[math]::Round($snapshot.Task.PrivateBytes/1MB,4)
      totalWorkingSetMiB=[math]::Round($snapshot.Task.WorkingSetBytes/1MB,4)
      members=$members
    })
  }
} catch {
  # Preserve accepted samples, never certify a restarted process sequence.
  $abortReason=$_.Exception.Message
}
Discover-Roles

$roleRecords=[System.Collections.Generic.List[object]]::new()
$seen=[System.Collections.Generic.HashSet[string]]::new()
foreach($sample in $rows){
  foreach($member in $sample.members){
    $key=([string]$member.pid)+'/'+$member.birthFiletime
    if(-not $seen.Add($key)){continue}
    $role=if($member.image -ieq 'task.exe'){'native-host'}elseif($roles.ContainsKey($key)){$roles[$key]}elseif($member.image -ieq 'msedgewebview2.exe'){'unknown-webview2'}else{'other'}
    $roleRecords.Add([pscustomobject]@{
      pid=$member.pid
      birthFiletime=$member.birthFiletime
      image=$member.image
      role=$role
    })
  }
}
$result=[ordered]@{
  schema='task-webview2-retention-v1'
  taskPid=$TaskPid
  taskBirthFiletime=$birthString
  startedUtc=if($rows.Count){$rows[0].timestampUtc}else{[DateTime]::UtcNow.ToString('o')}
  rootUptimeAtStartSeconds=$uptimeAtStartSeconds
  windowMinimizedAtStart=$windowMinimized
  requestedIntervalMs=$IntervalMs
  sampleCount=$rows.Count
  requestedSamples=$Samples
  completed=($null -eq $abortReason -and $rows.Count -eq $Samples)
  abortReason=$abortReason
  processRoles=$roleRecords.ToArray()
  discoveryWarnings=$discoveryErrors.ToArray()
  samples=$rows.ToArray()
}
$json=$result | ConvertTo-Json -Depth 8
if($OutputPath){
  $target=[IO.Path]::GetFullPath($OutputPath)
  $folder=[IO.Path]::GetDirectoryName($target)
  if(!(Test-Path $folder)){throw "Output parent directory does not exist: $folder"}
  [IO.File]::WriteAllText($target,$json,[Text.UTF8Encoding]::new($false))
  Write-Output ("Evidence: "+$target)
} else {
  Write-Output $json
}
if($null -ne $abortReason) {
  throw "ACQUISITION_INCOMPLETE: $($rows.Count)/$Samples samples preserved. $abortReason"
}
