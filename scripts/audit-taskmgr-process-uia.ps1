# Native Windows Task Manager Processes-tab UI Automation parity probe.
# Read-only default; -InspectProcesses -TemporarilyRestore explicitly allows
# transient Microsoft Task Manager navigation, restoring the original selected
# view and minimized state in finally. It never changes Task itself, process
# states, configuration, services, or IFEO registry ownership.
param(
    [switch]$InspectProcesses,
    [switch]$InspectHierarchy,
    [switch]$TemporarilyRestore,
    [string]$OutputPath,
    [ValidateRange(100, 12000)][int]$MaxProcessRows = 3000
)
Set-StrictMode -Version Latest
$ErrorActionPreference='Stop'
Add-Type -AssemblyName UIAutomationClient
Add-Type -AssemblyName UIAutomationTypes
Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class NativeTaskMgrUiaState {
    [DllImport("user32.dll")] public static extern bool IsIconic(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool IsWindow(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern bool ShowWindowAsync(IntPtr hwnd,int command);
}
'@

function Get-ProcessReference {
    $snapshot=@{}
    foreach($process in (Get-Process -ErrorAction Stop)) {
        $birth=$null
        try { $birth=([long]$process.StartTime.ToUniversalTime().ToFileTimeUtc()).ToString([System.Globalization.CultureInfo]::InvariantCulture) }
        catch {}
        $snapshot[[int]$process.Id]=$birth
    }
    return $snapshot
}
function Assert-Identity([int]$Id,[IntPtr]$Window,[string]$Born) {
    $p=Get-Process -Id $Id -ErrorAction Stop
    if($p.MainWindowHandle -ne $Window.ToInt64() -or
       $p.StartTime.ToUniversalTime().ToFileTimeUtc().ToString() -ne $Born -or
       -not [NativeTaskMgrUiaState]::IsWindow($Window)) {
        throw 'Task Manager PID/creation identity or HWND changed'
    }
}
function Get-NavItems($Root) {
    $type=[System.Windows.Automation.ControlType]::ListItem
    $condition=New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,$type)
    $matches=$Root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
    $result=@()
    foreach($el in $matches) {
        try {
            $name=$el.Current.Name
            if(@('Processes','Performance','App history','Startup apps','Users','Details','Services','Settings') -notcontains $name) {continue}
            $pattern=$el.GetCurrentPattern([System.Windows.Automation.SelectionItemPattern]::Pattern)
            $result+= [pscustomobject]@{name=$name;selected=$pattern.Current.IsSelected;pattern=$pattern}
        } catch {}
    }
    return $result
}
function Get-TreeRowPid($AutomationId) {
    if($AutomationId -notmatch '^[0-9]+:([0-9]{1,10})$') {return $null}
    $asUInt=[uint32]0
    if([uint32]::TryParse($Matches[1],[ref]$asUInt) -and $asUInt -gt 4) {return $asUInt}
    return $null
}

$instances=@(Get-Process -Name Taskmgr -ErrorAction Stop)
if($instances.Count -ne 1) {throw "Exactly one native Taskmgr.exe is required; found $($instances.Count)"}
$taskmgr=$instances[0]
$pidValue=[int]$taskmgr.Id
$hwnd=[intptr]$taskmgr.MainWindowHandle
$born=$taskmgr.StartTime.ToUniversalTime().ToFileTimeUtc().ToString()
if($hwnd -eq [intptr]::Zero) {throw 'Task Manager has no main HWND'}
$wasMinimized=[NativeTaskMgrUiaState]::IsIconic($hwnd)
if($InspectHierarchy -and -not $InspectProcesses) {
    throw '-InspectHierarchy requires explicit -InspectProcesses'
}
if($wasMinimized -and $InspectProcesses -and -not $TemporarilyRestore) {
    throw 'Task Manager is minimized: use -TemporarilyRestore to explicitly permit a restored/rollback inspection'
}
$original=$null
$navigationChanged=$false
$userNavigationChanged=$false
$minimizationRestored=$false
$tabRestored=$false
$observation=$null
$started=[System.Diagnostics.Stopwatch]::StartNew()
try {
    Assert-Identity $pidValue $hwnd $born
    if($wasMinimized -and $TemporarilyRestore) {
        [void][NativeTaskMgrUiaState]::ShowWindowAsync($hwnd,9) # SW_RESTORE
        Start-Sleep -Milliseconds 550
        if([NativeTaskMgrUiaState]::IsIconic($hwnd)) {throw 'Failed to restore the minimized native Task Manager window'}
    }
    $referenceBefore=Get-ProcessReference
    $root=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
    $nav=Get-NavItems $root
    $originals=@($nav|Where-Object selected)
    if($originals.Count -ne 1) {throw 'Original Task Manager view is ambiguous; refusing UIA navigation'}
    $original=$originals[0]
    $target=@($nav|Where-Object name -eq 'Processes')
    if($target.Count -ne 1){throw 'Processes UIA selection item unavailable'}
    if($InspectProcesses -and -not $target[0].selected) {
        $target[0].pattern.Select()
        $navigationChanged=$true
        Start-Sleep -Milliseconds 800
    }
    Assert-Identity $pidValue $hwnd $born
    if($InspectProcesses) {
        $processesConfirmed=$false
        for($navAttempt=0;$navAttempt -lt 5;$navAttempt++){
            Assert-Identity $pidValue $hwnd $born
            try {
                $root=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
                $active=@(Get-NavItems $root | Where-Object selected)
                if($active.Count -eq 1 -and $active[0].name -eq 'Processes'){
                    $processesConfirmed=$true
                    break
                }
            }catch{
                # Temporary UIA provider unavailability is never success.
            }
            if($navAttempt -lt 4){Start-Sleep -Milliseconds 400}
        }
        if(-not $processesConfirmed) {
            throw 'Processes navigation did not complete; declining to interpret another view'
        }
    }
    $condition=New-Object System.Windows.Automation.PropertyCondition(
        [System.Windows.Automation.AutomationElement]::ControlTypeProperty,
        [System.Windows.Automation.ControlType]::TreeItem)
    # The Microsoft Task Manager XAML UIA provider can transiently return
    # ElementNotAvailable immediately after a navigation transition. Never
    # interpret the empty/error state as a successful observation. Retry only
    # a bounded fresh-root read, without further navigation.
    $matches=$null
    for($attempt=0;$attempt -lt 3;$attempt++){
        try {
            Assert-Identity $pidValue $hwnd $born
            $root=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
            $matches=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
            break
        }catch{
            if($attempt -eq 2){throw}
            Start-Sleep -Milliseconds 450
        }
    }
    if($null -eq $matches){throw 'No completed Task Manager process-tree UIA read'}
    if($matches.Count -gt $MaxProcessRows) {throw "UIA tree item count exceeds configured bound $MaxProcessRows"}
    # UIA readiness, not an assertion change.
    # A freshly launched Task Manager exposes its window and navigation items
    # before the Processes tree is populated, so an immediate read can legitimately
    # see zero candidate rows and the audit would fail with a false "no rows".
    # Poll for the first candidate row within a bounded window; the acceptance
    # assertion below is unchanged and still fails if the tree never populates.
    if($InspectProcesses){
        $readyTimeoutMs=12000
        $readyClock=[Diagnostics.Stopwatch]::StartNew()
        while($readyClock.ElapsedMilliseconds -lt $readyTimeoutMs){
            $hasCandidate=$false
            foreach($candidateElement in $matches){
                try {
                    if($candidateElement.Current.ControlType -eq
                       [System.Windows.Automation.ControlType]::TreeItem -and
                       $null -ne (Get-TreeRowPid $candidateElement.Current.AutomationId)) {
                        $hasCandidate=$true; break
                    }
                } catch { }
            }
            if($hasCandidate){break}
            Start-Sleep -Milliseconds 250
            Assert-Identity $pidValue $hwnd $born
            $root=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
            $matches=$root.FindAll([System.Windows.Automation.TreeScope]::Descendants,$condition)
            if($matches.Count -gt $MaxProcessRows) {
                throw "UIA tree item count exceeds configured bound $MaxProcessRows"
            }
        }
    }

    $rows=@()
    $unparseable=0
    $hierarchyRows=@()
    $otherTreeItems=0
    $treeWalker=[System.Windows.Automation.TreeWalker]::ControlViewWalker
    foreach($el in $matches) {
        try {
            $c=$el.Current
            if($c.Name -notlike 'Process: *') {
                $otherTreeItems++
                continue
            }
            $parsed=Get-TreeRowPid $c.AutomationId
            if($null -eq $parsed) {$unparseable++;continue}
            $rows+= [pscustomobject]@{pid=[uint32]$parsed;offscreen=[bool]$c.IsOffscreen}
            if($InspectHierarchy) {
                $parent=$treeWalker.GetParent($el)
                $treeAncestors=0
                $ancestorPids=@()
                $categoryHint=$null
                $parentKind=$null
                $nearestTreeParentLabel=$null
                $nearestTreeParentAutomationId=$null
                $parentLookupStatus=if($null -eq $parent){'unavailable'}else{'observed'}
                while($null -ne $parent -and $treeAncestors -lt 12) {
                    try {
                        $current=$parent.Current
                        if($null -eq $parentKind){$parentKind=$current.ControlType.ProgrammaticName}
                        if($current.ControlType -eq [System.Windows.Automation.ControlType]::TreeItem) {
                            $treeAncestors++
                            $ancestorPid=Get-TreeRowPid $current.AutomationId
                            if($null -ne $ancestorPid){$ancestorPids+= [uint32]$ancestorPid}
                            if($null -eq $nearestTreeParentLabel){
                                # This is an application/process group label,
                                # never a window or document title.
                                $label=[string]$current.Name
                                $nearestTreeParentLabel=$label.Substring(0,[Math]::Min($label.Length,120))
                                $nearestTreeParentAutomationId=[string]$current.AutomationId
                            }
                        }
                        if($null -eq $categoryHint -and
                           $current.Name -match '^(Apps|Background processes|Windows processes)(\s*\(|$)') {
                            $categoryHint=$Matches[1]
                        }
                        $parent=$treeWalker.GetParent($parent)
                    } catch {break}
                }
                $hierarchyRows+= [pscustomobject]@{
                    pid=[uint32]$parsed
                    treeAncestorCount=$treeAncestors
                    ancestorCandidatePids=$ancestorPids
                    parentKind=$parentKind
                    parentLookupStatus=$parentLookupStatus
                    categoryHint=$categoryHint
                    nearestTreeParentLabel=$nearestTreeParentLabel
                    nearestTreeParentAutomationId=$nearestTreeParentAutomationId
                }
            }
        } catch {$unparseable++}
    }
    $referenceAfter=Get-ProcessReference
    $stable=@()
    foreach($id in $referenceBefore.Keys) {
        if($null -ne $referenceBefore[$id] -and $referenceAfter.ContainsKey($id) -and
           $referenceBefore[$id] -eq $referenceAfter[$id]) {
            $stable+= [pscustomobject]@{pid=[int]$id;creationTicks=$referenceBefore[$id]}
        }
    }
    $stableSet=[System.Collections.Generic.HashSet[int]]::new()
    foreach($p in $stable){[void]$stableSet.Add([int]$p.pid)}
    $matched=0
    foreach($row in $rows){if($stableSet.Contains([int]$row.pid)){$matched++}}
    $unique=@($rows|Select-Object -ExpandProperty pid -Unique)
    $rowSet=[System.Collections.Generic.HashSet[int]]::new()
    foreach($row in $rows){[void]$rowSet.Add([int]$row.pid)}
    $missingEligible=@($stable|Where-Object {
        $_.pid -gt 4 -and -not $rowSet.Contains([int]$_.pid)
    }|ForEach-Object {[int]$_.pid}|Sort-Object)
    $uiaOnly=@($rows|Where-Object {
        -not $stableSet.Contains([int]$_.pid)
    }|ForEach-Object {[int]$_.pid}|Sort-Object -Unique)
    $observation=[ordered]@{
        type='microsoftTaskManagerProcessUiaAudit'
        observedUnixMs=[DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds()
        taskManagerPid=$pidValue
        taskManagerCreationTicks=$born
        initialMinimized=$wasMinimized
        originalTab=$original.name
        inspectedProcesses=[bool]$InspectProcesses
        rawUiTreeItems=$matches.Count
        processRowsWithPid=$rows.Count
        unparseableProcessRows=$unparseable
        otherTreeItems=$otherTreeItems
        hierarchyRequested=[bool]$InspectHierarchy
        hierarchyRows=$hierarchyRows
        uniqueCandidateProcessPids=$unique.Count
        stableWin32RosterSize=$stable.Count
        matchedStableRowCount=$matched
        missingEligibleStablePids=$missingEligible
        uiOnlyCandidatePids=$uiaOnly
        uiPidSource='Undocumented Taskmgr TreeItem AutomationId suffix; candidate only; no creation identity in UIA row'
        processRows=$rows
        stableWin32Processes=$stable
        limitation='UIA only exposes the active view. The Task Manager Processes view does not expose certified Apps/Background group headers via standard named Group controls. Win32 PIDs are sampled before and after, not atomically with UIA.'
    }
    if($InspectProcesses -and $rows.Count -eq 0){throw 'No candidate Processes rows in Microsoft Task Manager UIA'}
}
finally {
    if([NativeTaskMgrUiaState]::IsWindow($hwnd)){
        try {
            Assert-Identity $pidValue $hwnd $born
            $rootRestored=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
            $activeBeforeRollback=@(Get-NavItems $rootRestored | Where-Object selected)
            if($navigationChanged -and $null -ne $original) {
                if($activeBeforeRollback.Count -eq 1 -and
                   $activeBeforeRollback[0].name -eq 'Processes'){
                    $original.pattern.Select()
                    Start-Sleep -Milliseconds 300
                } elseif($activeBeforeRollback.Count -eq 1 -and
                         $activeBeforeRollback[0].name -ne $original.name) {
                    # Do not overwrite a concurrent user's new navigation.
                    $userNavigationChanged=$true
                }
            }
            # A successful UIA Select() call is not evidence of a completed
            # navigation. Read the live selection again before minimizing.
            $rootRestored=[System.Windows.Automation.AutomationElement]::FromHandle($hwnd)
            $selectedAfter=@(Get-NavItems $rootRestored | Where-Object selected)
            if($navigationChanged){
                $tabRestored=($selectedAfter.Count -eq 1 -and
                    $selectedAfter[0].name -eq $original.name)
            } else {
                # No navigation was performed, so the original view was never
                # left. Requiring a restoration observation here made a
                # cold-start audit read every process row correctly and then
                # throw "Desktop state restoration could not be verified".
                $tabRestored=$true
            }
        } catch {
            Write-Warning "Task Manager original tab restoration could not be verified: $_"
        }
        if($wasMinimized -and $TemporarilyRestore -and -not $userNavigationChanged) {
            [void][NativeTaskMgrUiaState]::ShowWindowAsync($hwnd,6) # SW_MINIMIZE
            Start-Sleep -Milliseconds 100
        }
        $minimizationRestored=([NativeTaskMgrUiaState]::IsIconic($hwnd) -eq $wasMinimized)
    }
}
if($null -eq $observation){throw 'No completed UIA observation'}
$observation['originalTabRestored']=$tabRestored
$observation['minimizationRestored']=$minimizationRestored
$observation['concurrentUserNavigationDetected']=$userNavigationChanged
$observation['durationMs']=$started.Elapsed.TotalMilliseconds
if(-not $tabRestored -or -not $minimizationRestored){throw 'Desktop state restoration could not be verified'}
$json=$observation|ConvertTo-Json -Depth 7 -Compress
if($OutputPath) {
    $fullPath=if([System.IO.Path]::IsPathRooted($OutputPath)){
        [System.IO.Path]::GetFullPath($OutputPath)
    }else{
        [System.IO.Path]::GetFullPath((Join-Path (Get-Location).Path $OutputPath))
    }
    $parent=[System.IO.Path]::GetDirectoryName($fullPath)
    if(-not [System.IO.Directory]::Exists($parent)){throw "Refusing unknown output directory: $parent"}
    [System.IO.File]::WriteAllText($fullPath,$json,(New-Object System.Text.UTF8Encoding($false)))
}
$summary=[ordered]@{type=$observation.type;taskManagerPid=$pidValue;originalTab=$original.name;
    originalTabRestored=$tabRestored;minimizationRestored=$minimizationRestored;
    rawUiTreeItems=$matches.Count;rows=$rows.Count;stableReferencePids=$stable.Count;
    matchedStableRows=$matched;uniqueCandidatePids=$unique.Count;unparseableRows=$unparseable;
    missingEligibleStablePids=$missingEligible.Count;uiOnlyCandidatePids=$uiaOnly.Count;
    durationMs=$observation['durationMs'];outputPath=$OutputPath}
$summary|ConvertTo-Json -Compress
