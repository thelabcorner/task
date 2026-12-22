<#
Benchmark SENSOR ACQUISITION PATHS, not equivalent semantics:
  1) OHM WMI = reading an already-running collector's last values.
  2) OHM SDK = calling its bundled hardware backend in this process (may require admin/driver).
  3) Direct NVML = GPU-only privileged driver API; does NOT measure Ryzen/board/fans etc.
No driver install, driver write, or sensor setting mutation.
#>
param([int]$Iterations=18)
$ErrorActionPreference = 'Stop'
$iterations = [Math]::Max(3,[Math]::Min(60,$Iterations))
$dll = 'C:\Users\slooshied\Downloads\openhardwaremonitor-v0.9.6\OpenHardwareMonitor\OpenHardwareMonitorLib.dll'
$results = [ordered]@{timestamp=[DateTimeOffset]::Now.ToString('o'); iterations=$iterations; host=$env:COMPUTERNAME; paths=@()}
function Stats($name,$type,$durations,$coverage,$notes,$startupMs=0) {
  $sorted = @($durations | Sort-Object)
  if ($sorted.Count -eq 0) {return}
  $ix=[Math]::Floor(($sorted.Count-1)*.95)
  [pscustomobject]@{
    path=$name; mode=$type; samples=$sorted.Count; sensorCount=$coverage;
    startupMs=[Math]::Round($startupMs,3);
    medianMs=[Math]::Round($sorted[[int][Math]::Floor($sorted.Count/2)],3);
    p95Ms=[Math]::Round($sorted[$ix],3);
    minMs=[Math]::Round($sorted[0],3);
    maxMs=[Math]::Round($sorted[-1],3);
    scope=$notes
  }
}
function Record($fn) {
  $watch=[System.Diagnostics.Stopwatch]::StartNew()
  & $fn
  $watch.Stop()
  return $watch.Elapsed.TotalMilliseconds
}
try {
  $measure=@()
  $count=0
  for($i=0;$i -lt $iterations;$i++){
    $w=[Diagnostics.Stopwatch]::StartNew()
    $sample=@(Get-CimInstance -Namespace 'root/OpenHardwareMonitor' -ClassName Sensor)
    $count=$sample.Count
    $w.Stop()
    $measure+= $w.Elapsed.TotalMilliseconds
  }
  $results.paths+=Stats "OHM WMI cached sensor query" "cached IPC" $measure $count "95-class WMI values from separate OHM; not hardware refresh"
}catch{$results.paths+=[pscustomobject]@{path="OHM WMI cached sensor query";error=$_.Exception.Message}}
try {
  $start=[Diagnostics.Stopwatch]::StartNew()
  Add-Type -Path $dll
  $computer=New-Object OpenHardwareMonitor.Hardware.Computer
  $computer.CPUEnabled=$true
  $computer.GPUEnabled=$true
  $computer.MainboardEnabled=$true
  $computer.RAMEnabled=$true
  $computer.HDDEnabled=$true
  $computer.Open()
  $hw=New-Object System.Collections.Generic.List[object]
  $q=New-Object 'System.Collections.Generic.Queue[object]'
  foreach($item in $computer.Hardware){$q.Enqueue($item)}
  while($q.Count -gt 0){
    $item=$q.Dequeue()
    $hw.Add($item)
    foreach($nested in $item.SubHardware){$q.Enqueue($nested)}
  }
  $start.Stop()
  $measure=@()
  for($i=0;$i -lt $iterations;$i++){
    $w=[Diagnostics.Stopwatch]::StartNew()
    foreach($item in $hw){$item.Update()}
    $w.Stop()
    $measure+=$w.Elapsed.TotalMilliseconds
    Start-Sleep -Milliseconds 30
  }
  $num=0
  foreach($item in $hw){$num+=@($item.Sensors).Count}
  $results.paths+=Stats "OHM in-process SDK hardware Update" "actual sensor poll" $measure $num "OHM hardware backend and ring0 driver; owns hardware refresh" $start.Elapsed.TotalMilliseconds
}catch {$results.paths+=[pscustomobject]@{path="OHM in-process SDK hardware Update";error=$_.Exception.Message}}
finally {if($null -ne $computer){try{$computer.Close()}catch{}}}
try {
  $start=[Diagnostics.Stopwatch]::StartNew()
  Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
public static class TaskNvmlBench {
  [DllImport("nvml.dll", EntryPoint="nvmlInit_v2", CallingConvention=CallingConvention.Cdecl)]
  public static extern int Init();
  [DllImport("nvml.dll", EntryPoint="nvmlShutdown", CallingConvention=CallingConvention.Cdecl)]
  public static extern int Shutdown();
  [DllImport("nvml.dll", EntryPoint="nvmlDeviceGetHandleByIndex_v2", CallingConvention=CallingConvention.Cdecl)]
  public static extern int GetDevice(uint index, out IntPtr device);
  [DllImport("nvml.dll", EntryPoint="nvmlDeviceGetTemperature", CallingConvention=CallingConvention.Cdecl)]
  public static extern int Temperature(IntPtr device, uint sensor, out uint celsius);
  [DllImport("nvml.dll", EntryPoint="nvmlDeviceGetFanSpeed", CallingConvention=CallingConvention.Cdecl)]
  public static extern int Fan(IntPtr device, out uint percent);
  [DllImport("nvml.dll", EntryPoint="nvmlDeviceGetPowerUsage", CallingConvention=CallingConvention.Cdecl)]
  public static extern int Power(IntPtr device, out uint milliwatts);
}
'@
  $rc=[TaskNvmlBench]::Init()
  if($rc -ne 0){throw "nvmlInit_v2 rc=$rc"}
  $ptr=[IntPtr]::Zero
  $rc=[TaskNvmlBench]::GetDevice(0,[ref]$ptr)
  if($rc -ne 0){throw "nvmlDeviceGetHandleByIndex_v2 rc=$rc"}
  $start.Stop()
  $measure=@()
  $valid=0
  # Three native driver queries per iteration, no process launch or WMI IPC.
  for($i=0;$i -lt 750;$i++){
    $w=[Diagnostics.Stopwatch]::StartNew()
    [uint32]$t=0;[uint32]$fan=0;[uint32]$mw=0
    if([TaskNvmlBench]::Temperature($ptr,0,[ref]$t) -eq 0){$valid++}
    [void][TaskNvmlBench]::Fan($ptr,[ref]$fan)
    [void][TaskNvmlBench]::Power($ptr,[ref]$mw)
    $w.Stop()
    $measure+=$w.Elapsed.TotalMilliseconds
  }
  $results.paths+=Stats "Direct NVIDIA NVML (3 GPU readings)" "actual GPU driver" $measure 3 "GPU temperature, fan percentage, power; NO CPU, motherboard, SSD or raw fan RPM" $start.Elapsed.TotalMilliseconds
}catch {$results.paths+=[pscustomobject]@{path="Direct NVIDIA NVML (3 GPU readings)";error=$_.Exception.Message}}
finally {try{[void][TaskNvmlBench]::Shutdown()}catch{}}
try {
  $zone=@(Get-CimInstance -Namespace root/WMI -ClassName MSAcpi_ThermalZoneTemperature -ErrorAction Stop)
  $results.windowsAcpiThermalZoneCount=$zone.Count
  $results.windowsAcpiWarning="ACPI zones are not equivalent to core/package CPU temperature; not included in comparison"
}catch {$results.windowsAcpiThermalZoneCount="unavailable: "+$_.Exception.Message}
$results.paths | Format-Table -AutoSize
$results | ConvertTo-Json -Depth 6 | Set-Content -Encoding UTF8 -Path (Join-Path $PSScriptRoot '..\artifacts\sensor-benchmark.json')
