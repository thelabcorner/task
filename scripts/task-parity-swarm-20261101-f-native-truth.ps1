#Requires -Version 7.0
<#
.SYNOPSIS
  F — bounded, read-only Windows differential-counter probe for Task's CPU
  semantics. Independent of Task.exe and of Windows Task Manager.

.DESCRIPTION
  Task derives process CPU from one NtQuerySystemInformation system-process
  snapshot per tick (kernel cumulative processor time) and derives whole-machine
  CPU from kernel idle/kernel/user counters. Those two claims are the semantic
  foundation of every Processes/Performance CPU number, so F verifies them
  against *different* Windows providers rather than against Task itself:

    * GetSystemTimes (kernel32) vs PDH `\Processor Information(_Total)\% Processor Time`
    * PDH `% Processor Utility` reported separately, never substituted for Time
    * a disposable CPU-burning child's GetProcessTimes cumulative CPU vs PDH
      `\Process V2(<name>:<pid>)\% Processor Time`, identity-checked every sample

  Safety envelope:
    * only this script's own child process is observed; no user process, no
      Task.exe and no Taskmgr.exe is opened, focused, enumerated or terminated;
    * PDH is read-only (`Get-Counter`); no registry, service, IFEO or OS
      configuration is touched;
    * the child is force-stopped and reaped in a finally block, and the script
      fails if it cannot prove the child is gone.

  This is counter-semantics evidence. It is NOT Task Manager GUI parity, NOT
  WebView2/desktop acceptance, and NOT an installed-beta certificate.

.EXAMPLE
  pwsh -NoProfile -File scripts/task-parity-swarm-20261101-f-native-truth.ps1 -Samples 5
#>
[CmdletBinding()]
param(
    [ValidateRange(3, 30)][int]$Samples = 5,
    [ValidateRange(1, 5)][int]$IntervalSeconds = 1,
    [ValidateRange(4, 30)][int]$BurnerSeconds = 7,
    [switch]$JsonLines
)
Set-StrictMode -Version Latest
$ErrorActionPreference = 'Stop'
trap {
    Write-Host ("F-PROBE-FAILURE line {0}: {1}" -f $_.InvocationInfo.ScriptLineNumber, $_.Exception.Message)
    exit 1
}

function Get-Percentile {
    param([double[]]$Values, [double]$Percentile)
    if ($null -eq $Values -or $Values.Count -eq 0) { return $null }
    # @() matters: Sort-Object returns a scalar for a single-element pipeline,
    # and StrictMode rejects .Count on a scalar.
    $sorted = @($Values | Sort-Object)
    $index = [Math]::Min($sorted.Count - 1, [Math]::Max(0, [int][Math]::Ceiling($Percentile / 100.0 * $sorted.Count) - 1))
    return [Math]::Round($sorted[$index], 4)
}

function Get-Median {
    param([double[]]$Values)
    if ($null -eq $Values -or $Values.Count -eq 0) { return $null }
    $sorted = @($Values | Sort-Object)
    $middle = [int][Math]::Floor($sorted.Count / 2)
    if ($sorted.Count % 2 -eq 1) { return [Math]::Round($sorted[$middle], 4) }
    return [Math]::Round(($sorted[$middle - 1] + $sorted[$middle]) / 2.0, 4)
}

if (-not $IsWindows) {
    @{ type = 'blocked'; reason = 'Windows-only: GetSystemTimes/PDH differential requires win32' } | ConvertTo-Json -Compress
    exit 1
}

Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class FNativeTruth {
    [StructLayout(LayoutKind.Sequential)]
    public struct FILETIME { public uint Low; public uint High; }
    [DllImport("kernel32.dll", SetLastError = true)]
    public static extern bool GetSystemTimes(out FILETIME idle, out FILETIME kernel, out FILETIME user);
    public static ulong ToUInt64(FILETIME value) { return ((ulong)value.High << 32) | value.Low; }
}
'@

