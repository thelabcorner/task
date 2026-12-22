# Explicit administrator provisioning or repair for Task's demand-only OHM launcher.
# No boot/logon triggers, arbitrary executable arguments or renderer elevation.
[CmdletBinding(DefaultParameterSetName='Install')]
param(
    [Parameter(Mandatory=$true,ParameterSetName='Install')][string]$Source,
    [Parameter(Mandatory=$true)][ValidatePattern('^[0-9a-fA-F]{64}$')][string]$ExpectedSha256,
    [Parameter(Mandatory=$true,ParameterSetName='Repair')][switch]$RepairExisting
)
$ErrorActionPreference='Stop'
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=New-Object Security.Principal.WindowsPrincipal($identity)
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){throw 'Run provider provisioning from an elevated administrator terminal.'}
$directory=Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'Task Hardware Provider'
$exe=Join-Path $directory 'OpenHardwareMonitor_x64.exe'
$taskName='Task-HardwareProvider-OHM'
$shell=Join-Path ([Environment]::SystemDirectory) 'WindowsPowerShell\v1.0\powershell.exe'
$existing=Get-ScheduledTask -TaskName $taskName -TaskPath '\' -ErrorAction SilentlyContinue
$ExpectedSha256=$ExpectedSha256.ToUpperInvariant()

function Assert-ProtectedPath([string]$Path) {
    $item=Get-Item -LiteralPath $Path -Force
    if($item.Attributes -band [IO.FileAttributes]::ReparsePoint){throw "Provider path is a reparse point: $Path"}
    $acl=Get-Acl -LiteralPath $Path
    $trusted=@('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if($owner -notin $trusted){throw "Unexpected provider path owner: $Path ($owner)"}
    # Write/append/attributes/delete/ACL/owner + GENERIC_WRITE/GENERIC_ALL.
    $writeMask=[int64]0x500D0156
    foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])){
        if($rule.AccessControlType -ne [Security.AccessControl.AccessControlType]::Allow){continue}
        if($rule.IdentityReference.Value -in $trusted){continue}
        if($rule.IdentityReference.Value -eq 'S-1-3-0' -and ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)){continue}
        if(([int64]$rule.FileSystemRights -band $writeMask) -ne 0){throw "Untrusted write permission on provider path: $Path ($($rule.IdentityReference.Value))"}
    }
}
function Assert-Provider {
    Assert-ProtectedPath $directory
    Assert-ProtectedPath $exe
    if((Get-FileHash -LiteralPath $exe -Algorithm SHA256).Hash -ne $ExpectedSha256){throw 'Installed provider SHA-256 mismatch.'}
}

$quotedExe=$exe.Replace("'","''")
$quotedDirectory=$directory.Replace("'","''")
$legacy="if (-not (Get-Process -Name OpenHardwareMonitor,OpenHardwareMonitor_x64,OpenHardwareMonitor_x86 -ErrorAction SilentlyContinue)) { Start-Process -FilePath '$quotedExe' -WorkingDirectory '$quotedDirectory' -WindowStyle Minimized -ErrorAction Stop }"
$legacyWithLibre=$legacy.Replace('OpenHardwareMonitor_x86 -ErrorAction','OpenHardwareMonitor_x86,LibreHardwareMonitor,LibreHardwareMonitor_x64,LibreHardwareMonitor_x86 -ErrorAction')
# The only elevated operation is starting the pinned, protected provider. Recheck
# all known competing publishers at execution time, not just in Task's snapshot.
$template=@'
$ErrorActionPreference='Stop'
$names=@('OpenHardwareMonitor','OpenHardwareMonitor_x64','OpenHardwareMonitor_x86','LibreHardwareMonitor','LibreHardwareMonitor_x64','LibreHardwareMonitor_x86')
if (@(Get-Process -ErrorAction Stop | Where-Object { $_.ProcessName -in $names }).Count -ne 0) { exit 0 }
if ((Get-FileHash -LiteralPath '@EXE@' -Algorithm SHA256).Hash -ne '@HASH@') { throw 'Task hardware provider SHA-256 mismatch' }
Start-Process -FilePath '@EXE@' -WorkingDirectory '@DIR@' -WindowStyle Minimized -ErrorAction Stop
'@
$command=$template.Replace('@EXE@',$quotedExe).Replace('@DIR@',$quotedDirectory).Replace('@HASH@',$ExpectedSha256)
$encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
$action=New-ScheduledTaskAction -Execute $shell -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $encoded" -WorkingDirectory $directory

