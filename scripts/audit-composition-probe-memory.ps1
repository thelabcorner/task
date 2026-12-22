#Requires -Version 5.1
<#
.SYNOPSIS
  Read-only, exact-generation memory/CPU census of an isolated TASK
  composition diagnostic probe and its currently verified descendants.
.DESCRIPTION
  Uses the existing TaskNativeFootprint native Win32 sampler. Parent/child
  associations are birth-checked; missing, recycled, denied and orphaned
  processes cannot be included as measured. CIM is only used for role
  discovery outside the sampling loop. No production app/profile, registry,
  ETW or process controls are touched. Optional GPU counters only run with
  -GpuMemoryCounters; they are WDDM per-process allocation counters, not
  physical VRAM-residency proof. GPU-process private bytes are NOT VRAM.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][ValidateRange(1,4294967295)][uint32]$ProbePid,
  [Parameter(Mandatory=$true)][string]$ExpectedPath,
  [Parameter(Mandatory=$true)][datetime]$LaunchedAfterUtc,
  [ValidateRange(8,360)][int]$Samples=72,
  [ValidateRange(500,10000)][int]$IntervalMs=1000,
  [Parameter(Mandatory=$true)][string]$OutputPath,
  [switch]$GpuMemoryCounters,
  [switch]$GpuEngineCounters,
  [switch]$SelfTest
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest

