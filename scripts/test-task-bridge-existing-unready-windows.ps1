# Reproduces an existing responsive Task.exe that never completed the frontend
# readiness handshake. Bridge must not reuse it or claim success without OEM.
# Isolated: no install, IFEO edits, UAC, or user-process termination.
param(
    [string]$BridgePath = (Join-Path $PSScriptRoot '..\src-tauri\target\x86_64-pc-windows-msvc\release\TaskManagerBridge.exe')
)
$ErrorActionPreference = 'Stop'
# The HKLM: provider in a 32-bit PowerShell host is WOW64-redirected to
# Wow6432Node, where the 64-bit taskmgr.exe IFEO key does not live; refuse.
if (-not [Environment]::Is64BitProcess) {
    throw 'Requires 64-bit Windows PowerShell: under a 32-bit host the HKLM: provider reads Wow6432Node and would miss the live 64-bit taskmgr.exe IFEO Debugger.'
}
$bridgeSource = [IO.Path]::GetFullPath($BridgePath)
if (!(Test-Path -LiteralPath $bridgeSource -PathType Leaf)) { throw 'Release bridge missing' }
$key = 'HKLM:\SOFTWARE\Microsoft\Windows NT\CurrentVersion\Image File Execution Options\taskmgr.exe'
$initialDebugger = $null
if (Test-Path -LiteralPath $key) {
    $initialDebugger = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).Debugger
}
if ($initialDebugger) { throw "Active IFEO found; refusing isolated test: $initialDebugger" }

$dir = Join-Path (Get-Location) ('artifacts\bridge-existing-unready-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $dir -Force | Out-Null
$bridge = Join-Path $dir 'TaskManagerBridge.exe'
$fake = Join-Path $dir 'Task.exe'
Copy-Item -LiteralPath $bridgeSource -Destination $bridge
if ((Get-FileHash $bridge).Hash -ne (Get-FileHash $bridgeSource).Hash) {
    throw 'Bridge copy failed hash check'
}
$source = @'
using System;
using System.Windows.Forms;
public static class FakeTaskNoReadyMarker {
    [STAThread]
    public static void Main() {
        Application.EnableVisualStyles();
        Application.SetCompatibleTextRenderingDefault(false);
        Form form = new Form();
        form.Text = "FAKE Task without frontend readiness";
        form.Width = 440;
        form.Height = 165;
        Application.Run(form);
    }
}
'@
Add-Type -TypeDefinition $source -OutputAssembly $fake -OutputType WindowsApplication -ReferencedAssemblies @('System.dll','System.Windows.Forms.dll','System.Drawing.dll') -ErrorAction Stop
$fakeProcess = Start-Process -FilePath $fake -WorkingDirectory $dir -PassThru
$fakeWasResponsive = $false
for ($i = 0; $i -lt 40; $i++) {
    $alive = Get-Process -Id $fakeProcess.Id -ErrorAction SilentlyContinue
    if ($alive -and $alive.MainWindowHandle -ne 0 -and $alive.Responding) {
        $fakeWasResponsive = $true
        break
    }
    Start-Sleep -Milliseconds 125
}
if (!$fakeWasResponsive) { throw 'Fake Task window did not become responsive' }
$beforeOem = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" -ErrorAction Stop |
    ForEach-Object ProcessId)

$info = New-Object System.Diagnostics.ProcessStartInfo
$info.FileName = $bridge
$info.WorkingDirectory = $dir
$info.Arguments = '--task-ifeo-bridge "' + (Join-Path $env:WINDIR 'System32\Taskmgr.exe') + '"'
$info.UseShellExecute = $false
$info.CreateNoWindow = $true
$info.RedirectStandardError = $false
$proc = New-Object System.Diagnostics.Process
$proc.StartInfo = $info
$timer = [Diagnostics.Stopwatch]::StartNew()
[void]$proc.Start()
$exited = $proc.WaitForExit(14000)
if (!$exited) { try { $proc.Kill() } catch {} }
$bridgeExit = if ($exited) { $proc.ExitCode } else { $null }
$timer.Stop()
$proc.Dispose()
Start-Sleep -Milliseconds 350
$afterOem = @(Get-CimInstance Win32_Process -Filter "Name='Taskmgr.exe'" -ErrorAction Stop |
    ForEach-Object ProcessId)
$createdOemPids = @($afterOem | Where-Object { $_ -notin $beforeOem })
$fakeAfter = Get-Process -Id $fakeProcess.Id -ErrorAction SilentlyContinue
$fakeStillThere = $null -ne $fakeAfter
$closeFake = $false
if ($fakeAfter -and $fakeAfter.Path -and
    [string]::Equals($fakeAfter.Path, $fake, [StringComparison]::OrdinalIgnoreCase)) {
    $closeFake = $fakeAfter.CloseMainWindow()
}
$closedOem = @()
foreach ($createdPid in $createdOemPids) {
    $oem = Get-Process -Id $createdPid -ErrorAction SilentlyContinue
    if ($oem -and $oem.Path -like "$env:WINDIR\System32\*") {
        $closedOem += [pscustomobject]@{ pid = $createdPid; closeRequested = $oem.CloseMainWindow() }
    }
}
$laterDebugger = $null
if (Test-Path -LiteralPath $key) {
    $laterDebugger = (Get-ItemProperty -LiteralPath $key -ErrorAction Stop).Debugger
}
$registryUnchanged = [string]::Equals([string]$initialDebugger, [string]$laterDebugger, [StringComparison]::Ordinal)
$passed = $fakeWasResponsive -and $exited -and $bridgeExit -eq 0 -and
    $fakeStillThere -and $createdOemPids.Count -gt 0 -and $registryUnchanged
[pscustomobject]@{
    kind = 'task-bridge-existing-responsive-without-frontend-ready-marker'
    passed = $passed
    fakeWasResponsive = $fakeWasResponsive
    fakeRemainedUntouchedBeforeClose = $fakeStillThere
    fakeCloseRequested = $closeFake
    bridgeExit = $bridgeExit
    bridgeElapsedSeconds = [math]::Round($timer.Elapsed.TotalSeconds, 2)
    newOemPids = $createdOemPids
    closedOem = $closedOem
    registryUnchanged = $registryUnchanged
    artifactDirectory = $dir
} | ConvertTo-Json -Depth 5
if (!$passed) { exit 1 }