if($RepairExisting){
    if(-not $existing){throw 'No existing Task hardware provider task to repair.'}
    if($existing.State -ne 'Ready'){throw 'Existing provider task is not idle and enabled.'}
    if(@($existing.Actions).Count -ne 1 -or @($existing.Triggers | Where-Object {$_}).Count -ne 0){throw 'Refusing to modify an unexpected scheduler configuration.'}
    if($existing.Principal.LogonType -ne 'Interactive' -or $existing.Principal.RunLevel -ne 'Highest'){throw 'Unexpected provider task principal settings.'}
    $owner=(New-Object Security.Principal.NTAccount($existing.Principal.UserId)).Translate([Security.Principal.SecurityIdentifier])
    if($owner.Value -ne $identity.User.Value){throw 'Existing task belongs to a different account.'}
    if($existing.Settings.MultipleInstances -ne 'IgnoreNew' -or -not $existing.Settings.AllowDemandStart){throw 'Unexpected provider scheduler settings.'}
    $old=$existing.Actions[0]
    if($old.Execute -ne $shell -or $old.WorkingDirectory -ne $directory -or $old.Arguments -notmatch '^-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand ([A-Za-z0-9+/=]+)$'){throw 'Unexpected provider action.'}
    $decoded=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($Matches[1]))
    Assert-Provider
    if($decoded -ne $legacy -and $decoded -ne $legacyWithLibre -and $decoded -ne $command){throw 'Refusing to overwrite a non-Task or modified elevated action.'}
    if($decoded -ne $command){
        Set-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action | Out-Null
    }
} else {
    if($existing){throw 'A demand-only Task hardware provider is already registered. Use -RepairExisting after inspecting it.'}
    if(Test-Path -LiteralPath $directory){throw 'Provider directory already exists. Inspect it before installing.'}
    $sourcePath=(Resolve-Path -LiteralPath $Source).Path
    if((Get-Item -LiteralPath $sourcePath).Name -ne 'OpenHardwareMonitor_x64.exe'){throw 'Expected the tested OHM x64 executable.'}
    if((Get-FileHash -LiteralPath $sourcePath -Algorithm SHA256).Hash -ne $ExpectedSha256){throw 'Provider artifact SHA-256 mismatch.'}
    New-Item -ItemType Directory -Path $directory | Out-Null
    $acl=Get-Acl -LiteralPath $directory
    $acl.SetAccessRuleProtection($false,$false)
    Set-Acl -LiteralPath $directory -AclObject $acl
    Copy-Item -LiteralPath $sourcePath -Destination $exe
    Assert-Provider
    $owner=New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Highest
    $settings=New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $taskName -TaskPath '\' -Action $action -Principal $owner -Settings $settings -Description 'Task optional hardware sensor provider, launched on demand; no logon or boot trigger.' | Out-Null
}
$verified=Get-ScheduledTask -TaskName $taskName -TaskPath '\'
if(@($verified.Actions).Count -ne 1 -or $verified.Actions[0].Arguments -ne $action.Arguments -or @($verified.Triggers | Where-Object {$_}).Count -ne 0){throw 'Provider registration verification failed.'}
$verified | Select-Object TaskName,State,@{n='TriggerCount';e={@($_.Triggers | Where-Object {$_}).Count}},@{n='Executable';e={$_.Actions.Execute}}