function Get-SystemCumulativeTimes {
    $idle = New-Object FNativeTruth+FILETIME
    $kernel = New-Object FNativeTruth+FILETIME
    $user = New-Object FNativeTruth+FILETIME
    if (-not [FNativeTruth]::GetSystemTimes([ref]$idle, [ref]$kernel, [ref]$user)) {
        throw 'GetSystemTimes failed'
    }
    [pscustomobject]@{
        idle   = [FNativeTruth]::ToUInt64($idle)
        kernel = [FNativeTruth]::ToUInt64($kernel)
        user   = [FNativeTruth]::ToUInt64($user)
    }
}

$cores = [Environment]::ProcessorCount
$os = Get-CimInstance -ClassName Win32_OperatingSystem -ErrorAction SilentlyContinue
$environment = [ordered]@{
    osCaption  = if ($os) { $os.Caption } else { 'unknown' }
    build      = if ($os) { $os.BuildNumber } else { 'unknown' }
    version    = if ($os) { $os.Version } else { 'unknown' }
    logicalCpus = $cores
    powerShell = $PSVersionTable.PSVersion.ToString()
    definition = 'kernel cumulative processor time normalised by wall clock and logical CPU count'
    notMeasured = @(
        'Windows Task Manager GUI values (Taskmgr.exe was not launched or inspected)',
        'WebView2/desktop rendering, UIA and installed-package behaviour',
        'per-process CPU Utility (Task does not claim a per-process Utility)'
    )
}

# --- disposable CPU burner -------------------------------------------------
$burnerScript = @"
`$deadline = [DateTime]::UtcNow.AddSeconds($BurnerSeconds)
`$spin = 0L
while ([DateTime]::UtcNow -lt `$deadline) {
    for (`$i = 0; `$i -lt 20000; `$i++) { `$spin += `$i }
}
"@
$encoded = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($burnerScript))
$child = $null
$childPid = 0
$childStartTime = $null
$collected = @()
$identityLost = $false
$childPdhPath = $null
$counterError = $null
$pdhWarnings = 0

