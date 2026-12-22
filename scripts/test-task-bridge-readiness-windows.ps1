# Non-destructive native smoke test for the freshly built Task/bridge pair.
#
# This DOES NOT install, enable IFEO, change the registry or modify Taskmgr.exe.
# It starts the bridge with the same argument shape IFEO would provide, demands
# positive readiness from a new Task.exe process and real visible responsive
# HWND, and requests graceful close ONLY for processes created by this test.
#
# Requires: Windows PowerShell 5+, current release Task.exe and bridge in same
# folder, no running Task instance from that folder, and no active taskmgr IFEO.
param(
    [string]$BridgePath = (Join-Path $PSScriptRoot '..\src-tauri\target\x86_64-pc-windows-msvc\release\TaskManagerBridge.exe'),
    [int]$TimeoutSeconds = 18,
    [switch]$CloseNewWindows,
    [switch]$VerifyExistingInstance
)

$ErrorActionPreference = 'Stop'

# The HKLM: provider in a 32-bit PowerShell host is WOW64-redirected to
# Wow6432Node, where the 64-bit taskmgr.exe IFEO key does not live; refuse.
if (-not [Environment]::Is64BitProcess) {
    throw 'Requires 64-bit Windows PowerShell: under a 32-bit host the HKLM: provider reads Wow6432Node and would miss the live 64-bit taskmgr.exe IFEO Debugger.'
}

if ($TimeoutSeconds -lt 11 -or $TimeoutSeconds -gt 60) {
    throw 'TimeoutSeconds must be between 11 and 60'
}
$bridge = [IO.Path]::GetFullPath($BridgePath)
$folder = [IO.Path]::GetDirectoryName($bridge)
$task = [IO.Path]::GetFullPath((Join-Path $folder 'Task.exe'))
if (!(Test-Path -LiteralPath $bridge -PathType Leaf)) { throw "Bridge missing: $bridge" }
if (!(Test-Path -LiteralPath $task -PathType Leaf)) { throw "Task.exe missing: $task" }

$ifeoKey = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe'
$beforeDebugger = $null
if (Test-Path -LiteralPath $ifeoKey) {
    $beforeDebugger = (Get-ItemProperty -LiteralPath $ifeoKey -ErrorAction Stop).Debugger
    if ($beforeDebugger) {
        throw "Active taskmgr.exe IFEO registration detected; this test refuses to modify or depend on it: $beforeDebugger"
    }
}

if (-not ('TaskBridgeNativeSmokeWindow' -as [type])) {
    Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TaskBridgeNativeSmokeWindow {
    public delegate bool EnumProc(IntPtr hwnd, IntPtr context);
    [DllImport("user32.dll")] public static extern bool EnumWindows(EnumProc callback, IntPtr context);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll")] public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint pid);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    public static extern IntPtr SendMessageTimeoutW(IntPtr hwnd, uint message, UIntPtr wparam, IntPtr lparam, uint flags, uint timeoutMs, out UIntPtr result);
    [DllImport("user32.dll", CharSet=CharSet.Unicode)] public static extern bool PostMessageW(IntPtr hwnd, uint message, UIntPtr wparam, IntPtr lparam);
    public static IntPtr FindResponsiveWindow(uint pid) {
        IntPtr found = IntPtr.Zero;
        EnumProc proc = delegate(IntPtr hwnd, IntPtr context) {
            uint owner;
            GetWindowThreadProcessId(hwnd, out owner);
            if (owner != pid || !IsWindowVisible(hwnd)) return true;
            UIntPtr result;
            if (SendMessageTimeoutW(hwnd, 0, UIntPtr.Zero, IntPtr.Zero, 2, 300, out result) != IntPtr.Zero) {
                found = hwnd;
                return false;
            }
            return true;
        };
        EnumWindows(proc, IntPtr.Zero);
        GC.KeepAlive(proc);
        return found;
    }
    public static bool RequestClose(IntPtr hwnd) {
        return PostMessageW(hwnd, 0x0010, UIntPtr.Zero, IntPtr.Zero);
    }
}
'@
}

function Get-TaskByExpectedPath([string]$expected) {
    @(Get-CimInstance Win32_Process -Filter "Name='task.exe'" -ErrorAction Stop |
        Where-Object { $_.ExecutablePath -and
            [string]::Equals($_.ExecutablePath, $expected, [StringComparison]::OrdinalIgnoreCase) })
}

$beforeTask = @(Get-TaskByExpectedPath $task)
if ($beforeTask.Count -gt 0) {
    throw "Another Task instance already exists from this release path (PIDs: $($beforeTask.ProcessId -join ', ')). Close it first so the test can verify a *new* readiness handshake."
}
$originalTaskmgr = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" -ErrorAction Stop | ForEach-Object ProcessId)

