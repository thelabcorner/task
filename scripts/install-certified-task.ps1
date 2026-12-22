# Install the already-audited, newly compiled Task NSIS backend.
# The three installer-starter variants embed this exact backend.
# Requires an elevated shell; does not modify user settings or data.
param([switch]$NoLaunch)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$variants = (Resolve-Path (Join-Path $repo '..\installer-starter\release\variants')).Path
$receipt = Get-Content -LiteralPath (Join-Path $variants 'task-receipt.json') -Raw | ConvertFrom-Json
if ($receipt.kind -ne 'task-starter-variants' -or $receipt.backendRebuilt -ne $true) {
  throw 'A freshly compiled, audited Task backend is required.'
}
$installer = (Resolve-Path -LiteralPath $receipt.backend).Path
$hash = (Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash
if ($hash -ine $receipt.backendSha256) { throw 'Native installer differs from audited receipt.' }
$principal = [Security.Principal.WindowsPrincipal] [Security.Principal.WindowsIdentity]::GetCurrent()
if (!$principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
  throw 'The certified Task installer requires elevation.'
}
$registry = 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Task'
$current = Get-ItemProperty -LiteralPath $registry -ErrorAction Stop
$destination = [string]$current.InstallLocation
$destination = $destination.Trim('"').TrimEnd('\')
$expectedDestination = Join-Path $env:ProgramFiles 'Task'
if ($destination -ine $expectedDestination -or $current.MainBinaryName -ine 'task.exe') {
  throw ('Unexpected installed Task identity/path: ' + $destination)
}
$names = @('task.exe', 'task-mcp.exe', 'TaskManagerBridge.exe', 'uninstall.exe')
$backup = Join-Path $repo ('artifacts\install-backup-' + (Get-Date -Format 'yyyyMMdd-HHmmss') + '-' + $PID)
New-Item -ItemType Directory -Path $backup -ErrorAction Stop | Out-Null
$before = @{}
foreach ($name in $names) {
  $file = Join-Path $destination $name
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Cannot back up missing $file" }
  $before[$name] = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
  Copy-Item -LiteralPath $file -Destination (Join-Path $backup $name) -ErrorAction Stop
}
$registryExport = Join-Path $backup 'task-uninstall.reg'
& reg.exe export 'HKLM\SOFTWARE\Microsoft\Windows\CurrentVersion\Uninstall\Task' $registryExport /y | Out-Null
if ($LASTEXITCODE -ne 0) { throw 'Could not back up Task installation registration.' }
Write-Output ('Backup: ' + $backup)
$stopped = @()
foreach ($name in @('task.exe','task-mcp.exe','TaskManagerBridge.exe')) {
  $short = [IO.Path]::GetFileNameWithoutExtension($name)
  $matching = @(Get-Process -Name $short -ErrorAction SilentlyContinue | Where-Object { $_.Path -ieq (Join-Path $destination $name) })
  foreach ($process in $matching) {
    Write-Output ('Stopping installed ' + $name + ' PID ' + $process.Id)
    if ($name -eq 'task.exe' -and $process.MainWindowHandle -ne [IntPtr]::Zero) {
      [void] $process.CloseMainWindow()
      [void] $process.WaitForExit(10000)
    }
    $process.Refresh()
    if (!$process.HasExited) {
      Stop-Process -Id $process.Id -Force -ErrorAction Stop
      [void] $process.WaitForExit(10000)
    }
    if (!$process.HasExited) { throw ('Could not stop ' + $name) }
    $stopped += $name
  }
}
Write-Output ('Running certified NSIS backend: ' + $installer)
$execution = Start-Process -FilePath $installer -ArgumentList '/S' -PassThru -Wait -ErrorAction Stop
Write-Output ('Installer exit code: ' + $execution.ExitCode)
if ($execution.ExitCode -ne 0) { throw ('Task installer failed with exit code ' + $execution.ExitCode) }
$after = @{}
foreach ($name in @('task.exe','task-mcp.exe','TaskManagerBridge.exe')) {
  $file = Join-Path $destination $name
  if (!(Test-Path -LiteralPath $file -PathType Leaf)) { throw "Installer omitted $file" }
  $actual = (Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash.ToLowerInvariant()
  $expected = [string] $receipt.hashes.PSObject.Properties[$name].Value
  if ($actual -ine $expected) { throw "Installed $name hash mismatch: $actual (expected $expected)" }
  $after[$name] = $actual
  Write-Output ('VERIFIED ' + $name + ': ' + $actual)
}
$post = Get-ItemProperty -LiteralPath $registry -ErrorAction Stop
if ($post.DisplayVersion -ne $receipt.version) { throw 'Installed version registration differs from release.' }
if (!(Test-Path -LiteralPath (Join-Path $destination 'uninstall.exe'))) { throw 'Uninstaller missing after install.' }
$launched = $false
if (!$NoLaunch) {
  Start-Process -FilePath (Join-Path $destination 'task.exe') -ErrorAction Stop
  Start-Sleep -Seconds 2
  $launched = @(Get-Process -Name task -ErrorAction SilentlyContinue |
    Where-Object { $_.Path -ieq (Join-Path $destination 'task.exe') -and $_.Responding }).Count -gt 0
  if (!$launched) { throw 'New Task executable did not become responsive.' }
}
$result = [ordered]@{
  version = $receipt.version
  installedPath = $destination
  backendSha256 = $hash.ToLowerInvariant()
  backupPath = $backup
  previousHashes = $before
  installedHashes = $after
  launched = $launched
  time = (Get-Date).ToString('o')
}
$evidence = Join-Path $backup 'install-result.json'
$result | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $evidence -Encoding UTF8
Write-Output ('INSTALL_VERIFIED ' + $evidence)