try {
    $child = Start-Process -FilePath (Get-Command pwsh).Source -PassThru -WindowStyle Hidden `
        -ArgumentList '-NoProfile', '-NonInteractive', '-EncodedCommand', $encoded
    $childPid = $child.Id
    $live = Get-Process -Id $childPid -ErrorAction Stop
    $childStartTime = $live.StartTime.ToUniversalTime()

    $systemTimePath = '\Processor Information(_Total)\% Processor Time'
    $systemUtilityPath = '\Processor Information(_Total)\% Processor Utility'
    $counterPaths = @($systemTimePath, $systemUtilityPath)

    $processPaths = @()
    # A brand-new process may not have a PDH instance yet; poll briefly instead
    # of declaring the child comparison unavailable on the first attempt.
    for ($attempt = 0; $attempt -lt 6 -and $processPaths.Count -eq 0; $attempt++) {
        try {
            $processPaths = @(
                (Get-Counter -ListSet 'Process V2' -ErrorAction Stop).PathsWithInstances |
                    Where-Object { $_ -match ('\:' + $childPid + '\)\\% Processor Time$') }
            )
        } catch { $processPaths = @() }
        if ($processPaths.Count -eq 0) { Start-Sleep -Milliseconds 250 }
    }
    if ($processPaths.Count -gt 0) {
        $childPdhPath = $processPaths[0]
        $counterPaths = @($counterPaths + $childPdhPath)
    }

    $previousSystem = Get-SystemCumulativeTimes
    $firstSystem = $previousSystem
    $previousCpuSeconds = (Get-Process -Id $childPid -ErrorAction Stop).CPU
    $stopwatch = [Diagnostics.Stopwatch]::StartNew()
    $totalWall = 0.0

    $pathsArray = [string[]]$counterPaths
    $counterError = $null
    for ($index = 0; $index -lt $Samples; $index++) {
        $counter = $null
        try {
            $counter = Get-Counter -Counter $pathsArray -MaxSamples 1 -ErrorAction Stop
        } catch {
            # A fresh PDH instance legitimately returns "no data" for its first
            # sample. Treat it as a counted, reported warning rather than
            # aborting a run that already produced usable matched samples.
            $pdhWarnings += 1
            Write-Verbose "PDH sample unavailable: $($_.Exception.Message)"
            $stopwatch.Stop()
            break
        }
        $stopwatch.Stop()
        $wallSeconds = $stopwatch.Elapsed.TotalSeconds
        $currentSystem = Get-SystemCumulativeTimes
        $live = Get-Process -Id $childPid -ErrorAction SilentlyContinue
        if (-not $live) {
            # The burner finished its budget; stop sampling rather than report a
            # fabricated 0% for a process that no longer exists.
            $identityLost = $true
            break
        }
        $currentStart = $live.StartTime.ToUniversalTime()
        if ($currentStart -ne $childStartTime) {
            $identityLost = $true
            break
        }
        $cpuSeconds = $live.CPU

        $values = @{}
        foreach ($item in $counter.CounterSamples) {
            $values[$item.Path.ToLowerInvariant()] = [double]$item.CookedValue
        }
        $hostPrefix = '\\' + $env:COMPUTERNAME.ToLowerInvariant()
        $systemTimeKey = ($hostPrefix + $systemTimePath).ToLowerInvariant()
        $systemUtilityKey = ($hostPrefix + $systemUtilityPath).ToLowerInvariant()

        $idleDelta = [double]($currentSystem.idle - $previousSystem.idle)
        $kernelDelta = [double]($currentSystem.kernel - $previousSystem.kernel)
        $userDelta = [double]($currentSystem.user - $previousSystem.user)
        $totalDelta = $kernelDelta + $userDelta
        $nativeTimePercent = if ($totalDelta -gt 0) {
            [Math]::Round((1.0 - ($idleDelta / $totalDelta)) * 100.0, 4)
        } else { $null }

        $childKernelPercent = $null
        if ($wallSeconds -gt 0 -and $cpuSeconds -ge $previousCpuSeconds) {
            $childKernelPercent = [Math]::Round(
                (($cpuSeconds - $previousCpuSeconds) / $wallSeconds) / $cores * 100.0, 4)
        }
        $childPdhMachinePercent = $null
        if ($childPdhPath) {
            $childKey = ($hostPrefix + $childPdhPath).ToLowerInvariant()
            if ($values.ContainsKey($childKey)) {
                $childPdhMachinePercent = [Math]::Round($values[$childKey] / $cores, 4)
            }
        }

        $collected += [pscustomobject]@{
                index                        = $index
                wallSeconds                  = [Math]::Round($wallSeconds, 4)
                nativeSystemTimePercent      = $nativeTimePercent
                pdhSystemTimePercent         = if ($values.ContainsKey($systemTimeKey)) { [Math]::Round($values[$systemTimeKey], 4) } else { $null }
                pdhSystemUtilityPercent      = if ($values.ContainsKey($systemUtilityKey)) { [Math]::Round($values[$systemUtilityKey], 4) } else { $null }
                childKernelMachinePercent    = $childKernelPercent
                childPdhMachinePercent       = $childPdhMachinePercent
            }

        $previousSystem = $currentSystem
        $previousCpuSeconds = $cpuSeconds
        $totalWall += $wallSeconds
        if ($index -lt $Samples - 1) {
            $stopwatch.Restart()
        }
    }
} catch {
    # Never swallow a probe failure: report the exact statement so a reader can
    # tell a missing counter apart from a scripting defect.
    $counterError = "probe failure at line $($_.InvocationInfo.ScriptLineNumber): $($_.Exception.Message)"
    Write-Warning $counterError
} finally {
    if ($childPid -gt 0) {
        $remaining = Get-Process -Id $childPid -ErrorAction SilentlyContinue
        if ($remaining) {
            try { Stop-Process -Id $childPid -Force -ErrorAction Stop } catch { }
            try { Wait-Process -Id $childPid -Timeout 10 -ErrorAction Stop } catch { }
        }
    }
}

$reaped = -not (Get-Process -Id $childPid -ErrorAction SilentlyContinue)
$systemDiffs = @()
$childDiffs = @()
$utilityDiffs = @()
$pdhTimeSeries = @()
foreach ($sample in $collected) {
    if ($null -ne $sample.nativeSystemTimePercent -and $null -ne $sample.pdhSystemTimePercent) {
        $systemDiffs += [Math]::Abs($sample.nativeSystemTimePercent - $sample.pdhSystemTimePercent)
    }
    if ($null -ne $sample.pdhSystemTimePercent) { $pdhTimeSeries += [double]$sample.pdhSystemTimePercent }
    if ($null -ne $sample.pdhSystemUtilityPercent -and $null -ne $sample.pdhSystemTimePercent) {
        $utilityDiffs += [Math]::Abs($sample.pdhSystemUtilityPercent - $sample.pdhSystemTimePercent)
    }
    if ($null -ne $sample.childKernelMachinePercent -and $null -ne $sample.childPdhMachinePercent) {
        $childDiffs += [Math]::Abs($sample.childKernelMachinePercent - $sample.childPdhMachinePercent)
    }
}

$report = [ordered]@{
    type        = 'f-native-truth'
    ok          = ($collected.Count -ge 3 -and -not $identityLost -and $reaped -and $null -eq $counterError)
    pdhWarnings = $pdhWarnings
    environment = $environment
    child       = [ordered]@{
        pid          = $childPid
        pdhPath      = $childPdhPath
        identityLost = $identityLost
        reaped       = $reaped
    }
    counterError = if ($null -ne $counterError) { $counterError } else { $null }
    comparisons = [ordered]@{
        wholeRunNativeVsPdhTime = [ordered]@{
            nativePercent = if ($totalWall -gt 0) {
                # GetSystemTimes documents that kernel time INCLUDES idle time,
                # so total CPU = kernel + user and busy = total - idle.
                $idleTotal = [double]($previousSystem.idle - $firstSystem.idle)
                $totalDelta = [double](($previousSystem.kernel - $firstSystem.kernel) + ($previousSystem.user - $firstSystem.user))
                if ($totalDelta -gt 0) {
                    [Math]::Round((($totalDelta - $idleTotal) / $totalDelta) * 100.0, 4)
                } else { $null }
            } else { $null }
            pdhMeanPercent = if ($pdhTimeSeries.Count -gt 0) {
                [Math]::Round(($pdhTimeSeries | Measure-Object -Average).Average, 4)
            } else { $null }
            note = 'whole-run means avoid per-sample window misalignment; they are not a per-instance time-series identity'
        }
        nativeSystemVsPdhTime = [ordered]@{
            matched     = $systemDiffs.Count
            medianAbsPP = Get-Median -Values $systemDiffs
            p95AbsPP    = Get-Percentile -Values $systemDiffs -Percentile 95
            maxAbsPP    = if ($systemDiffs.Count) { [Math]::Round(($systemDiffs | Measure-Object -Maximum).Maximum, 4) } else { $null }
            note        = 'per-sample differences include unsynchronised PDH/NT windows; read the whole-run means for agreement'
        }
        pdhUtilityVsPdhTime = [ordered]@{
            matched      = $utilityDiffs.Count
            medianAbsPP  = Get-Median -Values $utilityDiffs
            maxAbsPP     = if ($utilityDiffs.Count) { [Math]::Round(($utilityDiffs | Measure-Object -Maximum).Maximum, 4) } else { $null }
            interpretation = 'Utility and Time are different quantities; a nonzero gap is expected and must never be relabelled'
        }
        childKernelVsPdhProcessV2 = [ordered]@{
            matched     = $childDiffs.Count
            medianAbsPP = Get-Median -Values $childDiffs
            p95AbsPP    = Get-Percentile -Values $childDiffs -Percentile 95
            note        = 'PDH and GetProcessTimes integrate over slightly offset windows; equality is not expected sample by sample'
        }
    }
    samples     = $collected
    classification = if ($collected.Count -ge 3 -and -not $identityLost -and $reaped -and $null -eq $counterError) {
        'PASS: independent Windows counter semantics measured on a disposable child; Task Manager GUI parity remains UNVERIFIED'
    } else {
        'BLOCKED: the bounded probe did not complete; no counter or parity claim is made'
    }
}

if ($JsonLines) {
    foreach ($sample in $collected) { $sample | ConvertTo-Json -Compress }
}
$report | ConvertTo-Json -Depth 6
if ($report.ok) { exit 0 } else { exit 1 }
