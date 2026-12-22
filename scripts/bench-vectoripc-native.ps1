<#
.SYNOPSIS
  bench-vectoripc-native.ps1 - comparative native VectorIPC performance suite.

.DESCRIPTION
  Independent repetitions of the canonical VectorIPC native benchmarks
  (read-only ../vector-ipc: ping_bench + matrix_bench, optional
  readiness_idle_bench) built in an isolated temp CMake directory, parsed,
  aggregated (median-of-repetition-medians = p50, plus p95/p99 where the
  bench emits them), compared by exact payloadBytes against a baseline-peer
  results JSON when supplied, and written as JSON evidence.

  What this is NOT:
  - Task does not use VectorIPC today. Task's current pipe is
    \\.\pipe\task-agent-{pid}-{token[..16]} (task/src-tauri/src/agent_bridge.rs,
    JSON v1, u32-LE framing). These numbers are a separate-helper-process
    canonical named-pipe echo only (op = VIPC_APP_OPERATION_MIN+1/+90 inside
    the benches). No Task app-op ID, endpoint token, or adoption claim is
    made here. Task-audit's >=0x100 proposal is a proposal, not frozen by
    this suite.
  - ping_bench emits no p99; p99 comes from matrix_bench only. p50 is the
    benches' reported "median" (aliased, not separately measured).
  - CPU scope: harness parent-process CPU delta only (an under-count;
    bench/helper CPU is not included) plus per-run wall time. For a true
    idle-CPU figure use the readiness bench itself (see -IncludeIdle) or
    the qualifying 300 s run documented in vector-ipc/docs/BENCHMARKS.md.
    Allocation counts are not instrumented by the canonical benches; none
    are claimed here.

  Isolation / safety:
  - Builds canonical sources into a fresh %TEMP%\vectoripc-native-perf-* dir
    (tests OFF, ExternalObject OFF - no ESABI network fetch, benchmarks ON,
    C++ tests OFF), never into vector-ipc/build. vector-ipc is read-only
    input (git rev-parse/status reads only). The owned build dir is deleted
    after hashing unless -KeepBuild. -SkipBuild -BuildDir <dir> reuses an
    existing isolated build (e.g. the baseline peer's kept build dir).
  - Every bench child is spawned by the bench itself (--server helper on a
    PID-scoped endpoint). No live application endpoint is touched, no live
    Task restart, no browser/WebView test.
  - Correctness gate: a run counts only if the bench exits 0 (its internal
    memcmp echo verification passed) and every expected line parses.

  Readiness idle bench note: upstream main() rejects argc>5, so the 5th
  (cpu-budget) argument can never be passed - this harness passes at most
  4 args. A short idle run is informational only; do not treat it as the
  qualifying idle-CPU evidence.

.EXAMPLE
  powershell -NoProfile -File scripts\bench-vectoripc-native.ps1 `
    -BaselineJson docs\coordination\vectoripc\baseline-results-<stamp>.json

.EXAMPLE
  powershell -NoProfile -File scripts\bench-vectoripc-native.ps1 -TestParse

.EXAMPLE
  powershell -NoProfile -File scripts\bench-vectoripc-native.ps1 `
    -SkipBuild -BuildDir <baseline-kept-build-dir> -IncludeIdle
#>
[CmdletBinding()]
param(
    [string]$VectorIpcRoot = '',
    [string]$BuildDir = '',
    [string]$BaselineJson = '',
    [string]$OutJson = '',
    [ValidateRange(1, 10)][int]$PingRuns = 5,
    [ValidateRange(0, 5)][int]$MatrixRuns = 3,
    [ValidateRange(10, 1800)][int]$RunTimeoutSec = 300,
    [string]$Generator = 'Visual Studio 17 2022',
    [switch]$SkipBuild,
    [switch]$KeepBuild,
    [switch]$IncludeIdle,
    [ValidateRange(100, 3600000)][int]$IdleIntervalMs = 5000,
    [ValidateRange(1, 100)][int]$IdleSamples = 2,
    [switch]$TestParse
)

$ErrorActionPreference = 'Stop'
$script:Invariant = [System.Globalization.CultureInfo]::InvariantCulture

function ConvertTo-Double([string]$Text) {
    return [double]::Parse($Text, $script:Invariant)
}

function Get-ProperMedian([double[]]$Values) {
    if ($null -eq $Values -or $Values.Count -eq 0) { return $null }
    $sorted = @($Values | Sort-Object)
    $n = $sorted.Count
    if ($n % 2 -eq 1) { return [double]$sorted[[int][Math]::Floor($n / 2)] }
    return ([double]$sorted[$n / 2 - 1] + [double]$sorted[$n / 2]) / 2.0
}

function Get-Spread([double[]]$Values, $MedianValue) {
    if ($null -eq $Values -or $Values.Count -eq 0 -or $null -eq $MedianValue) {
        return @{ min = $null; max = $null; relativeSpreadPct = $null }
    }
    $min = [double]($Values | Measure-Object -Minimum).Minimum
    $max = [double]($Values | Measure-Object -Maximum).Maximum
    $rel = $null
    if ([double]$MedianValue -ne 0.0) { $rel = ($max - $min) / [double]$MedianValue * 100.0 }
    return @{ min = $min; max = $max; relativeSpreadPct = $rel }
}

function Parse-PingText([string]$Text) {
    $cases = @()
    foreach ($line in ($Text -split "`r?`n")) {
        if ([string]::IsNullOrWhiteSpace($line)) { continue }
        $m = [regex]::Match($line, '^(.*?): n=(\d+) mean=([\d.]+) us median=([\d.]+) us p95=([\d.]+) us(?: ([\d.]+) round-trips/s)?(?: ([\d.]+) MiB/s user-payload duplex)?$')
        if (-not $m.Success) { continue }
        $rps = $null; $mib = $null
        if ($m.Groups[6].Success) { $rps = ConvertTo-Double $m.Groups[6].Value }
        if ($m.Groups[7].Success) { $mib = ConvertTo-Double $m.Groups[7].Value }
        $med = ConvertTo-Double $m.Groups[4].Value
        $cases += [ordered]@{
            label = $m.Groups[1].Value; n = [int]$m.Groups[2].Value
            meanUs = ConvertTo-Double $m.Groups[3].Value
            p50Us = $med; medianUs = $med
            p95Us = ConvertTo-Double $m.Groups[5].Value; p99Us = $null
            roundTripsPerSec = $rps; duplexMiBPerSec = $mib
        }
    }
    return $cases
}

function Parse-MatrixText([string]$Text) {
    $cases = @()
    foreach ($line in ($Text -split "`r?`n")) {
        if (-not $line.StartsWith('payload=')) { continue }
        $kv = @{}
        foreach ($tok in ($line.Trim() -split '\s+')) {
            $parts = $tok.Split('=', 2)
            if ($parts.Count -eq 2) { $kv[$parts[0]] = ConvertTo-Double $parts[1] }
        }
        $cases += [ordered]@{
            payloadBytes = [long]$kv['payload']; n = [long]$kv['n']
            meanUs = $kv['mean_us']; p50Us = $kv['median_us']; medianUs = $kv['median_us']
            p95Us = $kv['p95_us']; p99Us = $kv['p99_us']; maxUs = $kv['max_us']
            roundTripsPerSec = $kv['rps']; duplexMiBPerSec = $kv['duplex_mib_s']
        }
    }
    return $cases
}

function Invoke-BenchRun([string]$Exe, [string]$Arguments, [string]$WorkDir, [int]$TimeoutSec) {
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $psi = New-Object System.Diagnostics.ProcessStartInfo
    $psi.FileName = $Exe
    $psi.WorkingDirectory = $WorkDir
    $psi.UseShellExecute = $false
    $psi.RedirectStandardOutput = $true
    $psi.RedirectStandardError = $true
    if ($Arguments) { $psi.Arguments = $Arguments }
    $proc = New-Object System.Diagnostics.Process
    $proc.StartInfo = $psi
    [void]$proc.Start()
    $outTask = $proc.StandardOutput.ReadToEndAsync()
    $errTask = $proc.StandardError.ReadToEndAsync()
    $exited = $proc.WaitForExit($TimeoutSec * 1000)
    $timedOut = $false; $exitCode = $null
    if ($exited) { $exitCode = $proc.ExitCode }
    else {
        $timedOut = $true
        try { $proc.Kill() } catch { }
        [void]$proc.WaitForExit(5000)
    }
    $sw.Stop()
    $stdout = ''; $stderr = ''
    $tasksDone = [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($outTask, $errTask), 5000)
    if ($tasksDone) { $stdout = $outTask.Result; $stderr = $errTask.Result }
    try { $proc.Dispose() } catch { }
    return [ordered]@{
        exe = [System.IO.Path]::GetFileName($Exe); args = $Arguments
        wallMs = [long]$sw.Elapsed.TotalMilliseconds
        exitCode = $exitCode; timedOut = $timedOut
        stdout = $stdout; stderr = $stderr
    }
}

function Get-GitInfo([string]$Dir) {
    $head = 'unavailable'; $dirty = $null
    try {
        $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
        $h = & git -C $Dir rev-parse HEAD 2>$null
        if ($LASTEXITCODE -eq 0 -and $h) { $head = [string]$h }
        $s = & git -C $Dir status --porcelain 2>$null
        if ($LASTEXITCODE -eq 0) { $dirty = @($s | Where-Object { $_ }).Count }
        $ErrorActionPreference = $prev
    } catch { }
    return @{ head = $head; dirtyEntries = $dirty }
}

if ($TestParse) {
    $pingSample = @(
        'VectorIPC persistent named-pipe microbenchmark',
        'helper spawn -> connected: n=25 mean=29288.428 us median=28433.300 us p95=29546.300 us',
        'warm 0 B payload: n=20000 mean=15.406 us median=13.400 us p95=25.500 us 64911 round-trips/s',
        'warm 1024 B payload: n=10000 mean=19.468 us median=17.600 us p95=33.300 us 51440 round-trips/s 100.5 MiB/s user-payload duplex'
    ) -join "`n"
    $matrixSample = @(
        'payload=0 n=20000 mean_us=11.601 median_us=10.300 p95_us=16.600 p99_us=25.000 max_us=40.000 rps=86201 duplex_mib_s=0.000',
        'payload=1024 n=10000 mean_us=14.377 median_us=12.600 p95_us=20.600 p99_us=30.000 max_us=50.000 rps=69558 duplex_mib_s=135.900'
    ) -join "`n"
    $ping = @(Parse-PingText $pingSample)
    $matrix = @(Parse-MatrixText $matrixSample)
    $checks = @(
        @{ name = 'ping cases parsed'; ok = ($ping.Count -eq 3) },
        @{ name = 'ping cold median'; ok = ($ping[0].medianUs -eq 28433.3) },
        @{ name = 'ping 0B rps no MiB'; ok = ($ping[1].roundTripsPerSec -eq 64911 -and $null -eq $ping[1].duplexMiBPerSec) },
        @{ name = 'ping 1KiB MiB'; ok = ($ping[2].duplexMiBPerSec -eq 100.5) },
        @{ name = 'matrix cases parsed'; ok = ($matrix.Count -eq 2 -and $matrix[1].payloadBytes -eq 1024) },
        @{ name = 'matrix p99'; ok = ($matrix[0].p99Us -eq 25.0) },
        @{ name = 'proper median even'; ok = ((Get-ProperMedian @([double]10, [double]20, [double]30, [double]40)) -eq 25.0) },
        @{ name = 'proper median odd'; ok = ((Get-ProperMedian @([double]30, [double]10, [double]20)) -eq 20.0) }
    )
    $failed = @($checks | Where-Object { -not $_.ok })
    foreach ($c in $checks) { Write-Host ("TestParse {0}: {1}" -f $(if ($c.ok) { 'PASS' } else { 'FAIL' }), $c.name) }
    if ($failed.Count -gt 0) { Write-Host 'TestParse: FAIL'; exit 2 }
    Write-Host 'TestParse: PASS (parser/median fixture only; no bench was run)'
    exit 0
}

# ---- resolve roots ----------------------------------------------------------
if (-not $VectorIpcRoot) { $VectorIpcRoot = Join-Path $PSScriptRoot '..\..\vector-ipc' }
$taskRoot = Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')
$vectorIpcRoot = Resolve-Path -LiteralPath $VectorIpcRoot
foreach ($required in @('benchmarks\ping_bench.c', 'benchmarks\matrix_bench.c', 'CMakeLists.txt')) {
    if (-not (Test-Path -LiteralPath (Join-Path $vectorIpcRoot $required))) {
        throw "canonical VectorIPC source missing: $required under $vectorIpcRoot"
    }
}
$stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ssZ')
if (-not $OutJson) {
    $OutJson = Join-Path $taskRoot "docs\coordination\vectoripc\performance-results-$stamp.json"
}
$OutJson = [System.IO.Path]::GetFullPath($OutJson)

# ---- environment ------------------------------------------------------------
$osInfo = 'unknown'; $cpuInfo = 'unknown'
try { $o = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop; $osInfo = "$($o.Caption) $($o.Version) build $($o.BuildNumber)" } catch { }
try { $c = Get-CimInstance Win32_Processor -ErrorAction Stop; $cpuInfo = ([string]($c | Select-Object -First 1).Name).Trim() } catch { }
$cmakeVersion = 'unavailable'
try {
    $prev = $ErrorActionPreference; $ErrorActionPreference = 'Continue'
    $cv = & cmake --version 2>$null
    if ($LASTEXITCODE -eq 0 -and $cv) { $cmakeVersion = [string]($cv | Select-Object -First 1) }
    $ErrorActionPreference = $prev
} catch { }
$pkgVersion = 'unknown'
try { $pkgVersion = (Get-Content -LiteralPath (Join-Path $vectorIpcRoot 'package.json') -Raw | ConvertFrom-Json).version } catch { }
$gitInfo = Get-GitInfo $vectorIpcRoot
$envRecord = [ordered]@{
    capturedAt = (Get-Date).ToUniversalTime().ToString('o')
    hostname = $env:COMPUTERNAME; platform = "$osInfo x64"
    cpuModel = $cpuInfo; logicalCpus = $env:NUMBER_OF_PROCESSORS
    powershell = $PSVersionTable.PSVersion.ToString(); cmake = $cmakeVersion
    vectoripc = [ordered]@{ root = [string]$vectorIpcRoot; head = $gitInfo.head; dirtyEntries = $gitInfo.dirtyEntries; packageVersion = $pkgVersion }
    wire = [ordered]@{ protocol = 'VIPC/1.0'; headerBytes = 32; maxPayloadBytes = 16777216; appOperationMin = '0x100' }
    taskTransportNow = [ordered]@{
        agentPipe = '\\.\pipe\task-agent-{pid}-{token[..16]} (task/src-tauri/src/agent_bridge.rs), opt-in, per-enable token'
        vectoripcUsedByTask = $false
    }
}

# ---- isolated build (or reuse) ----------------------------------------------
$ownedBuildDir = $false
if ($SkipBuild) {
    if (-not $BuildDir) { throw '-SkipBuild requires -BuildDir <existing isolated build dir>' }
    $BuildDir = [System.IO.Path]::GetFullPath($BuildDir)
} else {
    $BuildDir = Join-Path $env:TEMP ("vectoripc-native-perf-$stamp-$PID")
    $ownedBuildDir = $true
    New-Item -ItemType Directory -Path $BuildDir -Force | Out-Null
}
$buildSteps = @()
$failures = @()
try {
    if (-not $SkipBuild) {
        & cmake -S $vectorIpcRoot -B $BuildDir -G $Generator -A x64 `
            -DVIPC_BUILD_TESTS=OFF -DVIPC_BUILD_BENCHMARKS=ON `
            -DVIPC_BUILD_EXTERNALOBJECT=OFF -DVIPC_BUILD_CPP_TESTS=OFF
        if ($LASTEXITCODE -ne 0) { throw "cmake configure failed (exit $LASTEXITCODE)" }
        $targets = @('vectoripc_ping_bench', 'vectoripc_matrix_bench')
        if ($IncludeIdle) { $targets += 'vectoripc_readiness_idle_bench' }
        & cmake --build $BuildDir --config Release --target @targets --parallel
        if ($LASTEXITCODE -ne 0) { throw "cmake build failed (exit $LASTEXITCODE)" }
    }
    $pingExe = Join-Path $BuildDir 'Release\vectoripc_ping_bench.exe'
    $matrixExe = Join-Path $BuildDir 'Release\vectoripc_matrix_bench.exe'
    $idleExe = Join-Path $BuildDir 'Release\vectoripc_readiness_idle_bench.exe'
    foreach ($exe in @($pingExe, $matrixExe)) {
        if (-not (Test-Path -LiteralPath $exe)) { throw "expected bench exe missing: $exe" }
    }
    if ($IncludeIdle -and -not (Test-Path -LiteralPath $idleExe)) {
        throw "readiness idle exe missing: $idleExe (rebuild without -SkipBuild)"
    }
    $artifacts = @()
    foreach ($f in @($pingExe, $matrixExe, (Join-Path $BuildDir 'Release\vectoripc.lib'), $idleExe)) {
        if (Test-Path -LiteralPath $f) {
            $artifacts += [ordered]@{
                file = [System.IO.Path]::GetFileName($f)
                bytes = (Get-Item -LiteralPath $f).Length
                sha256 = (Get-FileHash -LiteralPath $f -Algorithm SHA256).Hash.ToLowerInvariant()
            }
        }
    }

    $parentCpuBefore = (Get-Process -Id $PID).TotalProcessorTime.TotalSeconds
    $harnessSw = [System.Diagnostics.Stopwatch]::StartNew()

    $pingRunList = @()
    for ($i = 1; $i -le $PingRuns; $i++) {
        $r = Invoke-BenchRun -Exe $pingExe -Arguments '' -WorkDir $BuildDir -TimeoutSec $RunTimeoutSec
        $cases = @(Parse-PingText $r.stdout)
        $ok = (-not $r.timedOut) -and ($r.exitCode -eq 0) -and ($cases.Count -ge 3)
        if (-not $ok) { $failures += "ping run $i exit=$($r.exitCode) timedOut=$($r.timedOut) parsed=$($cases.Count)" }
        $pingRunList += [ordered]@{ run = $i; wallMs = $r.wallMs; exitCode = $r.exitCode; timedOut = $r.timedOut; cases = $cases; rawStdout = $r.stdout; rawStderr = $r.stderr }
        Write-Host $r.stdout
    }

    $matrixRunList = @()
    for ($i = 1; $i -le $MatrixRuns; $i++) {
        $r = Invoke-BenchRun -Exe $matrixExe -Arguments '' -WorkDir $BuildDir -TimeoutSec $RunTimeoutSec
        $cases = @(Parse-MatrixText $r.stdout)
        $ok = (-not $r.timedOut) -and ($r.exitCode -eq 0) -and ($cases.Count -ge 10)
        if (-not $ok) { $failures += "matrix run $i exit=$($r.exitCode) timedOut=$($r.timedOut) parsed=$($cases.Count)" }
        $matrixRunList += [ordered]@{ run = $i; wallMs = $r.wallMs; exitCode = $r.exitCode; timedOut = $r.timedOut; cases = $cases; rawStdout = $r.stdout; rawStderr = $r.stderr }
        Write-Host $r.stdout
    }

    $idleRun = $null
    if ($IncludeIdle) {
        $idleArgs = @([string]$IdleIntervalMs, [string]$IdleSamples, '200', '40')
        $r = Invoke-BenchRun -Exe $idleExe -Arguments ($idleArgs -join ' ') -WorkDir $BuildDir -TimeoutSec $RunTimeoutSec
        $idleRun = [ordered]@{
            wallMs = $r.wallMs; exitCode = $r.exitCode; timedOut = $r.timedOut
            note = 'Short informational run only (max 4 args; cpu-budget arg unreachable upstream). Qualifying idle-CPU evidence is the 300 s run in vector-ipc/docs/BENCHMARKS.md.'
            rawStdout = $r.stdout; rawStderr = $r.stderr
        }
        if ($r.exitCode -ne 0) { $failures += "readiness idle exit=$($r.exitCode)" }
        Write-Host $r.stdout
    }

    $harnessSw.Stop()
    $parentCpuAfter = (Get-Process -Id $PID).TotalProcessorTime.TotalSeconds

    # ---- aggregates: median-of-repetition-medians (proper median) ----------
    $pingSummary = [ordered]@{}
    $labels = @()
    foreach ($run in $pingRunList) { foreach ($case in $run.cases) { if ($labels -notcontains $case.label) { $labels += $case.label } } }
    foreach ($label in $labels) {
        $meds = @(); $p95s = @()
        foreach ($run in $pingRunList) {
            $found = @($run.cases | Where-Object { $_.label -eq $label })
            if ($found.Count -gt 0) { $meds += [double]$found[0].medianUs; $p95s += [double]$found[0].p95Us }
        }
        $med = Get-ProperMedian $meds
        $pingSummary[$label] = [ordered]@{
            coldOrWarm = $(if ($label -match 'spawn|connected') { 'cold spawn->connected' } else { 'warm persistent' })
            payloadBytes = $(switch ($label) { 'warm 0 B payload' { 0 } 'warm 1024 B payload' { 1024 } default { $null } })
            medianOfRunMediansUs = $med; medianOfRunP95Us = Get-ProperMedian $p95s
            p50Spread = Get-Spread $meds $med; runs = $meds.Count; nPerRun = 25
        }
    }
    $nPerRunByLabel = @{}
    foreach ($run in $pingRunList) { foreach ($case in $run.cases) { $nPerRunByLabel[$case.label] = $case.n } }
    foreach ($k in @($pingSummary.Keys)) { $pingSummary[$k].nPerRun = $nPerRunByLabel[$k] }

    $matrixSummary = @()
    $payloads = @()
    foreach ($run in $matrixRunList) { foreach ($case in $run.cases) { if ($payloads -notcontains $case.payloadBytes) { $payloads += $case.payloadBytes } } }
    foreach ($p in ($payloads | Sort-Object)) {
        $meds = @(); $p95s = @(); $p99s = @(); $last = $null
        foreach ($run in $matrixRunList) {
            $found = @($run.cases | Where-Object { $_.payloadBytes -eq $p })
            if ($found.Count -gt 0) {
                $meds += [double]$found[0].medianUs; $p95s += [double]$found[0].p95Us
                $p99s += [double]$found[0].p99Us; $last = $found[0]
            }
        }
        $med = Get-ProperMedian $meds
        $matrixSummary += [ordered]@{
            payloadBytes = [long]$p; n = $(if ($last) { $last.n } else { $null })
            medianOfRunMediansUs = $med; p50Us = $med
            medianOfRunP95Us = Get-ProperMedian $p95s
            medianOfRunP99Us = Get-ProperMedian $p99s
            medianOfRunMeanUs = $null
            p50Spread = Get-Spread $meds $med
            duplexMiBPerSec = $(if ($last) { $last.duplexMiBPerSec } else { $null })
            runs = $meds.Count
        }
    }

    # ---- payload scaling model (exploratory, large payloads only) ----------
    $scaling = $null
    $fitRows = @($matrixSummary | Where-Object { $_.payloadBytes -ge 16384 -and $null -ne $_.medianOfRunMediansUs })
    if ($fitRows.Count -ge 3) {
        $sx = 0.0; $sy = 0.0; $sxx = 0.0; $sxy = 0.0
        foreach ($row in $fitRows) {
            $x = [double]$row.payloadBytes; $y = [double]$row.medianOfRunMediansUs
            $sx += $x; $sy += $y; $sxx += $x * $x; $sxy += $x * $y
        }
        $n = [double]$fitRows.Count
        $denom = $n * $sxx - $sx * $sx
        if ($denom -ne 0.0) {
            $slope = ($n * $sxy - $sx * $sy) / $denom
            $intercept = ($sy - $slope * $sx) / $n
            $scaling = [ordered]@{
                fitPayloadBytesMin = 16384; points = $fitRows.Count
                slopeUsPerByte = $slope; interceptUs = $intercept
                asymptoticDuplexMiBPerSec = $(if ($slope -gt 0) { (2.0 / $slope) * 1000000.0 / 1048576.0 } else { $null })
                note = 'Least-squares fit of median RTT vs payload (each way) for payloads >=16KiB; exploratory overhead model, not a throughput guarantee.'
            }
        }
    }

    # ---- comparison vs baseline peer JSON (exact payloadBytes only) --------
    $comparison = [ordered]@{ status = 'not-supplied'; baselineJson = $null; baselineSha256 = $null; rows = @(); cold = $null }
    if ($BaselineJson) {
        $BaselineJson = [System.IO.Path]::GetFullPath($BaselineJson)
        if (-not (Test-Path -LiteralPath $BaselineJson)) { throw "BaselineJson not found: $BaselineJson" }
        $base = Get-Content -LiteralPath $BaselineJson -Raw | ConvertFrom-Json
        $baseRows = @()
        if ($base.matrix -and $base.matrix.summaryMedianOfRunMedians) {
            $baseRows = @($base.matrix.summaryMedianOfRunMedians)
        } elseif ($base.matrix -and $base.matrix.runs -and $base.matrix.runs.Count -gt 0) {
            $baseRows = @($base.matrix.runs[0].cases | ForEach-Object {
                [pscustomobject]@{ payloadBytes = $_.payloadBytes; medianOfRunMediansUs = $_.medianUs; medianOfRunP95Us = $_.p95Us; medianOfRunP99Us = $_.p99Us }
            })
        }
        $rows = @()
        foreach ($nativeRow in $matrixSummary) {
            $b = @($baseRows | Where-Object { [long]$_.payloadBytes -eq [long]$nativeRow.payloadBytes })
            if ($b.Count -eq 0) { continue }
            $bMed = [double]$b[0].medianOfRunMediansUs; $nMed = [double]$nativeRow.medianOfRunMediansUs
            $ratio = $(if ($bMed -ne 0.0) { $nMed / $bMed } else { $null })
            $band = 'drift-review'
            if ($null -ne $ratio -and $ratio -le 1.25) { $band = 'within-1.25x' }
            elseif ($null -ne $ratio -and $ratio -le 2.0) { $band = 'within-2x' }
            $rows += [ordered]@{
                payloadBytes = [long]$nativeRow.payloadBytes
                nativeMedianOfRunMediansUs = $nMed; baselineMedianOfRunMediansUs = $bMed
                ratioNativeOverBaseline = $ratio
                deltaPct = $(if ($null -ne $ratio) { ($ratio - 1.0) * 100.0 } else { $null })
                band = $band
                ratioP95 = $(if ($b[0].medianOfRunP95Us -and [double]$b[0].medianOfRunP95Us -ne 0.0) { [double]$nativeRow.medianOfRunP95Us / [double]$b[0].medianOfRunP95Us } else { $null })
                ratioP99 = $(if ($b[0].medianOfRunP99Us -and [double]$b[0].medianOfRunP99Us -ne 0.0) { [double]$nativeRow.medianOfRunP99Us / [double]$b[0].medianOfRunP99Us } else { $null })
            }
        }
        $cold = $null
        if ($base.ping -and $base.ping.summaryMedianOfRunMedians -and $base.ping.summaryMedianOfRunMedians.'helper spawn -> connected') {
            $bCold = [double]$base.ping.summaryMedianOfRunMedians.'helper spawn -> connected'.medianOfRunMediansUs
            $nCold = $null
            if ($pingSummary.Contains('helper spawn -> connected')) { $nCold = [double]$pingSummary['helper spawn -> connected'].medianOfRunMediansUs }
            $cold = [ordered]@{
                label = 'helper spawn -> connected'
                nativeMedianOfRunMediansUs = $nCold; baselineMedianOfRunMediansUs = $bCold
                ratioNativeOverBaseline = $(if ($nCold -and $bCold -ne 0.0) { $nCold / $bCold } else { $null })
                note = 'Cold = bench helper-process spawn -> connected (n=25/run in ping_bench). Not Task cold start.'
            }
        }
        $comparison = [ordered]@{
            status = $(if ($rows.Count -gt 0) { 'compared' } else { 'no-equivalent-payload-cases' })
            baselineJson = $BaselineJson
            baselineSha256 = (Get-FileHash -LiteralPath $BaselineJson -Algorithm SHA256).Hash.ToLowerInvariant()
            baselineTool = $(if ($base.tool) { [string]$base.tool } else { $null })
            baselineSemantics = 'Separate helper process, one persistent VectorIPC channel, REQUEST->echo RESPONSE, in-bench memcmp gate (per baseline JSON header). Exact payloadBytes (each-way echo) join only.'
            rows = $rows; cold = $cold
        }
    }

    $result = [ordered]@{
        tool = 'task/scripts/bench-vectoripc-native.ps1'
        schema = 'vectoripc-native-performance/1'
        claimScope = 'Synthetic canonical VectorIPC native transport only. Task does NOT use VectorIPC today; no Task endpoint/app-op/adoption claim.'
        correctnessGatePass = ($failures.Count -eq 0)
        correctnessGate = 'Each bench run must exit 0 (in-bench memcmp echo verification) and parse fully; any failure is recorded in failures[] and flips correctnessGatePass to false.'
        failures = @($failures)
        environment = $envRecord
        build = [ordered]@{
            buildDir = $BuildDir; owned = $ownedBuildDir; kept = [bool]($KeepBuild -or $SkipBuild); skipped = [bool]$SkipBuild
            generator = $Generator; config = 'Release'; arch = 'x64'; artifacts = $artifacts
        }
        cpu = [ordered]@{
            scope = 'Harness parent-process CPU delta only (under-count; bench/helper CPU excluded). Idle CPU: see readiness idle run if included, else vector-ipc BENCHMARKS.md qualifying run.'
            parentCpuSeconds = ($parentCpuAfter - $parentCpuBefore)
            harnessWallMs = $harnessSw.ElapsedMilliseconds
        }
        allocations = [ordered]@{
            instrumented = $false
            note = 'Canonical benches allocate fixed buffers only (ping: sample arrays + 1KiB stack; matrix: 2x4MiB + sample array). No per-round-trip allocation counter exists; none claimed.'
        }
        ping = [ordered]@{ runs = $pingRunList; summaryMedianOfRunMedians = $pingSummary }
        matrix = [ordered]@{ runs = $matrixRunList; summaryMedianOfRunMedians = $matrixSummary }
        readinessIdle = $idleRun
        scalingModel = $scaling
        comparison = $comparison
        limitations = @(
            'Single host, single Windows session, separate helper process per bench run; scheduler/background load (incl. concurrent swarm peers) can shift microsecond-scale results - treat cross-run ratios >2x as drift-review, not verdicts.',
            'ping_bench emits no p99 (null); use matrix p99.',
            'Parent-only CPU under-counts total CPU; helper-process CPU not captured.',
            'No allocation instrumentation in canonical benches.',
            'Short readiness-idle run (if used) is informational; qualifying idle evidence is the 300 s canonical run.',
            'Equivalence vs baseline is exact-payloadBytes echo only; it says nothing about Task JSON-payload semantics (12KiB/128KiB product caps, token handshake) which stay in the app layer.'
        )
    }

    $outDir = Split-Path -Parent $OutJson
    New-Item -ItemType Directory -Path $outDir -Force | Out-Null
    ($result | ConvertTo-Json -Depth 10) | Set-Content -LiteralPath $OutJson -Encoding UTF8
    Write-Host ""
    Write-Host "wrote: $OutJson"
    Write-Host "correctnessGatePass: $($result.correctnessGatePass)"
    $matrixSummary | Format-Table payloadBytes, medianOfRunMediansUs, medianOfRunP95Us, medianOfRunP99Us, duplexMiBPerSec, runs -AutoSize | Out-String | Write-Host
    if ($comparison.status -eq 'compared') {
        $comparison.rows | Format-Table payloadBytes, nativeMedianOfRunMediansUs, baselineMedianOfRunMediansUs, ratioNativeOverBaseline, band -AutoSize | Out-String | Write-Host
    } else {
        Write-Host "comparison: $($comparison.status)"
    }
    if ($failures.Count -gt 0) { exit 1 }
    exit 0
}
finally {
    if ($ownedBuildDir -and -not $KeepBuild -and (Test-Path -LiteralPath $BuildDir)) {
        Remove-Item -LiteralPath $BuildDir -Recurse -Force -ErrorAction SilentlyContinue
    }
}
