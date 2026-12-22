#Requires -Version 5.1
<#
.SYNOPSIS
  One-shot, read-only exact-birth qualification of the isolated WebView2
  process IDs reported by its own CDP SystemInfo process roster.
.DESCRIPTION
  Does not enumerate machine-wide processes, change an installation, or
  collect any user process details beyond the explicitly supplied test-owned
  CDP process IDs. Caller must have verified the diagnostic host identity.
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory=$true)][string]$ProcessIdCsv
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$ids=@($ProcessIdCsv.Split(',') | ForEach-Object {
  if($_ -notmatch '^[1-9][0-9]{0,9}$'){throw 'CDP_PROCESS_IDENTITY_MALFORMED_PID'}
  [uint32]::Parse($_,[Globalization.CultureInfo]::InvariantCulture)
})
if($ids.Count -lt 1 -or $ids.Count -gt 64){throw 'CDP_PROCESS_IDENTITY_UNBOUNDED_ROSTER'}
$rows=[System.Collections.Generic.List[object]]::new()
$seen=[System.Collections.Generic.HashSet[uint32]]::new()
foreach($id in $ids){
  if($id -eq 0 -or -not $seen.Add($id)){
    throw 'CDP_PROCESS_IDENTITY_DUPLICATE_OR_ZERO_PID'
  }
  $proc=Get-Process -Id $id -ErrorAction Stop
  try{
    if($proc.ProcessName -ine 'msedgewebview2'){
      throw 'CDP_PROCESS_IDENTITY_NOT_WEBVIEW2'
    }
    $birth=[long]$proc.StartTime.ToUniversalTime().ToFileTimeUtc()
    if($birth -le 0){throw 'CDP_PROCESS_IDENTITY_NO_EXACT_BIRTH'}
    $rows.Add([pscustomobject]@{
      pid=$id
      birthFiletime=$birth.ToString([Globalization.CultureInfo]::InvariantCulture)
      image='msedgewebview2.exe'
    })
  }finally{$proc.Dispose()}
}
[pscustomobject]@{
  schema='task-composition-cdp-birth-v1'
  capturedUtc=[DateTime]::UtcNow.ToString('o')
  members=$rows.ToArray()
} | ConvertTo-Json -Depth 4 -Compress
