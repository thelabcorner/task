# Task parity campaign only. OS-enforced Cargo serialization for six peers.
# Use: powershell.exe -NoProfile -File docs/coordination/task-parity-20261101/task-cargo-exclusive.ps1 test --manifest-path src-tauri/Cargo.toml --lib --quiet
param(
  [Parameter(ValueFromRemainingArguments=$true)]
  [string[]] $CargoArguments
)
$ErrorActionPreference='Stop'
if(!$CargoArguments -or $CargoArguments.Count -eq 0){
  throw 'Cargo subcommand required'
}
$path=Join-Path $env:USERPROFILE '.cargo\bin\cargo.exe'
if(!(Test-Path -LiteralPath $path -PathType Leaf)){
  throw "Cargo binary unavailable: $path"
}
# Distinct Task project/campaign mutex: separate processes share OS locking.
# Unlike OXP swarm claims, Mutex.WaitOne actually serializes ownership.
$mutexName='Local\TaskParityCargo_20261101_v1'
$mutex=[System.Threading.Mutex]::new($false,$mutexName)
$owned=$false
try {
  try {
    $owned=$mutex.WaitOne([TimeSpan]::FromMinutes(5))
  } catch [System.Threading.AbandonedMutexException] {
    # The OS releases a crashed prior owner; checked and recovered.
    $owned=$true
    Write-Output '[TaskParity] Recovered abandoned cargo mutex'
  }
  if(!$owned){throw 'Task parity Cargo mutex unavailable: another peer owns compilation'}
  Write-Output ("[TaskParity] Cargo mutex acquired: "+$mutexName)
  & $path @CargoArguments
  $result=$LASTEXITCODE
  if($null -eq $result){$result=1}
  Write-Output ("[TaskParity] Cargo exit: "+$result)
}finally{
  if($owned){
    try {$mutex.ReleaseMutex()|Out-Null} catch {}
  }
  $mutex.Dispose()
}
exit $result