function Resolve-Role([string]$image,[string]$commandLine) {
  if($image -ieq 'task-composition-probe.exe'){return 'diagnostic-host'}
  if($image -ine 'msedgewebview2.exe'){return 'other-descendant'}
  if([string]::IsNullOrWhiteSpace($commandLine)){return 'unknown-webview2'}
  $match=[regex]::Match($commandLine,'(?:^|\s)--type=(?:"([^"]+)"|([^\s]+))','IgnoreCase')
  if(-not $match.Success){return 'browser'}
  $kind=if($match.Groups[1].Success){$match.Groups[1].Value}else{$match.Groups[2].Value}
  switch($kind.ToLowerInvariant()){
    'renderer' {return 'renderer'}
    'gpu-process' {return 'gpu-process'}
    'utility' {return 'utility'}
    'crashpad-handler' {return 'crashpad'}
    default {return 'other-webview2'}
  }
}
function Test-Birth([long]$cim,[long]$native) {
  return $cim -le $native -and ($native-$cim) -lt 10
}
function Parse-GpuCounter([string]$path,[double]$value) {
  # Perflib names include a *PID only*, not a process creation time.
  # Callers MUST independently requalify that PID against native FILETIME.
  $pattern='\\gpu process memory\(pid_(?<pid>\d+)_luid_(?<luid>0x[0-9a-f]+_0x[0-9a-f]+)_phys_(?<phys>\d+)\)\\(?<metric>dedicated usage|shared usage)$'
  $match=[regex]::Match($path,$pattern,[Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if(-not $match.Success -or [double]::IsNaN($value) -or
     [double]::IsInfinity($value) -or $value -lt 0 -or
     $value -ge 9007199254740992 -or [math]::Floor($value) -ne $value){return $null}
  try {
    $pidValue=[uint32]::Parse($match.Groups['pid'].Value)
    $physValue=[uint32]::Parse($match.Groups['phys'].Value)
    if($pidValue -eq 0){return $null}
    return [pscustomobject]@{
      pid=$pidValue
      adapterLuid=$match.Groups['luid'].Value.ToLowerInvariant()
      physicalIndex=$physValue
      kind=if($match.Groups['metric'].Value -ieq 'dedicated usage'){'dedicatedBytes'}else{'sharedBytes'}
      bytes=[long]$value
    }
  }catch{return $null}
}
function Capture-ScopedGpuMemory($members) {
  # Explicitly opt-in, diagnostic-only. Run no more than once every two
  # seconds. Never serialize unrelated machine GPU process counters.
  $captured=Get-Counter -Counter '\GPU Process Memory(*)\Dedicated Usage',
    '\GPU Process Memory(*)\Shared Usage' -ErrorAction Stop
  $byPid=@{}
  foreach($member in $members){$byPid[[string]$member.pid]=$member}
  $verified=@{}
  $cells=@{}
  $unqualified=0
  foreach($counter in $captured.CounterSamples){
    $parsed=Parse-GpuCounter ([string]$counter.Path) ([double]$counter.CookedValue)
    if($null -eq $parsed){continue}
    $key=[string]$parsed.pid
    if(-not $byPid.ContainsKey($key)){continue}
    $member=$byPid[$key]
    if(-not $verified.ContainsKey($key)){
      $ok=$false
      $proc=$null
      try{
        $proc=Get-Process -Id $parsed.pid -ErrorAction Stop
        $liveBirth=[long]$proc.StartTime.ToUniversalTime().ToFileTimeUtc()
        $ok=Test-Birth $liveBirth ([long]$member.birthFiletime)
      }catch{}finally{if($null -ne $proc){$proc.Dispose()}}
      $verified[$key]=$ok
    }
    if(-not $verified[$key]){$unqualified++;continue}
    $id=$key+'/'+$member.birthFiletime+'/'+$parsed.adapterLuid+'/'+$parsed.physicalIndex
    if(-not $cells.ContainsKey($id)){
      $cells[$id]=[ordered]@{
        pid=$parsed.pid;birthFiletime=$member.birthFiletime
        adapterLuid=$parsed.adapterLuid;physicalIndex=$parsed.physicalIndex
        dedicatedBytes=$null;sharedBytes=$null;duplicateCounters=0
      }
    }
    $cell=$cells[$id]
    if($null -ne $cell[$parsed.kind]){$cell['duplicateCounters']++;continue}
    $cell[$parsed.kind]=$parsed.bytes
  }
  $complete=[Collections.Generic.List[object]]::new()
  $partial=0
  foreach($cell in $cells.Values){
    if($null -eq $cell['dedicatedBytes'] -or $null -eq $cell['sharedBytes'] -or
       $cell['duplicateCounters'] -gt 0){$partial++;continue}
    $complete.Add([pscustomobject]$cell)
  }
  return [pscustomobject]@{
    timestampUtc=$captured.Timestamp.ToUniversalTime().ToString('o')
    state=if($complete.Count -gt 0){'measured'}else{'no-qualified-family-counters'}
    cells=$complete.ToArray()
    incompleteCells=$partial
    unqualifiedCounters=$unqualified
  }
}

function Parse-GpuEngineCounter([string]$path,[double]$value) {
  # Perflib GPU Engine instance PIDs are NOT creation-qualified. A live
  # GetProcessTimes FILETIME check is mandatory before retaining any cell.
  # Every engine is a separate scheduling unit: percent values do NOT add
  # to one whole-adapter or whole-process utilization percentage.
  $pattern='\\gpu engine\(pid_(?<pid>\d+)_luid_(?<luid>0x[0-9a-f]+_0x[0-9a-f]+)_phys_(?<phys>\d+)_eng_(?<engine>\d+)_engtype_(?<engineType>[a-z0-9_-]+)\)\\utilization percentage$'
  $match=[regex]::Match($path,$pattern,[Text.RegularExpressions.RegexOptions]::IgnoreCase)
  if(-not $match.Success -or [double]::IsNaN($value) -or
     [double]::IsInfinity($value) -or $value -lt 0 -or $value -gt 100){return $null}
  try{
    $pidValue=[uint32]::Parse($match.Groups['pid'].Value)
    $physical=[uint32]::Parse($match.Groups['phys'].Value)
    $engine=[uint32]::Parse($match.Groups['engine'].Value)
    if($pidValue -eq 0){return $null}
    return [pscustomobject]@{
      pid=$pidValue
      adapterLuid=$match.Groups['luid'].Value.ToLowerInvariant()
      physicalIndex=$physical
      engineIndex=$engine
      engineType=$match.Groups['engineType'].Value.ToLowerInvariant()
      utilizationPct=[math]::Round($value,6)
    }
  }catch{return $null}
}
function Capture-ScopedGpuEngine($members) {
  # Optional, read-only, at most once per four normal observer ticks.
  # Only test-owned exact-generation descendant instances are serialized.
  $byPid=@{}
  foreach($member in $members){$byPid[[string]$member.pid]=$member}
  # Enumerating counter *paths* costs less than collecting every machine
  # GPU engine sample. Query only this verified diagnostic family: in the
  # first experiment the 997-instance wildcard took up to 15.8 seconds
  # and invalidated native one-second CPU sample intervals.
  $scoped=[System.Collections.Generic.List[string]]::new()
  $set=Get-Counter -ListSet 'GPU Engine' -ErrorAction Stop
  foreach($path in $set.PathsWithInstances){
    if($path -notmatch '(?i)\\gpu engine\(pid_(\d+)_.*\)\\utilization percentage$'){continue}
    if($byPid.ContainsKey([string]$Matches[1])){$scoped.Add([string]$path)}
  }
  if($scoped.Count -gt 256){throw 'GPU_ENGINE_SCOPED_COUNTER_BUDGET_EXCEEDED'}
  if($scoped.Count -eq 0){
    return [pscustomobject]@{
      timestampUtc=[DateTime]::UtcNow.ToString('o')
      state='no-qualified-family-counters'
      cells=@()
      duplicateEngineInstances=0
      unqualifiedCounters=0
    }
  }
  $captured=Get-Counter -Counter $scoped.ToArray() -ErrorAction Stop
  $verified=@{}
  $cells=@{}
  $duplicates=[System.Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
  $unqualified=0
  foreach($counter in $captured.CounterSamples) {
    $parsed=Parse-GpuEngineCounter ([string]$counter.Path) ([double]$counter.CookedValue)
    if($null -eq $parsed){continue}
    $key=[string]$parsed.pid
    if(-not $byPid.ContainsKey($key)){continue}
    $member=$byPid[$key]
    if(-not $verified.ContainsKey($key)) {
      $ok=$false
      $proc=$null
      try{
        $proc=Get-Process -Id $parsed.pid -ErrorAction Stop
        $liveBirth=[long]$proc.StartTime.ToUniversalTime().ToFileTimeUtc()
        $ok=Test-Birth $liveBirth ([long]$member.birthFiletime)
      }catch{}finally{if($null -ne $proc){$proc.Dispose()}}
      $verified[$key]=$ok
    }
    if(-not $verified[$key]){$unqualified++;continue}
    $id=$key+'/'+$member.birthFiletime+'/'+$parsed.adapterLuid+'/'+
      $parsed.physicalIndex+'/'+$parsed.engineIndex+'/'+$parsed.engineType
    if($cells.ContainsKey($id)) {
      [void]$duplicates.Add($id)
      continue
    }
    $cells[$id]=[pscustomobject]@{
      pid=$parsed.pid
      birthFiletime=$member.birthFiletime
      adapterLuid=$parsed.adapterLuid
      physicalIndex=$parsed.physicalIndex
      engineIndex=$parsed.engineIndex
      engineType=$parsed.engineType
      utilizationPct=$parsed.utilizationPct
    }
  }
  foreach($id in $duplicates){[void]$cells.Remove($id)}
  return [pscustomobject]@{
    timestampUtc=$captured.Timestamp.ToUniversalTime().ToString('o')
    state=if($cells.Count -gt 0){'measured'}else{'no-qualified-family-counters'}
    cells=@($cells.Values)
    duplicateEngineInstances=$duplicates.Count
    unqualifiedCounters=$unqualified
  }
}

if($SelfTest) {
  $valid=Parse-GpuEngineCounter '\\host\gpu engine(pid_123_luid_0x00000000_0x0000abcd_phys_0_eng_2_engtype_3d)\utilization percentage' 25
  if($null -eq $valid -or $valid.pid -ne 123 -or $valid.engineIndex -ne 2 -or
     $valid.adapterLuid -cne '0x00000000_0x0000abcd' -or
     $valid.utilizationPct -ne 25 -or
     $null -ne (Parse-GpuEngineCounter '\\host\gpu engine(pid_0_luid_0x00000000_0x0000abcd_phys_0_eng_2_engtype_3d)\utilization percentage' 0) -or
     $null -ne (Parse-GpuEngineCounter '\\host\gpu engine(pid_123_luid_0x00000000_0x0000abcd_phys_0_eng_2_engtype_3d)\utilization percentage' 125)){
    throw 'COMPOSITION_GPU_ENGINE_PARSE_SELFTEST_FAILED'
  }
  if((Resolve-Role 'msedgewebview2.exe' '--type=gpu-process') -cne 'gpu-process' -or
     (Resolve-Role 'msedgewebview2.exe' '--type=renderer') -cne 'renderer' -or
     (Resolve-Role 'msedgewebview2.exe' '') -cne 'unknown-webview2' -or
     (Resolve-Role 'task-composition-probe.exe' '') -cne 'diagnostic-host' -or
      -not (Test-Birth 100 109) -or (Test-Birth 100 110) -or
      $null -eq (Parse-GpuCounter '\\host\gpu process memory(pid_123_luid_0x00000000_0x0000abcd_phys_0)\dedicated usage' 512) -or
      $null -ne (Parse-GpuCounter '\\host\gpu process memory(pid_0_luid_0x00000000_0x0000abcd_phys_0)\shared usage' 0) -or
      $null -ne (Parse-GpuCounter '\\host\gpu process memory(pid_123_luid_0x00000000_0x0000abcd_phys_0)\shared usage' -1)){
    throw 'COMPOSITION_PROBE_ROLE_OR_BIRTH_SELFTEST_FAILED'
  }
  Write-Output 'PASS isolated probe role classification and exact birth guard'
  return
}

$expectedFile=[IO.Path]::GetFullPath($ExpectedPath)
if([IO.Path]::GetFileName($expectedFile) -ine 'task-composition-probe.exe' -or
   $expectedFile -notmatch '[\\/]src-tauri[\\/]target[\\/]debug[\\/]task-composition-probe\.exe$'){
  throw 'REFUSED: expected executable is not the repository debug diagnostic probe'
}
if(-not [IO.File]::Exists($expectedFile)){throw 'REFUSED: diagnostic executable missing'}
$targetFile=[IO.Path]::GetFullPath($OutputPath)
if(-not [IO.Directory]::Exists([IO.Path]::GetDirectoryName($targetFile))){
  throw 'REFUSED: target evidence directory must already exist'
}
Add-Type -Path (Join-Path $PSScriptRoot 'task-footprint-native.cs') -ErrorAction Stop

$root=Get-Process -Id $ProbePid -ErrorAction Stop
try {
  if($root.ProcessName -ine 'task-composition-probe' -or
     [string]::IsNullOrWhiteSpace($root.Path) -or
     [IO.Path]::GetFullPath($root.Path) -ine $expectedFile){
    throw 'REFUSED: PID does not match the exact diagnostic executable path'
  }
  $born=$root.StartTime.ToUniversalTime()
  if($born -lt $LaunchedAfterUtc.ToUniversalTime().AddSeconds(-2) -or
     $born -gt [DateTime]::UtcNow.AddSeconds(2)){
    throw 'REFUSED: PID existed before this diagnostic launch'
  }
  $birthTicks=[long]$born.ToFileTimeUtc()
} finally {$root.Dispose()}

$rows=[System.Collections.Generic.List[object]]::new()
$observedMembers=[System.Collections.Generic.Dictionary[string,object]]::new()
$roles=[System.Collections.Generic.Dictionary[string,string]]::new()
$warnings=[System.Collections.Generic.List[string]]::new()
$frequency=[double][Diagnostics.Stopwatch]::Frequency
$start=[Diagnostics.Stopwatch]::GetTimestamp()
$last=$null
$abortReason=$null
function Discover-Roles {
  foreach($entry in $observedMembers.GetEnumerator()){
    $member=$entry.Value
    if($member.image -ine 'msedgewebview2.exe' -or $roles.ContainsKey($entry.Key)){continue}
    try {
      $proc=Get-CimInstance Win32_Process -Filter ("ProcessId = "+$member.pid) -ErrorAction Stop
      if($null -eq $proc -or $null -eq $proc.CreationDate){continue}
      $cimTicks=[long]$proc.CreationDate.ToUniversalTime().ToFileTimeUtc()
      if(-not (Test-Birth $cimTicks ([long]$member.birthFiletime))){continue}
      $roles[$entry.Key]=Resolve-Role $member.image ([string]$proc.CommandLine)
    }catch {
      $warnings.Add('Some exact-generation WebView2 subprocess roles are unavailable')
    }
  }
}
try{
  for($i=0;$i -lt $Samples;$i++){
    $target=$start+[long][math]::Round($i*$IntervalMs*$frequency/1000)
    $remaining=($target-[Diagnostics.Stopwatch]::GetTimestamp())*1000/$frequency
    if($remaining -gt 1){Start-Sleep -Milliseconds ([int][math]::Floor($remaining))}
    $snap=[TaskNativeFootprint]::Capture($ProbePid,0)
    if(-not $snap.Task.RootPresent -or $snap.Task.RootBirthTicks -ne $birthTicks){
      throw 'ROOT_IDENTITY_LOST: diagnostic PID or exact process birth changed'
    }
    $members=@($snap.Task.Members | ForEach-Object {
      $record=[pscustomobject]@{
        pid=[uint32]$_.Pid
        parentPid=[uint32]$_.ParentPid
        birthFiletime=$_.BirthTicks.ToString([Globalization.CultureInfo]::InvariantCulture)
        image=if($_.Pid -eq $ProbePid){'task-composition-probe.exe'}else{[string]$_.Image}
        cpu100ns=([long]$_.Cpu100ns).ToString([Globalization.CultureInfo]::InvariantCulture)
        privateBytes=[long]$_.PrivateBytes
        workingSetBytes=[long]$_.WorkingSetBytes
      }
      $key=([string]$record.pid)+'/'+$record.birthFiletime
      if(-not $observedMembers.ContainsKey($key)){$observedMembers[$key]=$record}
      $record
    })
    $cpuPercent=$null
    if($null -ne $last){
      $elapsed=($snap.ClockTicks-$last.ClockTicks)/$frequency
      if($elapsed -gt 0){
        $cpuPercent=[TaskNativeFootprint]::CpuPercent(
          $snap.Task.Cpu100ns,$last.Task.Cpu100ns,$elapsed,[Environment]::ProcessorCount)
      }
    }
    $last=$snap
    $rootProc=Get-Process -Id $ProbePid -ErrorAction Stop
    try{
      $handles=$rootProc.HandleCount
      $threads=$rootProc.Threads.Count
    }finally{$rootProc.Dispose()}
    $gpuSample=$null
    if($GpuMemoryCounters -and $i%2 -eq 0){
      try{$gpuSample=Capture-ScopedGpuMemory $members}
      catch{$gpuSample=[pscustomobject]@{timestampUtc=[DateTime]::UtcNow.ToString('o');state='unavailable';cells=@();incompleteCells=0;unqualifiedCounters=0}}
    }
    $gpuEngineSample=$null
    if($GpuEngineCounters -and $i%4 -eq 0){
      try{$gpuEngineSample=Capture-ScopedGpuEngine $members}
      catch{$gpuEngineSample=[pscustomobject]@{timestampUtc=[DateTime]::UtcNow.ToString('o');state='unavailable';cells=@();duplicateEngineInstances=0;unqualifiedCounters=0}}
    }
    $rows.Add([pscustomobject]@{
      sample=$i
      elapsedSeconds=[math]::Round(($snap.ClockTicks-$start)/$frequency,6)
      timestampUtc=$snap.TimestampUtc.ToString('o')
      processCount=$snap.Task.ProcessCount
      rejected=$snap.Task.Rejected
      totalPrivateBytes=[long]$snap.Task.PrivateBytes
      totalWorkingSetBytes=[long]$snap.Task.WorkingSetBytes
      normalizedCpuPct=$cpuPercent
      rootHandleCount=$handles
      rootThreadCount=$threads
      enumerationMs=[math]::Round($snap.EnumerationMs,3)
      gpuMemory=$gpuSample
      gpuEngine=$gpuEngineSample
      members=$members
    })
  }
}catch{$abortReason=$_.Exception.Message}
Discover-Roles
$identified=@($observedMembers.GetEnumerator()|ForEach-Object {
  $entry=$_.Value
  $role=if($entry.pid -eq $ProbePid){'diagnostic-host'}elseif($roles.ContainsKey($_.Key)){$roles[$_.Key]}elseif($entry.image -ieq 'msedgewebview2.exe'){'unknown-webview2'}else{'other-descendant'}
  [pscustomobject]@{
    pid=$entry.pid;birthFiletime=$entry.birthFiletime;image=$entry.image;role=$role
  }
})
$result=[ordered]@{
  schema='task-composition-diagnostic-family-v1'
  probePid=$ProbePid
  probeBirthFiletime=$birthTicks.ToString([Globalization.CultureInfo]::InvariantCulture)
  expectedExecutable=$expectedFile
  requestedSamples=$Samples
  sampleCount=$rows.Count
  requestedIntervalMs=$IntervalMs
  gpuMemoryCountersEnabled=[bool]$GpuMemoryCounters
  gpuEngineCountersEnabled=[bool]$GpuEngineCounters
  logicalProcessors=[Environment]::ProcessorCount
  completed=($null -eq $abortReason -and $rows.Count -eq $Samples)
  abortReason=$abortReason
  processRoles=$identified
  warnings=@($warnings|Select-Object -Unique)
  scope='Exact-generation descendant CPU/private/working-set bytes; optional WDDM GPU Process Memory and GPU Engine per-PID counters requalified by live birth; GPU engine percent is per engine, not additive or physical GPU residency'
  samples=$rows.ToArray()
}
[IO.File]::WriteAllText($targetFile,($result|ConvertTo-Json -Depth 9),[Text.UTF8Encoding]::new($false))
Write-Output ("Diagnostic process-family evidence: "+$targetFile)
if($null -ne $abortReason){throw "ACQUISITION_INCOMPLETE: $($rows.Count)/$Samples $abortReason"}