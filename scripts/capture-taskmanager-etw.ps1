<#
.SYNOPSIS
Opt-in bounded Windows Performance Recorder capture for a Task Manager stall.
.DESCRIPTION
Does not launch Task Manager unless -LaunchTaskManager is explicitly provided.
Requires elevation. Stops recording after the requested short interval.
ETL traces may contain paths, command lines and other sensitive data; inspect
locally before sharing. Does not modify Windows binaries or drivers.
.EXAMPLE
.\scripts\capture-taskmanager-etw.ps1 -DurationSeconds 20
.EXAMPLE
.\scripts\capture-taskmanager-etw.ps1 -DurationSeconds 15 -LaunchTaskManager
#>
[CmdletBinding()]
param(
    [ValidateRange(5,60)][int]$DurationSeconds=20,
    [switch]$LaunchTaskManager
)
$ErrorActionPreference='Stop'
$principal=[Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()
if(-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)){
    throw "ETW recording requires an elevated PowerShell window."
}
if(-not (Get-Command wpr.exe -ErrorAction SilentlyContinue)){
    throw "Windows Performance Recorder (wpr.exe) was not found."
}
$root=(Resolve-Path (Join-Path $PSScriptRoot '..')).Path
$folder=Join-Path $root 'artifacts'
New-Item -ItemType Directory -Path $folder -Force | Out-Null
$trace=Join-Path $folder ("taskmgr-trace-{0}.etl" -f (Get-Date -Format 'yyyyMMdd-HHmmss'))
$recording=$false
try {
    & wpr.exe -start GeneralProfile -filemode
    if($LASTEXITCODE -ne 0){throw "WPR could not start (code $LASTEXITCODE). Another trace may already be active."}
    $recording=$true
    Write-Host "Recording Windows CPU, disk and kernel activity for $DurationSeconds seconds."
    Write-Host "Do not restart the computer or change drivers during this short capture."
    if($LaunchTaskManager){
        Write-Warning "Launching Windows Task Manager may reproduce your whole-system freeze."
        Start-Process -FilePath (Join-Path $env:WINDIR 'System32\Taskmgr.exe')
    }else{
        Write-Host "Task Manager will NOT be launched automatically. Reproduce only if safe."
    }
    Start-Sleep -Seconds $DurationSeconds
}finally{
    if($recording){
        & wpr.exe -stop $trace
        if($LASTEXITCODE -ne 0){
            Write-Warning "WPR could not save the trace. Cancelling this recording."
            & wpr.exe -cancel | Out-Null
        }else{
            Write-Host "ETL saved locally: $trace"
            Write-Warning "The ETL may contain sensitive machine/process data. Review before sharing."
        }
    }
}
