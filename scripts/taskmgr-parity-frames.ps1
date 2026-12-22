param([int]$Frames=8,[int]$IntervalMs=1200,[int]$Workers=1,[string]$OutputDir='W:\Temp\taskmgr-parity',[switch]$FilterProbe,[switch]$DetailsProbe)
$ErrorActionPreference='Stop'
$Frames=[Math]::Min(12,[Math]::Max(3,$Frames))
$IntervalMs=[Math]::Min(4000,[Math]::Max(1000,$IntervalMs))
$Workers=[Math]::Min(8,[Math]::Max(1,$Workers))
Add-Type -AssemblyName System.Drawing
Add-Type @'
using System;
using System.Runtime.InteropServices;
public static class CpuUiAuditApi {
 [StructLayout(LayoutKind.Sequential)] public struct RECT { public int Left,Top,Right,Bottom; }
 [StructLayout(LayoutKind.Sequential)] public struct POINT { public int X,Y; }
 [StructLayout(LayoutKind.Sequential)] public struct Cycles { public ulong Accumulated,Current; }
 [DllImport("user32.dll")] public static extern bool GetWindowRect(IntPtr h,out RECT r);
 [DllImport("user32.dll")] public static extern bool PrintWindow(IntPtr h,IntPtr dc,uint flags);
 [DllImport("user32.dll")] public static extern IntPtr GetForegroundWindow();
 [DllImport("user32.dll")] public static extern bool SetForegroundWindow(IntPtr h);
 [DllImport("user32.dll")] public static extern bool GetCursorPos(out POINT point);
 [DllImport("user32.dll")] public static extern bool SetCursorPos(int x,int y);
 [DllImport("user32.dll")] public static extern void mouse_event(uint flags,uint x,uint y,uint data,UIntPtr extraInfo);
 [StructLayout(LayoutKind.Explicit,Size=40)] public struct Input {
   [FieldOffset(0)] public uint type;
   [FieldOffset(8)] public ushort vk;
   [FieldOffset(10)] public ushort scan;
   [FieldOffset(12)] public uint flags;
   [FieldOffset(16)] public uint time;
   [FieldOffset(24)] public UIntPtr extra;
 }
 [DllImport("user32.dll",SetLastError=true)] public static extern uint SendInput(uint count,ref Input input,int size);
 public static bool SendUnicode(string text) {
   foreach(char c in text) {
     Input i=new Input {type=1,scan=c,flags=4};
     if(SendInput(1,ref i,40)!=1)return false;
     i.flags=6;
     if(SendInput(1,ref i,40)!=1)return false;
   }
   return true;
 }
 [DllImport("kernel32.dll")] public static extern IntPtr GetCurrentThread();
 [DllImport("ntdll.dll")] public static extern int NtQueryInformationThread(IntPtr h,int cls,ref Cycles c,int sz,IntPtr r);
 [DllImport("kernel32.dll")] public static extern IntPtr OpenProcess(uint access,bool inherit,uint pid);
 [DllImport("kernel32.dll")] public static extern bool QueryProcessCycleTime(IntPtr h,out ulong cycles);
 [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
 public static ulong Clock() {
   Cycles c=new Cycles();
   return NtQueryInformationThread(GetCurrentThread(),0x17,ref c,16,IntPtr.Zero)>=0? c.Current:0;
 }
}
'@

# All reference helpers intentionally return $null on failure/regression. A
# fabricated zero would be indistinguishable from a genuinely idle process.
function Get-ReferenceClock {
  $value=[CpuUiAuditApi]::Clock()
  if($value -eq 0){return $null}
  return [UInt64]$value
}
function Get-Midpoint([UInt64]$Start,[UInt64]$End) {
  if($End -lt $Start){return $null}
  return [UInt64]($Start + (($End - $Start) -shr 1))
}
function Get-CreationTicks([int]$ProcessId) {
  try {
    $process=Get-Process -Id $ProcessId -ErrorAction Stop
    return [UInt64]$process.StartTime.ToUniversalTime().ToFileTimeUtc()
  } catch { return $null }
}
function Get-CyclePercent([UInt64]$Now,[UInt64]$Previous,$ReferenceDelta,[int]$Logical) {
  if($null -eq $ReferenceDelta -or $ReferenceDelta -eq 0 -or $Logical -le 0){return $null}
  if($Now -lt $Previous){return $null}
  return 100.0*([double]($Now-$Previous))/([double]$ReferenceDelta*$Logical)
}

# Read-only Details identity probe. It never navigates, focuses, restores, or
# activates Task Manager; it only inspects whatever view is already selected.
# UIA exposes no process creation FILETIME, so a token match is a candidate,
# not identity, and never a per-PID Utility inference.
function Test-DetailsIdentityReadOnly([IntPtr]$Window,[int]$TargetPid,[UInt64]$TargetCreation,[int]$TaskMgrPid,[string]$TaskMgrBorn) {
  $result=[ordered]@{
    type='taskmgrDetailsIdentityProbe'
    requested=$true
    uiAutomation='unavailable'
    taskManagerPid=$TaskMgrPid
    taskManagerCreationTicks=$TaskMgrBorn
    targetPid=$TargetPid
    targetCreationTicks=$TargetCreation.ToString([System.Globalization.CultureInfo]::InvariantCulture)
    detailsSelected=$null
    processesSelected=$null
    rowsScanned=0
    candidateRowCount=0
    targetPidCandidateObserved=$null
    identityClaim='none'
    utilityInference='none'
    observedUnixMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
    limitation='UI Automation was not attempted'
  }
  try {
    Add-Type -AssemblyName UIAutomationClient -ErrorAction Stop
    Add-Type -AssemblyName UIAutomationTypes -ErrorAction Stop
  } catch {
    $result.limitation="UI Automation assemblies unavailable: $($_.Exception.Message). Details identity is unverified; no per-PID Utility is inferred."
    return $result
  }
  try {
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($Window)
    $listCondition=New-Object System.Windows.Automation.PropertyCondition(
      [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
      [System.Windows.Automation.ControlType]::ListItem)
    $nav=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$listCondition)
    $detailsItem=$null;$processesItem=$null
    foreach($item in $nav){
      try {
        switch([string]$item.Current.Name){
          'Details' { $detailsItem=$item }
          'Processes' { $processesItem=$item }
        }
      } catch {}
    }
    $readSelected={
      param($element)
      if($null -eq $element){return $null}
      try {
        $pattern=$element.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
        return [bool]$pattern.Current.IsSelected
      } catch { return $null }
    }
    $result.detailsSelected=&$readSelected $detailsItem
    $result.processesSelected=&$readSelected $processesItem
    if($result.detailsSelected -ne $true){
      $result.uiAutomation='available'
      $result.limitation='Details is not the selected view. The read-only probe deliberately did not navigate or activate Task Manager, so exact-PID row identity is unobserved. No per-PID Utility is inferred.'
      return $result
    }
    $rowConditions=@(
      (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::DataItem)),
      (New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::TreeItem))
    )
    $candidates=0
    $scanned=0
    foreach($condition in $rowConditions){
      $rows=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
      foreach($row in $rows){
        if($scanned -ge 5000){break}
        $scanned++
        $matched=$false
        try {
          $name=[string]$row.Current.Name
          $automationId=[string]$row.Current.AutomationId
          foreach($haystack in @($name,$automationId)){
            foreach($token in ($haystack -split '[^0-9]+')){
              $parsed=[uint32]0
              if([uint32]::TryParse($token,[ref]$parsed) -and $parsed -eq $TargetPid){
                $matched=$true;break
              }
            }
            if($matched){break}
          }
        } catch { continue }
        if($matched){$candidates++}
      }
      if($scanned -ge 5000){break}
    }
    $result.uiAutomation='available'
    $result.rowsScanned=$scanned
    $result.candidateRowCount=$candidates
    $result.targetPidCandidateObserved=($candidates -gt 0)
    $result.limitation='A matching PID token in an accessible Details row name/AutomationId is a candidate only. UIA exposes no creation FILETIME, so exact (PID, creation) identity, the CPU cell value, and any per-PID Utility reading remain unverified.'
  } catch {
    $result.limitation="UI Automation read failed: $($_.Exception.Message). Details identity is unverified; no per-PID Utility is inferred."
  }
  return $result
}

