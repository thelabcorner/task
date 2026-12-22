# Windows-only, no-registry-write integration falsifier for same-install
# concurrent IFEO launches. The former check-then-spawn implementation produced
# two Task.exe PIDs when two bridges were started together.
#
# Each round starts two short-lived bridges as close together as possible,
# requires exactly one new responsive Task instance, and requests normal window
# close ONLY for Task/OEM processes created by that round.
param(
    [string]$BridgePath = (Join-Path $PSScriptRoot '..\src-tauri\target\x86_64-pc-windows-msvc\release\TaskManagerBridge.exe'),
    [ValidateRange(1, 12)][int]$Rounds = 3
)
$ErrorActionPreference = 'Stop'
# The HKLM: provider in a 32-bit PowerShell host is WOW64-redirected to
# Wow6432Node, where the 64-bit taskmgr.exe IFEO key does not live; refuse.
if (-not [Environment]::Is64BitProcess) {
    throw 'Requires 64-bit Windows PowerShell: under a 32-bit host the HKLM: provider reads Wow6432Node and would miss the live 64-bit taskmgr.exe IFEO Debugger.'
}
$bridge = [IO.Path]::GetFullPath($BridgePath)
$dir = [IO.Path]::GetDirectoryName($bridge)
$task = [IO.Path]::GetFullPath((Join-Path $dir 'Task.exe'))
if (!(Test-Path -LiteralPath $bridge) -or !(Test-Path -LiteralPath $task)) {
    throw 'Both Task.exe and TaskManagerBridge.exe must exist as siblings'
}
$reg = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe'
$beforeDebugger = $null
if (Test-Path -LiteralPath $reg) { $beforeDebugger = (Get-ItemProperty -LiteralPath $reg -ErrorAction Stop).Debugger }
if ($beforeDebugger) { throw "Active IFEO detected. Refusing test: $beforeDebugger" }

function Get-OurTask {
    @(Get-CimInstance Win32_Process -Filter "Name='Task.exe'" -ErrorAction Stop |
        Where-Object { $_.ExecutablePath -and [string]::Equals(
            $_.ExecutablePath, $task, [StringComparison]::OrdinalIgnoreCase) })
}
function Invoke-NewBridgeProcess {
    $info = New-Object System.Diagnostics.ProcessStartInfo
    $info.FileName = $bridge
    $info.WorkingDirectory = $dir
    $info.Arguments = '--task-ifeo-bridge "' + (Join-Path $env:WINDIR 'System32\Taskmgr.exe') + '"'
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    # Never redirect stderr: Task.exe may inherit a pipe that stays open
    # after the bridge exits and block the harness waiting for EOF.
    $info.RedirectStandardError = $false
    $process = New-Object System.Diagnostics.Process
    $process.StartInfo = $info
    [void]$process.Start()
    return $process
}
function Request-Close-OnlyCreated {
    param([int[]]$TaskPids, [int[]]$OemPids)
    foreach ($createdPid in @($TaskPids)) {
        $p = Get-Process -Id $createdPid -ErrorAction SilentlyContinue
        if ($p -and $p.Path -and [string]::Equals(
            $p.Path, $task, [StringComparison]::OrdinalIgnoreCase)) {
            [void]$p.CloseMainWindow()
        }
    }
    foreach ($createdPid in @($OemPids)) {
        $p = Get-Process -Id $createdPid -ErrorAction SilentlyContinue
        if ($p -and $p.Path -like "$env:WINDIR\System32\*") {
            [void]$p.CloseMainWindow()
        }
    }
}

$results = @()
for ($round = 1; $round -le $Rounds; $round++) {
    if (@(Get-OurTask).Count -ne 0) {
        throw "Another Task from this release directory is still running before round $round"
    }
    $beforeOem = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" -ErrorAction Stop |
        ForEach-Object ProcessId)
    $a = $null
    $b = $null
    $createdTaskPids = @()
    $createdOemPids = @()
    try {
        $a = Invoke-NewBridgeProcess
        $b = Invoke-NewBridgeProcess
        $aExited = $a.WaitForExit(18000)
        $bExited = $b.WaitForExit(18000)
        if (!$aExited) { try { $a.Kill() } catch {} }
        if (!$bExited) { try { $b.Kill() } catch {} }
        $aCode = if ($aExited) { $a.ExitCode } else { $null }
        $bCode = if ($bExited) { $b.ExitCode } else { $null }
        Start-Sleep -Milliseconds 400
        $createdTaskPids = @(Get-OurTask | ForEach-Object ProcessId)
        $afterOem = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" -ErrorAction Stop |
            ForEach-Object ProcessId)
        $createdOemPids = @($afterOem | Where-Object { $_ -notin $beforeOem })
        $good = $aExited -and $bExited -and $aCode -eq 0 -and $bCode -eq 0 -and
            $createdTaskPids.Count -eq 1 -and $createdOemPids.Count -eq 0
        $results += [pscustomobject]@{
            round = $round
            passed = $good
            firstBridgeExit = $aCode
            secondBridgeExit = $bCode
            taskPids = $createdTaskPids
            newOemPids = $createdOemPids
        }
    } finally {
        Request-Close-OnlyCreated -TaskPids $createdTaskPids -OemPids $createdOemPids
        if ($null -ne $a) { $a.Dispose() }
        if ($null -ne $b) { $b.Dispose() }
    }
    if (!$good) { break }
    for ($i = 0; $i -lt 30 -and @(Get-OurTask).Count -gt 0; $i++) {
        Start-Sleep -Milliseconds 150
    }
}
$afterDebugger = $null
if (Test-Path -LiteralPath $reg) { $afterDebugger = (Get-ItemProperty -LiteralPath $reg -ErrorAction Stop).Debugger }
$registryUnchanged = [string]::Equals(
    [string]$beforeDebugger, [string]$afterDebugger, [StringComparison]::Ordinal)
$allPassed = $registryUnchanged -and $results.Count -eq $Rounds -and
    @($results | Where-Object { -not $_.passed }).Count -eq 0
[pscustomobject]@{
    kind = 'task-bridge-concurrent-same-install-mutex-smoke'
    passed = $allPassed
    registryUnchanged = $registryUnchanged
    totalRounds = $Rounds
    results = $results
} | ConvertTo-Json -Depth 6
if (!$allPassed) { exit 1 }