$startInfo = New-Object System.Diagnostics.ProcessStartInfo
$startInfo.FileName = $bridge
$startInfo.WorkingDirectory = $folder
$startInfo.Arguments = '--task-ifeo-bridge "' + (Join-Path $env:WINDIR 'System32\Taskmgr.exe') + '"'
$startInfo.UseShellExecute = $false
$startInfo.CreateNoWindow = $true
# Do NOT redirect the bridge's stderr through a pipe. Task.exe inherits child
# handles; ReadToEnd would then wait for Task.exe itself to exit even after the
# bridge successfully acknowledged readiness and returned. This would make
# the smoke test measure an artificial pipe deadlock rather than readiness.
$startInfo.RedirectStandardError = $false
$process = New-Object System.Diagnostics.Process
$process.StartInfo = $startInfo
$started = $process.Start()
if (!$started) { throw 'Could not start TaskManagerBridge.exe' }

$timedOut = !$process.WaitForExit($TimeoutSeconds * 1000)
$bridgeExit = $null
if ($timedOut) {
    # Terminate only the bridge spawned by this smoke test, never a user-owned
    # Task or OEM process.
    try { $process.Kill() } catch {}
    $null = $process.WaitForExit(1000)
} else {
    $bridgeExit = $process.ExitCode
}
$process.Dispose()

Start-Sleep -Milliseconds 350
$createdTask = @(Get-TaskByExpectedPath $task)
$createdTask = @($createdTask | Where-Object { $_.ProcessId -notin @($beforeTask | ForEach-Object ProcessId) })
$currentOEM = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" -ErrorAction Stop | ForEach-Object ProcessId)
$createdOEM = @($currentOEM | Where-Object { $_ -notin $originalTaskmgr })
$afterDebugger = $null
if (Test-Path -LiteralPath $ifeoKey) {
    $afterDebugger = (Get-ItemProperty -LiteralPath $ifeoKey -ErrorAction Stop).Debugger
}
$readyWindows = @()
foreach ($entry in $createdTask) {
    $hwnd = [TaskBridgeNativeSmokeWindow]::FindResponsiveWindow([uint32]$entry.ProcessId)
    if ($hwnd -ne [IntPtr]::Zero) {
        $readyWindows += [pscustomobject]@{ Pid = [int]$entry.ProcessId; Handle = $hwnd }
    }
}

$ifeoUnchanged = [string]::Equals([string]$beforeDebugger, [string]$afterDebugger, [StringComparison]::Ordinal)
$passed = !$timedOut -and $bridgeExit -eq 0 -and $ifeoUnchanged -and
    $createdTask.Count -eq 1 -and $readyWindows.Count -ge 1 -and
    $createdOEM.Count -eq 0

# With the first real, responsive Task window still alive, invoke the bridge a
# second time. It must activate that same-install instance instead of creating
# a duplicate sampler. Perform this only when the first readiness test passed.
$secondBridgeExit = $null
$secondBridgeTimedOut = $false
$existingInstanceReused = $null
if ($VerifyExistingInstance -and $passed) {
    $second = New-Object System.Diagnostics.Process
    $second.StartInfo = $startInfo
    [void]$second.Start()
    $secondBridgeTimedOut = !$second.WaitForExit($TimeoutSeconds * 1000)
    if ($secondBridgeTimedOut) {
        try { $second.Kill() } catch {}
        $null = $second.WaitForExit(1000)
    } else {
        $secondBridgeExit = $second.ExitCode
    }
    $second.Dispose()
    Start-Sleep -Milliseconds 350
    $remainingTasks = @(Get-TaskByExpectedPath $task)
    $remainingOEM = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" -ErrorAction Stop | ForEach-Object ProcessId)
    $existingInstanceReused = !$secondBridgeTimedOut -and $secondBridgeExit -eq 0 -and
        $remainingTasks.Count -eq 1 -and
        $remainingTasks[0].ProcessId -eq $createdTask[0].ProcessId -and
        @($remainingOEM | Where-Object { $_ -notin $originalTaskmgr }).Count -eq 0
    $passed = $passed -and $existingInstanceReused
}
$closed = @()
if ($CloseNewWindows) {
    foreach ($window in $readyWindows) {
        if ([TaskBridgeNativeSmokeWindow]::RequestClose($window.Handle)) {
            $closed += $window.Pid
        }
    }
    foreach ($pid in $createdOEM) {
        $hwnd = [TaskBridgeNativeSmokeWindow]::FindResponsiveWindow([uint32]$pid)
        if ($hwnd -ne [IntPtr]::Zero -and [TaskBridgeNativeSmokeWindow]::RequestClose($hwnd)) {
            $closed += [int]$pid
        }
    }
}

$report = [pscustomobject]@{
    kind = 'task-bridge-native-readiness-smoke'
    passed = $passed
    bridgePath = $bridge
    taskPath = $task
    bridgeExit = $bridgeExit
    timedOut = $timedOut
    secondBridgeExit = $secondBridgeExit
    secondBridgeTimedOut = $secondBridgeTimedOut
    existingInstanceReused = $existingInstanceReused
    newTaskPids = @($createdTask | ForEach-Object ProcessId)
    responsiveTaskPids = @($readyWindows | ForEach-Object Pid)
    newOemPids = $createdOEM
    closeRequestedPids = $closed
    bridgeDiagnostics = 'Use console or launcher logs separately; no inherited stderr pipe'
    liveIfeoUnchanged = $ifeoUnchanged
}
$report | ConvertTo-Json -Depth 5
if (!$passed) { exit 1 }