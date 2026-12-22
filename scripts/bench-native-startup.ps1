param(
    [Parameter(Mandatory=$true)][string]$Exe,
    [ValidateRange(1,20)][int]$Runs = 3,
    [ValidateRange(1,60)][int]$TimeoutSeconds = 15
)
$ErrorActionPreference = 'Stop'
$exePath = (Resolve-Path -LiteralPath $Exe).Path
if (Get-Process -Name Task -ErrorAction SilentlyContinue) {
    throw 'Close existing Task windows before benchmarking; this script will never close an existing instance.'
}
$oldTrace = [Environment]::GetEnvironmentVariable('TASK_STARTUP_TRACE_FILE', 'Process')
$results = @()
try {
    for ($i = 1; $i -le $Runs; $i++) {
        $trace = Join-Path ([IO.Path]::GetTempPath()) ('task-startup-' + [Guid]::NewGuid() + '.json')
        $env:TASK_STARTUP_TRACE_FILE = $trace
        $watch = [Diagnostics.Stopwatch]::StartNew()
        $child = Start-Process -FilePath $exePath -PassThru
        $last = $null
        try {
            while ($watch.Elapsed.TotalSeconds -lt $TimeoutSeconds -and -not $child.HasExited) {
                if (Test-Path -LiteralPath $trace) {
                    try {
                        $last = Get-Content -LiteralPath $trace -Raw | ConvertFrom-Json -ErrorAction Stop
                        if ($null -ne $last.interactiveReadyMs) { break }
                    } catch { # The trace writer may be updating a milestone. Retry the read.
                    }
                }
                Start-Sleep -Milliseconds 50
            }
            $results += [pscustomobject]@{
                run = $i; observedMs = $watch.ElapsedMilliseconds
                ready = ($null -ne $last -and $null -ne $last.interactiveReadyMs)
                milestones = $last
            }
        } finally {
            if (-not $child.HasExited) {
                $null = $child.CloseMainWindow()
                $null = $child.WaitForExit(5000)
            }
            Remove-Item -LiteralPath $trace -ErrorAction SilentlyContinue
            if (-not $child.HasExited) { throw 'Benchmark instance did not close normally; left it running.' }
            $child.Dispose()
        }
        Start-Sleep -Milliseconds 500
    }
} finally {
    [Environment]::SetEnvironmentVariable('TASK_STARTUP_TRACE_FILE', $oldTrace, 'Process')
}
$results | ConvertTo-Json -Depth 5
if (@($results | Where-Object { -not $_.ready }).Count -gt 0) { exit 1 }