$foreground=[CpuUiAuditApi]::GetForegroundWindow()
$cursor=New-Object CpuUiAuditApi+POINT
[void][CpuUiAuditApi]::GetCursorPos([ref]$cursor)
$taskMgrWasStarted=$false
$load=$null
$handle=[IntPtr]::Zero
try {
 [IO.Directory]::CreateDirectory($OutputDir)|Out-Null
 # Give headroom for Task Manager UI stalls under high load. The finally
 # block terminates ONLY our own bounded workload as soon as the audit ends.
 $runSec=60
 $load=Start-Process -FilePath 'W:\Temp\task-cpu-probe.exe' -ArgumentList @($Workers,$runSec) -WindowStyle Hidden -PassThru
 $taskMgr=Get-Process Taskmgr -ErrorAction SilentlyContinue|Select-Object -First 1
 if(-not $taskMgr) { Start-Process -FilePath "$env:windir\System32\Taskmgr.exe"; $taskMgrWasStarted=$true }
 for($i=0;$i -lt 30;$i++){
   Start-Sleep -Milliseconds 200
   $taskMgr=Get-Process Taskmgr -ErrorAction SilentlyContinue|Select-Object -First 1
   if($taskMgr -and $taskMgr.MainWindowHandle -ne 0){break}
 }
 if(!$taskMgr -or $taskMgr.MainWindowHandle -eq 0) { throw 'Task Manager window unavailable' }
 $rect=New-Object CpuUiAuditApi+RECT
 if(-not [CpuUiAuditApi]::GetWindowRect($taskMgr.MainWindowHandle,[ref]$rect)) {throw 'Invalid Task Manager rectangle'}
 $width=[Math]::Min(2400,$rect.Right-$rect.Left);$height=[Math]::Min(1700,$rect.Bottom-$rect.Top)
 if($width -lt 500 -or $height -lt 300) { throw 'Task Manager window is too small' }
 if($FilterProbe) {
   [void][CpuUiAuditApi]::SetForegroundWindow($taskMgr.MainWindowHandle)
   Start-Sleep -Milliseconds 300
   [void][CpuUiAuditApi]::SetCursorPos(($rect.Left + [Math]::Min(700,[int]($width*0.67))),($rect.Top+40))
   [CpuUiAuditApi]::mouse_event(2,0,0,0,[UIntPtr]::Zero)
   [CpuUiAuditApi]::mouse_event(4,0,0,0,[UIntPtr]::Zero)
   Start-Sleep -Milliseconds 150
   $typed=[CpuUiAuditApi]::SendUnicode($load.Id.ToString())
   Write-Output ('TASKMGR_FILTER pid='+$load.Id+' sendInputSucceeded='+$typed)
    Start-Sleep -Milliseconds 850
  }
 $creationTicks=Get-CreationTicks $load.Id
 if($null -eq $creationTicks) { throw 'Controlled workload creation FILETIME unavailable; exact identity cannot be pinned' }
 $handle=[CpuUiAuditApi]::OpenProcess(0x1000,$false,[uint32]$load.Id)
 if($handle -eq [IntPtr]::Zero){throw 'Could not open controlled workload for read-only cycle query'}
 $logical=[Environment]::ProcessorCount
 $samples=[System.Collections.Generic.List[object]]::new()
 # Allow Task Manager's first process sample to establish a baseline.
 Start-Sleep -Seconds 2
 $timestamp=[System.Diagnostics.Stopwatch]::GetTimestamp()
 $cpu=(Get-Process -Id $load.Id).TotalProcessorTime.TotalSeconds
 $refPre=Get-ReferenceClock
 [UInt64]$cycles=0
 if(-not [CpuUiAuditApi]::QueryProcessCycleTime($handle,[ref]$cycles)){throw 'Read-only process cycles unavailable'}
 $refPost=Get-ReferenceClock
 # Midpoint is the local bracketing model; Taskmgr uses post-query minus the
 # previous pre-query. Keep both baselines separate, never aliased.
 $previousPreReference=$refPre
 $previousMidpoint=$null
 if($null -ne $refPre -and $null -ne $refPost){ $previousMidpoint=Get-Midpoint $refPre $refPost }
 $identityVerified=$true
 for($index=1;$index -le $Frames;$index++) {
   Start-Sleep -Milliseconds $IntervalMs
   $now=[System.Diagnostics.Stopwatch]::GetTimestamp()
   $nowCpu=(Get-Process -Id $load.Id).TotalProcessorTime.TotalSeconds
   $nowPreReference=Get-ReferenceClock
   [UInt64]$nowCycles=0
   if(-not [CpuUiAuditApi]::QueryProcessCycleTime($handle,[ref]$nowCycles)){break}
   $nowPostReference=Get-ReferenceClock
   $nowMidpoint=$null
   if($null -ne $nowPreReference -and $null -ne $nowPostReference){
     $nowMidpoint=Get-Midpoint $nowPreReference $nowPostReference
   }
   $midpointDelta=$null
   if($null -ne $previousMidpoint -and $null -ne $nowMidpoint -and $nowMidpoint -gt $previousMidpoint){
     $midpointDelta=[UInt64]($nowMidpoint-$previousMidpoint)
   }
   # Version-qualified Taskmgr 10.0.22621.6133 denominator.
   $taskmgrDelta=$null
   if($null -ne $nowPostReference -and $null -ne $previousPreReference -and $nowPostReference -gt $previousPreReference){
     $taskmgrDelta=[UInt64]($nowPostReference-$previousPreReference)
   }
   $elapsed=($now-$timestamp)/[System.Diagnostics.Stopwatch]::Frequency
   $nowCreation=Get-CreationTicks $load.Id
   $identityVerified=($null -ne $nowCreation -and $nowCreation -eq $creationTicks)
   $timePct=$null
   $cyclePctMidpoint=$null
   $cyclePctTaskmgr=$null
   if($identityVerified){
     $timePct=100*($nowCpu-$cpu)/($elapsed*$logical)
     $cyclePctMidpoint=Get-CyclePercent $nowCycles $cycles $midpointDelta $logical
     $cyclePctTaskmgr=Get-CyclePercent $nowCycles $cycles $taskmgrDelta $logical
   }
   $png=Join-Path $OutputDir ('frame-{0:d2}.png' -f $index)
   $bitmap=New-Object System.Drawing.Bitmap $width,$height
   $graphics=[System.Drawing.Graphics]::FromImage($bitmap)
   try {
     $dc=$graphics.GetHdc()
     try {$ok=[CpuUiAuditApi]::PrintWindow($taskMgr.MainWindowHandle,$dc,2)}
     finally {$graphics.ReleaseHdc($dc)}
     if($ok){$bitmap.Save($png,[System.Drawing.Imaging.ImageFormat]::Png)}
   } finally {$graphics.Dispose();$bitmap.Dispose()}
   $samples.Add([pscustomobject]@{
       frame=$index; pid=$load.Id; creationTicks=$creationTicks.ToString([System.Globalization.CultureInfo]::InvariantCulture); workers=$Workers; view='processes';
      identityVerified=$identityVerified;
      captureIntervalMs=[math]::Round(1000*$elapsed,3);
      nominalIntervalMs=$IntervalMs;
      wallClockUtc=[DateTime]::UtcNow.ToString('o');
      timePercent=if($null -eq $timePct){$null}else{[math]::Round($timePct,4)};
      cycleReferenceModel='taskmgr-10.0.22621.6133-post-query-minus-previous-pre-query';
      cycleReferenceDeltaMidpoint=$midpointDelta;
      cycleReferenceDeltaTaskmgr=$taskmgrDelta;
      cyclePercent=if($null -eq $cyclePctMidpoint){$null}else{[math]::Round($cyclePctMidpoint,4)};
      cyclePercentMidpoint=if($null -eq $cyclePctMidpoint){$null}else{[math]::Round($cyclePctMidpoint,4)};
      cyclePercentTaskmgrReference=if($null -eq $cyclePctTaskmgr){$null}else{[math]::Round($cyclePctTaskmgr,4)};
      screenshot=$png; visibleCapture=$ok;
   })
   if(-not $identityVerified){ break }
   $timestamp=$now;$cpu=$nowCpu;$cycles=$nowCycles
   $previousPreReference=$nowPreReference;$previousMidpoint=$nowMidpoint
 }
 $detailsObservation=$null
 if($DetailsProbe) {
   $tmBorn=''
   try {
     $tmProcess=Get-Process -Id $taskMgr.Id -ErrorAction Stop
     $tmBorn=([UInt64]$tmProcess.StartTime.ToUniversalTime().ToFileTimeUtc()).ToString([System.Globalization.CultureInfo]::InvariantCulture)
   } catch { $tmBorn='' }
   $detailsObservation=Test-DetailsIdentityReadOnly $taskMgr.MainWindowHandle $load.Id $creationTicks $taskMgr.Id $tmBorn
   $detailsPath=Join-Path $OutputDir 'details-identity-probe.json'
   $detailsObservation|ConvertTo-Json -Depth 4|Set-Content -Encoding UTF8 $detailsPath
   Write-Output ('TASKMGR_DETAILS_UIA uiAutomation='+$detailsObservation.uiAutomation+' detailsSelected='+$detailsObservation.detailsSelected+' candidateRows='+$detailsObservation.candidateRowCount+' targetPidCandidate='+$detailsObservation.targetPidCandidateObserved)
   Write-Output ('TASKMGR_DETAILS_LIMITATION '+$detailsObservation.limitation)
 }
 $report=Join-Path $OutputDir 'readings.json'
 $samples|ConvertTo-Json -Depth 4|Set-Content -Encoding UTF8 $report
 Write-Output "TASKMGR_PARITY frames=$($samples.Count) pid=$($load.Id) creationTicks=$creationTicks workers=$Workers logical=$logical output=$report"
 $samples|Select-Object frame,captureIntervalMs,identityVerified,timePercent,cyclePercentMidpoint,cyclePercentTaskmgrReference,visibleCapture|Format-Table -AutoSize|Out-String
}finally{
 if($handle -ne [IntPtr]::Zero){[CpuUiAuditApi]::CloseHandle($handle)|Out-Null}
 [void][CpuUiAuditApi]::SetCursorPos($cursor.X,$cursor.Y)
 if($foreground -ne [IntPtr]::Zero){[CpuUiAuditApi]::SetForegroundWindow($foreground)|Out-Null}
 if($taskMgrWasStarted){ Get-Process Taskmgr -ErrorAction SilentlyContinue|ForEach-Object{$_.CloseMainWindow()|Out-Null}}
 if($load -and -not $load.HasExited){ Stop-Process -Id $load.Id -ErrorAction SilentlyContinue }
}
