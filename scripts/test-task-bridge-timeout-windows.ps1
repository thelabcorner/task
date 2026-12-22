# Non-destructive negative-path bridge smoke on Windows: compile a benign fake
# Task.exe with a responsive visible window but NO frontend readiness ACK.
# Run the real bridge against it in an isolated directory, observe its bounded
# timeout, child-only cleanup, and genuine OEM fallback. No IFEO edits.
param(
    [string]$BridgePath = (Join-Path $PSScriptRoot '..\src-tauri\target\x86_64-pc-windows-msvc\release\TaskManagerBridge.exe')
)
$ErrorActionPreference = 'Stop'
# The HKLM: provider in a 32-bit PowerShell host is WOW64-redirected to
# Wow6432Node, where the 64-bit taskmgr.exe IFEO key does not live; refuse.
if (-not [Environment]::Is64BitProcess) {
    throw 'Requires 64-bit Windows PowerShell: under a 32-bit host the HKLM: provider reads Wow6432Node and would miss the live 64-bit taskmgr.exe IFEO Debugger.'
}
$sourceBridge = [IO.Path]::GetFullPath($BridgePath)
if (!(Test-Path -LiteralPath $sourceBridge -PathType Leaf)) { throw "Missing bridge: $sourceBridge" }
$ifeo = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe'
$originalDebugger = $null
if (Test-Path -LiteralPath $ifeo) {
    $originalDebugger = (Get-ItemProperty -LiteralPath $ifeo -ErrorAction Stop).Debugger
}
if ($originalDebugger) { throw "Active IFEO debugger present; refusing test: $originalDebugger" }

$dir = Join-Path (Get-Location) ('artifacts\bridge-timeout-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$bridge = Join-Path $dir 'TaskManagerBridge.exe'
$fake = Join-Path $dir 'Task.exe'
Copy-Item -LiteralPath $sourceBridge -Destination $bridge
if ((Get-FileHash $bridge).Hash -ne (Get-FileHash $sourceBridge).Hash) { throw 'Bridge copy hash mismatch' }
$code = @'
using System;
using System.Windows.Forms;
public static class FakeTaskWithoutReadiness {
    [STAThread]
    public static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Form form = new Form();
        form.Text = "FAKE Task (readiness negative test)";
        form.Width = 400;
        form.Height = 160;
        Application.Run(form);
    }
}
'@
Add-Type -TypeDefinition $code -OutputAssembly $fake -OutputType WindowsApplication -ReferencedAssemblies @('System.dll','System.Windows.Forms.dll','System.Drawing.dll') -ErrorAction Stop
if (!(Test-Path -LiteralPath $fake)) { throw 'Fake Task.exe compilation failed' }

$beforeOem = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" | ForEach-Object ProcessId)
$start = New-Object System.Diagnostics.ProcessStartInfo
$start.FileName = $bridge
$start.WorkingDirectory = $dir
$start.Arguments = '--task-ifeo-bridge "' + (Join-Path $env:WINDIR 'System32\Taskmgr.exe') + '"'
$start.UseShellExecute = $false
$start.CreateNoWindow = $true
# Do not pipe stderr: spawned Task.exe may retain an inherited pipe handle.
$start.RedirectStandardError = $false
$p = New-Object System.Diagnostics.Process
$p.StartInfo = $start
$clock = [Diagnostics.Stopwatch]::StartNew()
[void]$p.Start()
$fakePid = $null
$responsive = $false
while (!$p.HasExited -and $clock.Elapsed.TotalSeconds -lt 17) {
    $fakeProcesses = @(Get-CimInstance Win32_Process -Filter "Name='Task.exe'" |
        Where-Object { $_.ExecutablePath -and
            [string]::Equals($_.ExecutablePath, $fake, [StringComparison]::OrdinalIgnoreCase) })
    foreach ($entry in $fakeProcesses) {
        $fakePid = [int]$entry.ProcessId
        $live = Get-Process -Id $entry.ProcessId -ErrorAction SilentlyContinue
        if ($live -and $live.MainWindowHandle -ne 0 -and $live.Responding) { $responsive = $true }
    }
    Start-Sleep -Milliseconds 130
}
$timeout = !$p.WaitForExit(1000)
if ($timeout) { try { $p.Kill() } catch {} }
$exitCode = if ($timeout) { $null } else { $p.ExitCode }
$clock.Stop()
$p.Dispose()

$remainingFake = @(Get-CimInstance Win32_Process -Filter "Name='Task.exe'" |
    Where-Object { $_.ExecutablePath -and
        [string]::Equals($_.ExecutablePath, $fake, [StringComparison]::OrdinalIgnoreCase) })
$afterOem = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" | ForEach-Object ProcessId)
$newOem = @($afterOem | Where-Object { $_ -notin $beforeOem })
$close = @()
foreach ($oemPid in $newOem) {
    $oem = Get-Process -Id $oemPid -ErrorAction SilentlyContinue
    if ($oem -and $oem.Path -like "$env:WINDIR\System32\*") {
        $close += [pscustomobject]@{ Pid = $oemPid; Requested = $oem.CloseMainWindow() }
    }
}
$laterDebugger = $null
if (Test-Path -LiteralPath $ifeo) { $laterDebugger = (Get-ItemProperty -LiteralPath $ifeo -ErrorAction Stop).Debugger }
$unchanged = [string]::Equals([string]$originalDebugger, [string]$laterDebugger, [StringComparison]::Ordinal)
$duration = [math]::Round($clock.Elapsed.TotalSeconds, 2)
$passed = !$timeout -and $exitCode -eq 0 -and $unchanged -and $responsive -and
    $fakePid -and $remainingFake.Count -eq 0 -and $newOem.Count -ge 1 -and
    $duration -ge 9 -and $duration -le 16
[pscustomobject]@{
    kind = 'task-bridge-responsive-window-without-ack'
    passed = $passed
    bridgeExit = $exitCode
    durationSeconds = $duration
    createdFakeTaskPid = $fakePid
    fakeWindowWasResponsive = $responsive
    fakeTaskTerminated = ($remainingFake.Count -eq 0)
    newGenuineTaskmgrPids = $newOem
    requestedOEMClose = $close
    registryUnchanged = $unchanged
    artifactDirectory = $dir
} | ConvertTo-Json -Depth 5
if (!$passed) { exit 1 }