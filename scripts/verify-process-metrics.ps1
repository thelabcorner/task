#Requires -Version 5.1
<#
.SYNOPSIS
  Read-only independent PDH reference for Task's per-PID CPU-time and memory counters.
.DESCRIPTION
  Windows 11 Process V2 counter instance names include the PID (e.g. junie:45444).
  Unlike the legacy Process counterset, multiple instances with the same image
  name are not accidentally interchanged when one process exits.
  It is NOT a per-process CPU Utility reference and is not synchronized with
  Task's NT query midpoint. Compare settled, matched-PID runs only.
.EXAMPLE
  .\scripts\verify-process-metrics.ps1 -TargetPid 45444 -Samples 20
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory=$true)][ValidateRange(5, 4294967295)][uint32]$TargetPid,
    [ValidateRange(2, 120)][int]$Samples = 20,
    [ValidateRange(1, 5)][int]$IntervalSeconds = 1
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$target = Get-Process -Id $TargetPid -ErrorAction Stop
$originalStart = $target.StartTime.ToUniversalTime()
$instances = (Get-Counter -ListSet 'Process V2' -ErrorAction Stop).PathsWithInstances
$path = $instances | Where-Object {
    $_ -match '^\\Process V2\(' -and
    $_ -match ('\:' + $TargetPid + '\)\\% Processor Time$')
} | Select-Object -First 1
if (-not $path) {
    throw 'Windows Process V2 counter for the requested PID was not found. Verify Windows version and permissions.'
}
$base = $path.Substring(0, $path.Length - '\% Processor Time'.Length)
$cpuCount = [Environment]::ProcessorCount
$counterPaths = @(
    $path,
    ($base + '\Working Set - Private'),
    '\Processor Information(_Total)\% Processor Utility',
    '\Processor Information(_Total)\% Processor Time'
)
@{
    type = 'configuration'
    targetPid = $TargetPid
    targetName = $target.ProcessName
    startTimeUtc = $originalStart.ToString('o')
    logicalCpus = $cpuCount
    processCounter = $path
    definition = 'Process V2 % Processor Time is per-logical-processor; divide by logicalCpus for Task machine-normalized CPU.'
    warning = 'Total Processor Utility does not measure this individual PID. PDH and NT samples have different, unsynchronized sampling windows.'
} | ConvertTo-Json -Compress
$sequence = 0
try {
Get-Counter -Counter $counterPaths -SampleInterval $IntervalSeconds -MaxSamples $Samples -ErrorAction Stop |
ForEach-Object {
    $counter = $_
    $live = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if (-not $live -or $live.StartTime.ToUniversalTime() -ne $originalStart) {
        throw 'TASK_AUDIT_IDENTITY_LOST'
    }
    $values = @{}
    foreach ($item in $counter.CounterSamples) {
        $values[$item.Path.ToLowerInvariant()] = [double]$item.CookedValue
    }
    $hostPrefix = '\\' + $env:COMPUTERNAME.ToLowerInvariant()
    $cpuPath = ($hostPrefix + $path).ToLowerInvariant()
    $memPath = ($hostPrefix + $base + '\Working Set - Private').ToLowerInvariant()
    $utilityPath = ($hostPrefix + '\Processor Information(_Total)\% Processor Utility').ToLowerInvariant()
    $timePath = ($hostPrefix + '\Processor Information(_Total)\% Processor Time').ToLowerInvariant()
    if (-not $values.ContainsKey($cpuPath) -or -not $values.ContainsKey($memPath)) {
        @{ type = 'unavailable'; index = $sequence; targetPid = $TargetPid } | ConvertTo-Json -Compress
        return
    }
    @{
        type = 'sample'
        index = $sequence
        timestampUtc = $counter.Timestamp.ToUniversalTime().ToString('o')
        pid = $TargetPid
        cpuMachinePercent = $values[$cpuPath] / $cpuCount
        cpuRawProcessV2Percent = $values[$cpuPath]
        privateWorkingSetBytes = [long]$values[$memPath]
        systemProcessorUtilityPercent = $(if($values.ContainsKey($utilityPath)){$values[$utilityPath]}else{$null})
        systemProcessorTimePercent = $(if($values.ContainsKey($timePath)){$values[$timePath]}else{$null})
    } | ConvertTo-Json -Compress
    $sequence++
}
} catch {
    $live = Get-Process -Id $TargetPid -ErrorAction SilentlyContinue
    if ($_.Exception.Message -eq 'TASK_AUDIT_IDENTITY_LOST' -or -not $live -or
        $live.StartTime.ToUniversalTime() -ne $originalStart) {
        @{ type = 'identity-lost'; index = $sequence; targetPid = $TargetPid;
           reason = 'Target exited or PID identity changed during PDH collection' } | ConvertTo-Json -Compress
        return
    }
    throw
}
