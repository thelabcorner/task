<#
.SYNOPSIS
  bench-vectoripc-native-parity.ps1 - Phase 2 equivalent-workload parity
  harness: legacy Task pipe vs VectorIPC over the SAME dispatcher seam.

.DESCRIPTION
  Integration owns the transport fixture (server/client wiring, dispatcher
  seam reuse); this harness owns only measurement. It consumes a
  fixture contract JSON published by integration at wiring time, starts the
  fixture server per mode in interleaved ABBA blocks, drives identical
  read-only workloads through the fixture client/driver in both modes,
  samples fixture-server CPU/memory, verifies driver-reported response
  equality, and aggregates p50/p95/p99 + cold-attach + comparisons
  (including the webview >=30% p95 adoption-gate arithmetic - reported,
  never pre-claimed; a no-improvement result is a valid outcome).

  HOLD: heavy transport runs stay held until integration publishes its
  fixture-ready signal and a coordinated run window. This script was
  validated against a FAKE fixture (temp scripts, synthetic latencies)
  for mechanics only - fake output is not performance evidence and must
  never be quoted as such. Until the real fixture lands, the real-run
  path is unproven against production code by construction.

  Fixture contract (integration publishes; harness fails closed if absent
  or malformed - do not freeze command lines from seam tests alone):
  {
    "schema": "vectoripc-parity-fixture/1",
    "endpoint": "task.snapshot",
    "dataset": { "seed": "<string>", "generation": "<string>",
                 "equalityMode": "frozen|normalized",
                 "volatileFields": ["<required iff normalized>"] },
    "composition": "<fixture composition, e.g. headless exe hosting Monitor+seam+adapter+legacy loop>",
    "modes": {
      "legacy":    { "server": { "argv": ["<exe>", "..."], "cwd": "<opt>",
                                 "env": {"TASK_MCP_TRANSPORT":"legacy"},
                                 "pidFile": "<path>", "readyFile": "<path>",
                                 "processName": "<opt fallback>" } },
      "vectoripc": { "server": { ... same shape ... } },
      "serializer": { "server": null }
    },
    "client": { "argv": ["<exe>", "{mode}", "{op}", "{count}", "{out}", "{seed}", "{endpoint}"] },
    "workloads": [
      { "op": "status",        "label": "status",            "count": 200 },
      { "op": "findProcesses", "label": "findProcesses-25",  "count": 100 },
      { "op": "findProcesses", "label": "findProcesses-100", "count": 100 },
      { "op": "inspectProcess","label": "inspectProcess",    "count": 100 },
      { "op": "recentHistory", "label": "recentHistory",     "count": 100 },
      { "op": "uiStatus",      "label": "uiStatus",          "count": 200 }
    ]
  }
  Placeholders in argv elements: {mode} {op} {label} {count} {out}
  {seed} {endpoint} {pidFile} {readyFile}. Path values (pidFile/
  readyFile/cwd/out) resolve relative to the contract file's directory
  unless absolute. TASK_MCP_TRANSPORT=<mode> and (vectoripc mode)
  TASK_MCP_VIPC_ENDPOINT=<contract endpoint> are set for spawned
  processes unless the contract mode env already sets them; a parent
  TASK_MCP_TOKEN is passed through by inheritance and never printed.

  Driver output JSON (per client invocation, at {out}):
  { "schema": "vectoripc-parity-driver/1", "mode": "...", "op": "...",
    "equal": true, "okCount": N, "totalCount": N,
    "samples": [ { "latencyUs": 12.3, "requestBytes": 80,
                   "responseBytes": 120, "attachUs": 25000.0,
                   "allocCount": 7, "allocBytes": 1024 } ],
    "clientCpuUs": 12345.0 }
  "equal" asserts driver-side response equality vs in-process execute()
  for every sample; attachUs is per-sample cold-attach cost when the
  driver (re)connected for that sample (legacy: every invocation;
  vectoripc: first/reconnect invocations). Latency timing methodology
  inside the driver is the fixture's responsibility; this harness also
  records per-invocation wall time as a sanity cross-check. Optional B6
  driver fields are recorded as aggregates (absent => null, never
  fabricated): per-sample allocCount/allocBytes (fixture counting
  allocator) and top-level clientCpuUs (driver-process CPU per batch).
  Idle: -IdleSeconds N requires contract.idle.hold.<mode>.argv (a
  long-lived client hold process per mode); qualifying idle is N=300
  in a quiet window with no concurrent heavy builds/runs - shorter
  values are mechanics/informational only and labeled as such.

  Contract v2 convergence notes (server-adapter P1-P6):
  - P1: server argv is the INTEGRATION-OWNED headless fixture exe hosting
    Monitor + dispatcher seam + adapter + legacy loop in-process (the
    VectorIPC server adapter itself has no standalone argv). pidFile is
    the listener-owning pid; readyFile is created only after bind +
    generation capture (ENDPOINT_IN_USE => no readyFile => fail closed).
  - P2: TASK_MCP_TRANSPORT/VIPC_ENDPOINT auto-selection env is set by
    this harness on CLIENT processes only. Server env comes solely from
    contract.modes.<mode>.server.env (fixture-exe-specific; production
    server mode selection is integration wiring, not env).
  - P3: token handoff via readyFile JSON {"tokenFile": "<path>"} or
    modes.<mode>.server.tokenFile: harness reads the token file into the
    CLIENT child env TASK_MCP_TOKEN only, never prints/stores it in
    results. Fixture owns file ACLs. Parent-env token remains a fallback.
  - P4: dataset.equalityMode is REQUIRED: 'frozen' (seeded/frozen
    snapshot pinned by seed/generation) or 'normalized' (driver must
    report volatileFieldsNormalized non-empty per invocation). Live
    volatile snapshots fail contract validation. inspectProcess
    workloads may declare dependsOn; harness threads {pid} /
    {creationTicks} tokens from the preceding driver response context.

  Contract v3 actual-fixture notes (cross-layer cargo-test fixture
  inspected): that fixture proves the real native pipe + AdapterSession
  + VectorIpcClient state machine (same-process stub dispatch, unique
  endpoint remap, cfg(test)-only start_for_fixture) - conformance only,
  NOT a benchmark entry (no legacy mode, no production dispatch_payload/
  Monitor dataset, no standalone driver). Benchmarkable contracts must
  declare fixtureKind=headless-process-fixture (separate server process;
  any other declared kind fails closed). Legacy pipe-name handoff:
  readyFile JSON {"legacyPipeFile": "<path>"} or
  modes.<mode>.server.legacyPipeFile; harness expands {legacyPipe} into
  CLIENT argv only (never printed/stored in results). Driver semantics
  must mirror production clients: legacy = per-request open/write/read
  (agent-mcp main.rs semantics, attach retry only on connect), vectoripc
  = VectorIpcClient::execute over a persistent worker channel.
  Listener health (C4/D16, coordinator lane): contract may declare
  health.file (fixture-written redacted snapshot JSON, e.g.
  {"phase":"Listening",...}); harness reads it after ready, records
  the snapshot/phase on every run, and fails the block closed (no
  sampled workloads) on Failed* state. Bound != liveness: at max4
  saturation Listening asserts loop progress, never capacity.
  Aggregated health counters are diagnostic/correctness evidence
  only (end-of-block dispatched/responses deltas vs expected counts)
  — never timing input. accept_sequence is a two-sample liveness
  delta only (saturating; capacity_saturated_polls counts capacity-
  loop pauses, NOT distinct denied peers) — never a timing surrogate.
  fixtureKind=cargo-test-parity is a correctness PRECHECK only:
  contract.cargoTest.commands[] (argv/cwd/label per command) are run
  once via Invoke-ClientDriver and parsed for cargo test counts;
  it emits NO latency samples and supports NO timing claim. The
  benchmarkable timing entry remains a headless-process fixture
  (real shared dispatcher, legacy per-request vs persistent VIPC).

.EXAMPLE
  powershell -File scripts\bench-vectoripc-native-parity.ps1 -TestParse
  powershell -File scripts\bench-vectoripc-native-parity.ps1 `
    -ContractJson <integration-fixture-contract.json> -DryRun
  powershell -File scripts\bench-vectoripc-native-parity.ps1 `
    -ContractJson <integration-fixture-contract.json> -Repetitions 3
#>
[CmdletBinding()]
param(
    [string]$ContractJson = '',
    [string]$OutJson = '',
    [ValidateRange(1, 10)][int]$Repetitions = 3,
    [ValidateRange(5, 600)][int]$ReadyTimeoutSec = 120,
    [ValidateRange(10, 1800)][int]$RunTimeoutSec = 600,
    [ValidateRange(0, 3600)][int]$IdleSeconds = 0,
    [switch]$DryRun,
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

function Get-Pctile([double[]]$Values, [double]$Pct) {
    if ($null -eq $Values -or $Values.Count -eq 0) { return $null }
    $sorted = @($Values | Sort-Object)
    $idx = [int][Math]::Floor(($sorted.Count - 1) * ($Pct / 100.0))
    return [double]$sorted[$idx]
}

function Get-Summary([double[]]$Values) {
    if ($null -eq $Values -or $Values.Count -eq 0) {
        return [ordered]@{ n = 0; p50Us = $null; p95Us = $null; p99Us = $null; meanUs = $null; minUs = $null; maxUs = $null }
    }
    $mean = ($Values | Measure-Object -Average).Average
    return [ordered]@{
        n = $Values.Count; p50Us = Get-ProperMedian $Values
        p95Us = Get-Pctile $Values 95.0; p99Us = Get-Pctile $Values 99.0
        meanUs = [double]$mean
        minUs = [double]($Values | Measure-Object -Minimum).Minimum
        maxUs = [double]($Values | Measure-Object -Maximum).Maximum
    }
}

function Expand-Argv([string[]]$ArgList, [hashtable]$Tokens) {
    $expanded = @()
    foreach ($elem in $ArgList) {
        $text = [string]$elem
        foreach ($k in $Tokens.Keys) { $text = $text.Replace($k, [string]$Tokens[$k]) }
        $expanded += $text
    }
    return $expanded
}

function Set-ChildEnv([object]$ModeEnv, [string]$ModeName, [string]$EndpointName) {
    $saved = @{}
    $setOne = {
        param([string]$Name, [string]$Value)
        if (-not $saved.ContainsKey($Name)) { $saved[$Name] = [Environment]::GetEnvironmentVariable($Name) }
        [Environment]::SetEnvironmentVariable($Name, $Value)
    }
    if ($ModeEnv) {
        foreach ($prop in $ModeEnv.PSObject.Properties) { & $setOne $prop.Name ([string]$prop.Value) }
    }
    if (-not $ModeEnv -or -not $ModeEnv.PSObject.Properties['TASK_MCP_TRANSPORT']) {
        & $setOne 'TASK_MCP_TRANSPORT' $ModeName
    }
    if ($ModeName -eq 'vectoripc' -and $EndpointName) {
        if (-not $ModeEnv -or -not $ModeEnv.PSObject.Properties['TASK_MCP_VIPC_ENDPOINT']) {
            & $setOne 'TASK_MCP_VIPC_ENDPOINT' $EndpointName
        }
    }
    return $saved
}

function Restore-ChildEnv([hashtable]$Saved) {
    foreach ($k in $Saved.Keys) { [Environment]::SetEnvironmentVariable($k, $Saved[$k]) }
}

function Set-ExplicitEnv($ModeEnv) {
    $saved = @{}
    if ($ModeEnv) {
        foreach ($prop in $ModeEnv.PSObject.Properties) {
            $saved[$prop.Name] = [Environment]::GetEnvironmentVariable($prop.Name)
            [Environment]::SetEnvironmentVariable($prop.Name, [string]$prop.Value)
        }
    }
    return $saved
}

function Test-DatasetContract($DatasetObj) {
    if (-not $DatasetObj) { return [ordered]@{ ok = $false; reason = 'contract.dataset missing' } }
    $modeEq = [string]$DatasetObj.equalityMode
    if ($modeEq -eq 'frozen') {
        if (-not $DatasetObj.seed -and -not $DatasetObj.generation) {
            return [ordered]@{ ok = $false; reason = 'frozen dataset needs seed or generation' }
        }
        return [ordered]@{ ok = $true; reason = 'frozen' }
    }
    if ($modeEq -eq 'normalized') {
        if (-not $DatasetObj.volatileFields -or @($DatasetObj.volatileFields).Count -eq 0) {
            return [ordered]@{ ok = $false; reason = 'normalized dataset needs volatileFields list' }
        }
        return [ordered]@{ ok = $true; reason = 'normalized' }
    }
    return [ordered]@{ ok = $false; reason = 'dataset.equalityMode must be frozen|normalized (live volatile snapshots flap strict equality)' }
}

function Resolve-ClientExe([string]$ExeName) {
    if ([System.IO.Path]::IsPathRooted($ExeName) -or $ExeName.Contains('\')) { return $ExeName }
    foreach ($dir in ($env:PATH -split ';')) {
        if ($dir) {
            $candidate = Join-Path $dir ($ExeName + '.exe')
            if (Test-Path -LiteralPath $candidate) { return $candidate }
        }
    }
    if ($ExeName -eq 'node') {
        $wellKnown = Join-Path $env:ProgramFiles 'nodejs\node.exe'
        if (Test-Path -LiteralPath $wellKnown) { return $wellKnown }
    }
    $resolved = Get-Command $ExeName -ErrorAction SilentlyContinue
    if ($resolved -and ([string]$resolved.Source).EndsWith('.exe')) { return [string]$resolved.Source }
    return $ExeName
}

function Resolve-FixtureLaunchExe([string]$ExeName) {
    # PowerShell Start-Process / ProcessStartInfo resolve FilePath against
    # the HARNESS process, not necessarily -WorkingDirectory. Contracts
    # resolve relative executable paths against the contract's directory;
    # resolving here makes TEMP scratch CWDs and normal repo CWD identical.
    if (-not $ExeName) { throw 'fixture executable is empty' }
    if ([System.IO.Path]::IsPathRooted($ExeName) -or $ExeName.Contains('/') -or $ExeName.Contains('\')) {
        $candidate = if ([System.IO.Path]::IsPathRooted($ExeName)) { $ExeName } else { Join-Path $contractDir $ExeName }
        $full = [System.IO.Path]::GetFullPath($candidate)
        if (-not (Test-Path -LiteralPath $full -PathType Leaf)) {
            throw "fixture executable not found relative to contract: $full"
        }
        return $full
    }
    return Resolve-ClientExe $ExeName
}

function Resolve-ContractScriptArgs([string[]]$ArgsList) {
    # Scripts named by the fixture contract are relative to the contract
    # itself, NOT the isolated runtime scratch workdir. Resolve only
    # existing script paths, never pipe names, session tokens, JSON params
    # or temporary metadata arguments.
    $result = @()
    foreach ($arg in $ArgsList) {
        $value = [string]$arg
        if ($value -match '\.(?:mjs|cjs|js|ps1)$' -and
            -not [System.IO.Path]::IsPathRooted($value) -and
            ($value.Contains('/') -or $value.Contains('\'))) {
            $candidate = [System.IO.Path]::GetFullPath((Join-Path $contractDir $value))
            if (Test-Path -LiteralPath $candidate -PathType Leaf) {
                $value = $candidate
            }
        }
        $result += $value
    }
    return ,$result
}

function Invoke-ClientDriver([string]$ExePath, [string[]]$ArgList, [string]$WorkDir, [int]$TimeoutSec) {
    $id = [guid]::NewGuid().ToString('N')
    $outLog = Join-Path $env:TEMP "vipc-parity-client-$id.out"
    $errLog = Join-Path $env:TEMP "vipc-parity-client-$id.err"
    $sp = @{
        FilePath = $ExePath; WorkingDirectory = $WorkDir; NoNewWindow = $true; PassThru = $true
        RedirectStandardOutput = $outLog; RedirectStandardError = $errLog
    }
    if ($ArgList -and $ArgList.Count -gt 1) { $sp['ArgumentList'] = @($ArgList[1..($ArgList.Count - 1)]) }
    $sw = [System.Diagnostics.Stopwatch]::StartNew()
    $proc = Start-Process @sp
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
    if (Test-Path -LiteralPath $outLog) { $stdout = Get-Content -LiteralPath $outLog -Raw }
    if (Test-Path -LiteralPath $errLog) { $stderr = Get-Content -LiteralPath $errLog -Raw }
    Remove-Item -LiteralPath $outLog, $errLog -Force -ErrorAction SilentlyContinue
    return [ordered]@{
        wallMs = [long]$sw.Elapsed.TotalMilliseconds; exitCode = $exitCode
        timedOut = $timedOut; stdout = $stdout; stderr = $stderr
    }
}

function Compare-Aggregates($LegacyAgg, $VectorAgg) {
    $row = [ordered]@{
        label = $LegacyAgg.label
        legacyP50Us = $LegacyAgg.medianOfRepMediansUs; vectoripcP50Us = $VectorAgg.medianOfRepMediansUs
        legacyP95Us = $LegacyAgg.medianOfRepP95Us; vectoripcP95Us = $VectorAgg.medianOfRepP95Us
        legacyP99Us = $LegacyAgg.medianOfRepP99Us; vectoripcP99Us = $VectorAgg.medianOfRepP99Us
        ratioP50 = $null; ratioP95 = $null; ratioP99 = $null
        p95ImprovementPct = $null; gate30Met = $null; note = $null
    }
    if ($LegacyAgg.medianOfRepMediansUs) { $row.ratioP50 = [double]$VectorAgg.medianOfRepMediansUs / [double]$LegacyAgg.medianOfRepMediansUs }
    if ($LegacyAgg.medianOfRepP95Us) {
        $row.ratioP95 = [double]$VectorAgg.medianOfRepP95Us / [double]$LegacyAgg.medianOfRepP95Us
        $row.p95ImprovementPct = (1.0 - $row.ratioP95) * 100.0
        $row.gate30Met = ($row.ratioP95 -le 0.7)
    }
    if ($LegacyAgg.medianOfRepP99Us) { $row.ratioP99 = [double]$VectorAgg.medianOfRepP99Us / [double]$LegacyAgg.medianOfRepP99Us }
    return $row
}

if ($TestParse) {
    $legacyRep = [ordered]@{ label = 'status'; p50s = @([double]12); p95s = @([double]14); p99s = @([double]16) }
    $vectorRep = [ordered]@{ label = 'status'; p50s = @([double]9); p95s = @([double]9); p99s = @([double]12) }
    $mkAgg = {
        param($Rep)
        [ordered]@{
            label = $Rep.label
            medianOfRepMediansUs = Get-ProperMedian $Rep.p50s
            medianOfRepP95Us = Get-ProperMedian $Rep.p95s
            medianOfRepP99Us = Get-ProperMedian $Rep.p99s
        }
    }
    $row = Compare-Aggregates (& $mkAgg $legacyRep) (& $mkAgg $vectorRep)
    $checks = @(
        @{ name = 'median even proper'; ok = ((Get-ProperMedian @([double]10, [double]20, [double]30, [double]40)) -eq 25.0) },
        @{ name = 'pctile p95 bench-index'; ok = ((Get-Pctile @([double]12, [double]13, [double]11, [double]14, [double]12) 95.0) -eq 13.0) },
        @{ name = 'summary p50'; ok = ((Get-Summary @([double]12, [double]13, [double]11, [double]14, [double]12)).p50Us -eq 12.0) },
        @{ name = 'ratio p95'; ok = ([Math]::Abs([double]$row.ratioP95 - (9.0 / 14.0)) -lt 0.0001) },
        @{ name = 'gate30 true at 9/14'; ok = ($row.gate30Met -eq $true) },
        @{ name = 'expand placeholders'; ok = (((Expand-Argv @('{mode}', '{op}') @{ '{mode}' = 'legacy'; '{op}' = 'status' }) -join ',') -eq 'legacy,status') },
        @{ name = 'dataset frozen ok'; ok = ((Test-DatasetContract ([pscustomobject]@{ equalityMode = 'frozen'; seed = 's' })).ok -eq $true) },
        @{ name = 'dataset live rejected'; ok = ((Test-DatasetContract ([pscustomobject]@{ equalityMode = 'live' })).ok -eq $false) },
        @{ name = 'dataset normalized needs fields'; ok = ((Test-DatasetContract ([pscustomobject]@{ equalityMode = 'normalized' })).ok -eq $false) },
        @{ name = 'alloc median aggregate'; ok = ((Get-ProperMedian @([double]3, [double]5, [double]4)) -eq 4.0) }
    )
    $failed = @($checks | Where-Object { -not $_.ok })
    foreach ($c in $checks) { Write-Host ("TestParse {0}: {1}" -f $(if ($c.ok) { 'PASS' } else { 'FAIL' }), $c.name) }
    if ($failed.Count -gt 0) { Write-Host 'TestParse: FAIL'; exit 2 }
    Write-Host 'TestParse: PASS (aggregation/comparison logic on synthetic samples only; no fixture/driver was run)'
    exit 0
}

if (-not $ContractJson) { throw '-ContractJson is required (integration fixture contract) or use -TestParse' }
$contractPath = [System.IO.Path]::GetFullPath($ContractJson)
if (-not (Test-Path -LiteralPath $contractPath)) { throw "contract not found: $contractPath" }
$contractDir = Split-Path -Parent $contractPath
$contract = Get-Content -LiteralPath $contractPath -Raw | ConvertFrom-Json
if ([string]$contract.schema -ne 'vectoripc-parity-fixture/1') {
    throw "unsupported contract schema '$($contract.schema)' (expected vectoripc-parity-fixture/1) - fail closed"
}
$endpointName = if ($contract.endpoint) { [string]$contract.endpoint } else { 'task.snapshot' }
$fixtureKind = if ($contract.fixtureKind) { [string]$contract.fixtureKind } else { '' }
$isCargoTestKind = ($fixtureKind -eq 'cargo-test-parity')
if ($fixtureKind -and $fixtureKind -ne 'headless-process-fixture' -and -not $isCargoTestKind) {
    throw "fixtureKind '$fixtureKind' is not a benchmarkable process fixture (cargo-test cross-layer stubs are conformance-only) - fail closed"
}
if ($isCargoTestKind) {
    if (-not $contract.cargoTest -or -not $contract.cargoTest.commands -or $contract.cargoTest.commands.Count -eq 0) {
        throw 'contract.cargoTest.commands must be a non-empty array for cargo-test-parity kind'
    }
    foreach ($ctCmd in $contract.cargoTest.commands) {
        if (-not $ctCmd.argv -or $ctCmd.argv.Count -eq 0) { throw 'contract.cargoTest.commands[].argv required' }
    }
    if ($IdleSeconds -gt 0) { throw '-IdleSeconds is not applicable to cargo-test precheck kind (idle requires headless fixture hold process)' }
}
$seedText = if ($contract.dataset -and $contract.dataset.seed) { [string]$contract.dataset.seed } else { '' }
$datasetCheck = Test-DatasetContract $contract.dataset
if (-not $datasetCheck.ok) { throw "contract dataset invalid: $($datasetCheck.reason)" }
if (-not $isCargoTestKind) {
    if (-not $contract.workloads -or $contract.workloads.Count -eq 0) { throw 'contract.workloads must be a non-empty array' }
    if (-not $contract.client -or -not $contract.client.argv -or $contract.client.argv.Count -eq 0) { throw 'contract.client.argv must be a non-empty array' }
    foreach ($modeName in @('legacy', 'vectoripc')) {
        $modeCfg = $contract.modes.$modeName
        if (-not $modeCfg -or -not $modeCfg.server -or -not $modeCfg.server.argv -or $modeCfg.server.argv.Count -eq 0) {
            throw "contract.modes.$modeName.server.argv must be a non-empty array"
        }
        if (-not $modeCfg.server.readyFile) { throw "contract.modes.$modeName.server.readyFile is required" }
        if (-not $modeCfg.server.pidFile -and -not $modeCfg.server.processName) {
            throw "contract.modes.$modeName.server needs pidFile or processName (CPU/memory sampling + stop)"
        }
    }
}
$hasSerializer = [bool]($contract.modes -and $contract.modes.serializer)
$hasHealthFile = [bool](($contract.health -and $contract.health.file) -or ($contract.modes.legacy.health -and $contract.modes.legacy.health.file) -or ($contract.modes.legacy.server.health -and $contract.modes.legacy.server.health.file) -or ($contract.modes.vectoripc.health -and $contract.modes.vectoripc.health.file) -or ($contract.modes.vectoripc.server.health -and $contract.modes.vectoripc.server.health.file))
$hasIdleHold = [bool]($contract.idle -and $contract.idle.hold)
if ($IdleSeconds -gt 0) {
    if (-not $hasIdleHold) {
        throw '-IdleSeconds requires contract.idle.hold.<legacy|vectoripc>.argv (fail closed; no fabricated idle)'
    }
    foreach ($idleModeName in @('legacy', 'vectoripc')) {
        $holdEntry = $contract.idle.hold.PSObject.Properties[$idleModeName]
        if (-not $holdEntry -or -not $holdEntry.Value.argv -or $holdEntry.Value.argv.Count -eq 0) {
            throw "contract.idle.hold.${idleModeName}.argv required for -IdleSeconds"
        }
        if ($IdleSeconds -ge 300 -and [string]$holdEntry.Value.kind -ne 'engaged-mcp') {
            throw "qualifying 300s run REQUIRES engaged-mcp hold (a parked sleep process is only listener idle, not an authenticated engaged session)"
        }
        if ([string]$holdEntry.Value.kind -eq 'engaged-mcp') {
            $interval = 0
            if (-not [int]::TryParse([string]$holdEntry.Value.intervalMs, [ref]$interval) -or $interval -lt 250 -or $interval -gt 20000) {
                throw "engaged-mcp hold requires intervalMs in 250..20000 (<30s Task engaged expiry)"
            }
            if (@($holdEntry.Value.argv) -notcontains '{proofFile}') {
                throw "engaged-mcp hold argv must include {proofFile} for independent heartbeat verification"
            }
            if ($IdleSeconds -ge 300) {
                # Independent Wave10 acceptance R1: a trusted "kind" alone
                # cannot certify 300s; the argv must invoke our exact real
                # MCP hold implementation, not a fabricated proof writer.
                $holdAv = @($holdEntry.Value.argv)
                $expectedHold = [System.IO.Path]::GetFullPath((Join-Path $PSScriptRoot 'bench-vectoripc-engaged-hold.mjs'))
                $holdScript = ''
                if ($holdAv.Count -gt 1) {
                    $holdScript = [string]$holdAv[1]
                    if (-not [System.IO.Path]::IsPathRooted($holdScript)) {
                        $holdScript = Join-Path $contractDir $holdScript
                    }
                    $holdScript = [System.IO.Path]::GetFullPath($holdScript)
                }
                if ($holdAv.Count -ne 7 -or [string]$holdAv[0] -ne 'node' -or
                    -not [string]::Equals($holdScript, $expectedHold, [System.StringComparison]::OrdinalIgnoreCase) -or
                    [string]$holdAv[2] -ne '{mode}' -or [string]$holdAv[3] -ne '{endpoint}' -or
                    [string]$holdAv[4] -ne '{legacyPipe}' -or [string]$holdAv[5] -ne '{proofFile}' -or
                    [string]$holdAv[6] -ne [string]$interval) {
                    throw "qualifying engaged-mcp hold MUST use the canonical Task MCP holder with exact mode, endpoint, pipe, proof, and matching interval arguments"
                }
            }
        }
    }
}

function Resolve-ContractPath([string]$Value) {
    if (-not $Value) { return $Value }
    if ([System.IO.Path]::IsPathRooted($Value)) { return $Value }
    return (Join-Path $contractDir $Value)
}

$taskRoot = Resolve-Path -LiteralPath (Join-Path $PSScriptRoot '..')
$stamp = (Get-Date).ToUniversalTime().ToString('yyyy-MM-ddTHH-mm-ssZ')
if (-not $OutJson) {
    $OutJson = Join-Path $taskRoot "docs\coordination\vectoripc\performance-parity-results-$stamp.json"
}
$OutJson = [System.IO.Path]::GetFullPath($OutJson)

if ($DryRun -and $isCargoTestKind) {
    Write-Host "DryRun: contract=$contractPath"
    Write-Host 'DryRun: fixtureKind=cargo-test-parity (correctness precheck only; no timing samples)'
    foreach ($ctCmd in $contract.cargoTest.commands) {
        $ctCwd = if ($ctCmd.cwd) { Resolve-ContractPath ([string]$ctCmd.cwd) } else { $contractDir }
        $ctArgs = ''
        if ($ctCmd.argv.Count -gt 1) { $ctArgs = (@($ctCmd.argv[1..($ctCmd.argv.Count - 1)]) -join ' ') }
        Write-Host "DryRun: command label=$($ctCmd.label) cwd=$ctCwd argv0=$($ctCmd.argv[0]) args=$ctArgs"
    }
    Write-Host 'DryRun: VALID (no process was started)'
    exit 0
}

if ($DryRun) {
    $seqNames = @()
    for ($cyc = 1; $cyc -le $Repetitions; $cyc++) { $seqNames += @('legacy', 'vectoripc', 'vectoripc', 'legacy') }
    if ($hasSerializer) { $seqNames += @("serializer x$Repetitions") }
    Write-Host "DryRun: contract=$contractPath"
    Write-Host "DryRun: endpoint=$endpointName seed=$seedText serializer=$hasSerializer fixtureKind=$(if ($fixtureKind) { $fixtureKind } else { '<undeclared>' })"
    Write-Host "DryRun: workloads=$(@($contract.workloads | ForEach-Object { "$($_.label):$($_.count)" }) -join ', ')"
    Write-Host "DryRun: server-block sequence (ABBA x$Repetitions): $($seqNames -join ' -> ')"
    $idleKinds = if ($hasIdleHold) { "legacy=$([string]$contract.idle.hold.legacy.kind) vectoripc=$([string]$contract.idle.hold.vectoripc.kind)" } else { "none" }
    $canQualify = ($IdleSeconds -ge 300 -and $contract.idle.hold.legacy.kind -eq "engaged-mcp" -and $contract.idle.hold.vectoripc.kind -eq "engaged-mcp")
    Write-Host "DryRun: idleSeconds=$IdleSeconds hold=$hasIdleHold kinds=$idleKinds canQualify=$canQualify"
    Write-Host "DryRun: healthFileDeclared=$hasHealthFile"
    Write-Host "DryRun: client argv[0]=$($contract.client.argv[0])"
    Write-Host 'DryRun: VALID (no process was started)'
    exit 0
}

# ---- environment record -------------------------------------------------------
$osInfo = 'unknown'; $cpuInfo = 'unknown'
try { $o = Get-CimInstance Win32_OperatingSystem -ErrorAction Stop; $osInfo = "$($o.Caption) $($o.Version) build $($o.BuildNumber)" } catch { }
try { $c = Get-CimInstance Win32_Processor -ErrorAction Stop; $cpuInfo = ([string]($c | Select-Object -First 1).Name).Trim() } catch { }
$envRecord = [ordered]@{
    capturedAt = (Get-Date).ToUniversalTime().ToString('o')
    hostname = $env:COMPUTERNAME; platform = "$osInfo x64"; cpuModel = $cpuInfo
    logicalCpus = $env:NUMBER_OF_PROCESSORS; powershell = $PSVersionTable.PSVersion.ToString()
}

if ($isCargoTestKind) {
    $precheckResults = @(); $precheckFailures = @(); $totalPassed = 0; $totalFailed = 0
    $ctSavedEnv = Set-ExplicitEnv $contract.cargoTest.env
    try {
        foreach ($ctCmd in $contract.cargoTest.commands) {
            $ctWorkDir = if ($ctCmd.cwd) { Resolve-ContractPath ([string]$ctCmd.cwd) } else { $contractDir }
            $ctArgs = @()
            if ($ctCmd.argv.Count -gt 1) { $ctArgs = @($ctCmd.argv[1..($ctCmd.argv.Count - 1)]) }
            $ctRun = Invoke-ClientDriver -ExePath ([string]$ctCmd.argv[0]) -ArgList $ctArgs -WorkDir $ctWorkDir -TimeoutSec $RunTimeoutSec
            $ctPassed = 0; $ctFailed = 0
            foreach ($ctLine in (($ctRun.stdout + "`n" + $ctRun.stderr) -split "`r?`n")) {
                $ctMatch = [regex]::Match($ctLine, 'test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed')
                if ($ctMatch.Success) { $ctPassed += [int]$ctMatch.Groups[1].Value; $ctFailed += [int]$ctMatch.Groups[2].Value }
            }
            $totalPassed += $ctPassed; $totalFailed += $ctFailed
            $ctOk = (-not $ctRun.timedOut) -and ($ctRun.exitCode -eq 0) -and ($ctFailed -eq 0) -and ($ctPassed -gt 0)
            if (-not $ctOk) { $precheckFailures += "cargoTest label=$($ctCmd.label) exit=$($ctRun.exitCode) timedOut=$($ctRun.timedOut) passed=$ctPassed failed=$ctFailed" }
            $tailOut = [string]$ctRun.stdout; if ($tailOut.Length -gt 4000) { $tailOut = $tailOut.Substring($tailOut.Length - 4000) }
            $tailErr = [string]$ctRun.stderr; if ($tailErr.Length -gt 3400) { $tailErr = $tailErr.Substring($tailErr.Length - 3400) }
            $precheckResults += [ordered]@{
                label = [string]$ctCmd.label; cwd = $ctWorkDir; argv0 = [string]$ctCmd.argv[0]
                wallMs = $ctRun.wallMs; exitCode = $ctRun.exitCode; timedOut = $ctRun.timedOut
                passed = $ctPassed; failed = $ctFailed
                stdoutTail = $tailOut; stderrTail = $tailErr
            }
            Write-Host ("precheck {0}: exit={1} passed={2} failed={3} wallMs={4}" -f $ctCmd.label, $ctRun.exitCode, $ctPassed, $ctFailed, $ctRun.wallMs)
        }
    } finally {
        Restore-ChildEnv $ctSavedEnv
    }
    $precheckResult = [ordered]@{
        tool = 'task/scripts/bench-vectoripc-native-parity.ps1'
        schema = 'vectoripc-parity-precheck/1'
        claimScope = 'Correctness precheck ONLY (existing in-crate parity/seam tests via cargo test). No latency samples, no timing claim, no synthetic-echo substitution. Byte/equality assertions live inside the tests themselves.'
        correctnessGatePass = ($precheckFailures.Count -eq 0)
        failures = $precheckFailures
        environment = $envRecord
        contract = [ordered]@{
            path = $contractPath
            sha256 = (Get-FileHash -LiteralPath $contractPath -Algorithm SHA256).Hash.ToLowerInvariant()
            fixtureKind = $fixtureKind; endpoint = $endpointName; datasetSeed = $seedText
        }
        totals = [ordered]@{ passed = $totalPassed; failed = $totalFailed; commands = $precheckResults.Count }
        commands = $precheckResults
        limitations = @(
            'Cargo test wall times are recorded for diagnosis only and are never latency samples.',
            'Pass counts are parsed from cargo test result lines; exit code must also be 0 with passed>0 or the precheck fails closed.',
            'Production-equivalent timing still requires the headless-process fixture (real dispatcher, frozen dataset, legacy per-request vs persistent VIPC).'
        )
    }
    $precheckDir = Split-Path -Parent $OutJson
    New-Item -ItemType Directory -Path $precheckDir -Force | Out-Null
    $precheckJson = $precheckResult | ConvertTo-Json -Depth 32
    [System.IO.File]::WriteAllText($OutJson, $precheckJson, (New-Object System.Text.UTF8Encoding($false)))
    Write-Host ""
    Write-Host "wrote: $OutJson"
    Write-Host "correctnessGatePass: $($precheckResult.correctnessGatePass) passed=$totalPassed failed=$totalFailed"
    if (-not $precheckResult.correctnessGatePass) { exit 1 }
    exit 0
}

$failures = @()
$script:LastDriverContext = $null
$idleResults = @()
$healthBlocks = @()
$runList = @()
$driverTempFiles = @()
$script:BenchScratchRoot = $null
$script:ScratchInfo = $null

function Restrict-DirectoryAcl([string]$PathValue) {
    try {
        $identity = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
        $icacls = Join-Path $env:SystemRoot 'System32\icacls.exe'
        if (-not (Test-Path -LiteralPath $icacls)) { return $false }
        & $icacls $PathValue '/inheritance:r' '/grant:r' "${identity}:(OI)(CI)F" | Out-Null
        return ($LASTEXITCODE -eq 0)
    } catch { return $false }
}

function Test-UnderTemp([string]$PathValue) {
    try {
        $full = [System.IO.Path]::GetFullPath($PathValue)
        $candidates = @($env:TEMP)
        $tempItem = Get-Item -LiteralPath $env:TEMP -ErrorAction SilentlyContinue
        if ($tempItem) { $candidates += $tempItem.FullName }
        foreach ($cand in $candidates) {
            if (-not $cand) { continue }
            $cp = [System.IO.Path]::GetFullPath($cand).TrimEnd('\')
            if ($full.StartsWith($cp + '\', [System.StringComparison]::OrdinalIgnoreCase) -or $full.Equals($cp, [System.StringComparison]::OrdinalIgnoreCase)) { return $true }
        }
    } catch { }
    return $false
}

function New-BenchScratchRoot {
    $root = Join-Path $env:TEMP ('vipc-parity-' + [guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $root -Force | Out-Null
    $restricted = Restrict-DirectoryAcl $root
    if (-not $restricted) { Write-Host "warning: could not restrict ACL on bench scratch dir (continuing; per-user TEMP ACL still applies): $root" }
    return [ordered]@{ root = $root; aclRestricted = $restricted }
}

function Get-ScratchPath([string]$Name) {
    $base = if ($script:BenchScratchRoot) { $script:BenchScratchRoot } else { $env:TEMP }
    return (Join-Path $base $Name)
}

function Start-FixtureServer([string]$ModeName) {
    $modeCfg = $contract.modes.$ModeName
    $srv = $modeCfg.server
    $workDir = $contractDir
    if ($srv.cwd) { $workDir = Resolve-ContractPath ([string]$srv.cwd) }
    elseif ($script:BenchScratchRoot) {
        # Always isolate each fixture's metadata under owner-restricted TEMP,
        # even when the contract lives in the repo. Otherwise a repo-local
        # contract silently writes a live session token into docs/ under the
        # repository's ACL. Executable argv[0] is resolved against contractDir
        # by Resolve-FixtureLaunchExe, so changing CWD does not affect binaries.
        $workDir = Join-Path $script:BenchScratchRoot ('run-' + $ModeName + '-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
        New-Item -ItemType Directory -Path $workDir -Force | Out-Null
    }
    # Relative metadata paths resolve against the fixture working directory (where bare argv filenames land);
    # rooted paths keep contract resolution. With workDir == contractDir this is identical to prior behavior.
    $resolveMeta = {
        param([string]$Declared)
        if ([System.IO.Path]::IsPathRooted($Declared)) { return Resolve-ContractPath $Declared }
        return (Join-Path $workDir $Declared)
    }
    $readyPath = & $resolveMeta ([string]$srv.readyFile)
    $pidPath = if ($srv.pidFile) { & $resolveMeta ([string]$srv.pidFile) } else { $null }
    if (Test-Path -LiteralPath $readyPath) { Remove-Item -LiteralPath $readyPath -Force }
    if ($srv.tokenFile) {
        $earlyTokenPath = & $resolveMeta ([string]$srv.tokenFile)
        if (Test-Path -LiteralPath $earlyTokenPath) { Remove-Item -LiteralPath $earlyTokenPath -Force }
    }
    $healthPathResolved = $null
    if ($modeCfg.health -and $modeCfg.health.file) { $healthPathResolved = & $resolveMeta ([string]$modeCfg.health.file) }
    elseif ($modeCfg.server.health -and $modeCfg.server.health.file) { $healthPathResolved = & $resolveMeta ([string]$modeCfg.server.health.file) }
    elseif ($contract.health -and $contract.health.file) { $healthPathResolved = & $resolveMeta ([string]$contract.health.file) }
    foreach ($metaPath in @($readyPath, $pidPath, $healthPathResolved)) {
        if (-not $metaPath) { continue }
        $metaDir = Split-Path -Parent $metaPath
        if ($metaDir -and -not (Test-Path -LiteralPath $metaDir)) { New-Item -ItemType Directory -Path $metaDir -Force | Out-Null }
        if ($metaDir -and (Test-Path -LiteralPath $metaDir) -and (Test-UnderTemp $metaDir)) { [void](Restrict-DirectoryAcl $metaDir) }
    }
    $tokens = @{
        '{mode}' = $ModeName; '{endpoint}' = $endpointName; '{seed}' = $seedText
        '{pidFile}' = $pidPath; '{readyFile}' = $readyPath; '{healthFile}' = $healthPathResolved
    }
    $argvExpanded = Expand-Argv @($srv.argv) $tokens
    $savedEnv = Set-ExplicitEnv $modeCfg.env
    try {
        $id = [guid]::NewGuid().ToString('N')
        $srvLog = Get-ScratchPath "vipc-parity-server-$id.out"
        $srvErr = Get-ScratchPath "vipc-parity-server-$id.err"
        $sp = @{
            FilePath = Resolve-FixtureLaunchExe ([string]$argvExpanded[0]); WorkingDirectory = $workDir
            NoNewWindow = $true; PassThru = $true
            RedirectStandardOutput = $srvLog; RedirectStandardError = $srvErr
        }
        if ($argvExpanded.Count -gt 1) { $sp['ArgumentList'] = @($argvExpanded[1..($argvExpanded.Count - 1)]) }
        $procObj = Start-Process @sp
    } finally {
        Restore-ChildEnv $savedEnv
    }
    $swReady = [System.Diagnostics.Stopwatch]::StartNew()
    $readySeen = $false
    while ($swReady.Elapsed.TotalSeconds -lt $ReadyTimeoutSec) {
        if (Test-Path -LiteralPath $readyPath) { $readySeen = $true; break }
        if ($procObj.HasExited) { break }
        Start-Sleep -Milliseconds 250
    }
    $swReady.Stop()
    $serverPid = $null
    if ($pidPath -and (Test-Path -LiteralPath $pidPath)) {
        $parsed = 0
        if ([int]::TryParse((Get-Content -LiteralPath $pidPath -Raw).Trim(), [ref]$parsed)) { $serverPid = $parsed }
    }
    if (-not $serverPid -and $srv.processName) {
        $cand = @(Get-Process -Name ([string]$srv.processName).Replace('.exe', '') -ErrorAction SilentlyContinue | Sort-Object StartTime -Descending)
        if ($cand.Count -gt 0) { $serverPid = $cand[0].Id }
    }
    if (-not $serverPid) { $serverPid = $procObj.Id }
    $tokenPathResolved = $null; $legacyPipePathResolved = $null; $readyDoc = $null
    if (Test-Path -LiteralPath $readyPath) {
        try { $readyDoc = Get-Content -LiteralPath $readyPath -Raw | ConvertFrom-Json } catch { }
    }
    if ($srv.tokenFile) { $tokenPathResolved = & $resolveMeta ([string]$srv.tokenFile) }
    elseif ($readyDoc -and $readyDoc.tokenFile) { $tokenPathResolved = & $resolveMeta ([string]$readyDoc.tokenFile) }
    if ($srv.legacyPipeFile) { $legacyPipePathResolved = & $resolveMeta ([string]$srv.legacyPipeFile) }
    elseif ($readyDoc -and $readyDoc.legacyPipeFile) { $legacyPipePathResolved = & $resolveMeta ([string]$readyDoc.legacyPipeFile) }
    $legacyPipeValue = ''
    if ($legacyPipePathResolved -and (Test-Path -LiteralPath $legacyPipePathResolved)) {
        $legacyPipeValue = (Get-Content -LiteralPath $legacyPipePathResolved -Raw).Trim()
        # Wave8 hygiene: legacy-pipe metadata can embed a token fragment in the pipe name; retain in memory only.
        Remove-Item -LiteralPath $legacyPipePathResolved -Force -ErrorAction SilentlyContinue
    }
    $tokenValue = $null
    if ($tokenPathResolved -and (Test-Path -LiteralPath $tokenPathResolved)) {
        try {
            $tokenValue = (Get-Content -LiteralPath $tokenPathResolved -Raw).Trim()
            Remove-Item -LiteralPath $tokenPathResolved -Force -ErrorAction SilentlyContinue
        } catch { }
    }
    # Wave8 hygiene: ready metadata (tokenFile/legacyPipeFile pointers; may embed token fragments) is never persisted after parse.
    if ($readyPath -and (Test-Path -LiteralPath $readyPath)) { Remove-Item -LiteralPath $readyPath -Force -ErrorAction SilentlyContinue }
    $healthSnap = $null; $healthStateText = $null
    if ($healthPathResolved -and (Test-Path -LiteralPath $healthPathResolved)) {
        try {
            $healthSnap = Get-Content -LiteralPath $healthPathResolved -Raw | ConvertFrom-Json
            foreach ($stateField in @('vectoripcHealth', 'state', 'phase', 'status')) {
                $stateProp = $healthSnap.PSObject.Properties[$stateField]
                if ($stateProp -and $null -ne $stateProp.Value) { $healthStateText = [string]$stateProp.Value; break }
            }
        } catch { }
    }
    return [ordered]@{
        mode = $ModeName; proc = $procObj; pid = [int]$serverPid
        ready = $readySeen; readyMs = [long]$swReady.Elapsed.TotalMilliseconds; tokenPath = $tokenPathResolved; legacyPipeValue = $legacyPipeValue
        readyPath = $readyPath; legacyPipePath = $legacyPipePathResolved; srvLog = $srvLog; srvErr = $srvErr
        healthSnapshot = $healthSnap; healthState = $healthStateText; healthPath = $healthPathResolved; tokenValue = $tokenValue
        workDir = $workDir; elapsedReadySec = $swReady.Elapsed.TotalSeconds
    }
}

function Stop-FixtureServer($ServerInfo) {
    $modeCfg = $contract.modes.($ServerInfo.mode)
    if ($modeCfg.server.shutdown -and ([string]$modeCfg.server.shutdown -ne 'kill-pid')) {
        Write-Host "fixture shutdown mode '$($modeCfg.server.shutdown)' not auto-executed by harness; falling back to pid stop"
    }
    try {
        $target = Get-Process -Id ([int]$ServerInfo.pid) -ErrorAction Stop
        Stop-Process -Id ([int]$ServerInfo.pid) -Force -ErrorAction SilentlyContinue
        $target.WaitForExit(5000) | Out-Null
    } catch { }
    try { if ($ServerInfo.proc -and -not $ServerInfo.proc.HasExited) { $ServerInfo.proc.Kill() } } catch { }
    foreach ($metaPath in @($ServerInfo.tokenPath, $ServerInfo.readyPath, $ServerInfo.legacyPipePath, $ServerInfo.srvLog, $ServerInfo.srvErr)) {
        if ($metaPath -and (Test-Path -LiteralPath $metaPath)) { Remove-Item -LiteralPath $metaPath -Force -ErrorAction SilentlyContinue }
    }
}

function Sample-Server([int]$ServerPid) {
    try {
        $p = Get-Process -Id $ServerPid -ErrorAction Stop
        return [ordered]@{
            cpuSec = $p.TotalProcessorTime.TotalSeconds
            workingSetBytes = [long]$p.WorkingSet64
            privateBytes = [long]$p.PrivateMemorySize64
        }
    } catch { return $null }
}

function Read-HealthSnapshot([string]$PathValue) {
    if (-not $PathValue -or -not (Test-Path -LiteralPath $PathValue)) { return $null }
    try {
        $snap = Get-Content -LiteralPath $PathValue -Raw | ConvertFrom-Json
        $stateText = $null
        foreach ($stateField in @('vectoripcHealth', 'state', 'phase', 'status')) {
            $stateProp = $snap.PSObject.Properties[$stateField]
            if ($stateProp -and $null -ne $stateProp.Value) { $stateText = [string]$stateProp.Value; break }
        }
        return [ordered]@{ snapshot = $snap; state = $stateText }
    } catch { return $null }
}

function Invoke-Workload([string]$ModeName, $ServerInfo, $Workload) {
    $modeCfg = $contract.modes.$ModeName
    $ctxBefore = $script:LastDriverContext
    $outDriver = Get-ScratchPath ("vipc-parity-driver-" + [guid]::NewGuid().ToString('N') + '.json')
    $script:driverTempFiles += $outDriver
    $tokens = @{
        '{mode}' = $ModeName; '{op}' = [string]$Workload.op; '{label}' = [string]$Workload.label
        '{count}' = [string]$Workload.count; '{out}' = $outDriver; '{seed}' = $seedText
        '{endpoint}' = $endpointName
        '{pid}' = $(if ($ctxBefore -and $null -ne $ctxBefore.pid) { [string]$ctxBefore.pid } else { '' })
        '{creationTicks}' = $(if ($ctxBefore -and $null -ne $ctxBefore.creationTicks) { [string]$ctxBefore.creationTicks } else { '' })
        '{legacyPipe}' = $(if ($ServerInfo) { [string]$ServerInfo.legacyPipeValue } else { '' })
        '{paramsJson}' = $(if ($Workload.params) { ($Workload.params | ConvertTo-Json -Compress -Depth 5) } else { '{}' })
    }
    $argvExpanded = Resolve-ContractScriptArgs (Expand-Argv @($contract.client.argv) $tokens)
    $workDir = if ($ServerInfo) { $ServerInfo.workDir } else { $contractDir }
    $savedEnv = Set-ChildEnv $(if ($modeCfg) { $modeCfg.env } else { $null }) $ModeName $endpointName
    $tokenSavedValue = $null; $tokenApplied = $false
    if ($ServerInfo -and $ServerInfo.tokenValue) {
        $tokenSavedValue = [Environment]::GetEnvironmentVariable('TASK_MCP_TOKEN')
        [Environment]::SetEnvironmentVariable('TASK_MCP_TOKEN', [string]$ServerInfo.tokenValue)
        $tokenApplied = $true
    }
    elseif ($ServerInfo -and $ServerInfo.tokenPath -and (Test-Path -LiteralPath $ServerInfo.tokenPath)) {
        $tokenSavedValue = [Environment]::GetEnvironmentVariable('TASK_MCP_TOKEN')
        $tokFallback = (Get-Content -LiteralPath $ServerInfo.tokenPath -Raw).Trim()
        Remove-Item -LiteralPath $ServerInfo.tokenPath -Force -ErrorAction SilentlyContinue
        [Environment]::SetEnvironmentVariable('TASK_MCP_TOKEN', $tokFallback)
        $tokenApplied = $true
    }
    $cpuBefore = $null; $cpuAfter = $null; $maxWs = $null; $maxPriv = $null; $sampleCount = 0
    try {
        if ($ServerInfo) { $s0 = Sample-Server ([int]$ServerInfo.pid); if ($s0) { $cpuBefore = $s0.cpuSec } }
        $clientExe = [string]$argvExpanded[0]
        $clientArgList = @()
        if ($argvExpanded.Count -gt 1) { $clientArgList = @($argvExpanded[1..($argvExpanded.Count - 1)]) }
        $psiCli = New-Object System.Diagnostics.ProcessStartInfo
        $psiCli.FileName = Resolve-FixtureLaunchExe $clientExe
        $psiCli.WorkingDirectory = $workDir
        $psiCli.UseShellExecute = $false
        $psiCli.RedirectStandardOutput = $true
        $psiCli.RedirectStandardError = $true
        if ($clientArgList.Count -gt 0) {
            $psiCli.Arguments = (($clientArgList | ForEach-Object {
                # Windows argv quoting: preserve JSON quotes even without spaces,
                # and double backslashes preceding quotes or the closing quote.
                if ($_ -match '[\s"]' -or [string]$_ -eq '') { '"' + ([string]$_ -replace '(\\*)"', '$1$1\"' -replace '(\\+)$', '$1$1') + '"' } else { [string]$_ }
            }) -join ' ')
        }
        $swCli = [System.Diagnostics.Stopwatch]::StartNew()
        $cliProc = New-Object System.Diagnostics.Process
        $cliProc.StartInfo = $psiCli
        [void]$cliProc.Start()
        $cliOutTask = $cliProc.StandardOutput.ReadToEndAsync()
        $cliErrTask = $cliProc.StandardError.ReadToEndAsync()
        while (-not $cliProc.HasExited -and $swCli.Elapsed.TotalSeconds -lt $RunTimeoutSec) {
            if ($ServerInfo) {
                $sm = Sample-Server ([int]$ServerInfo.pid)
                if ($sm) {
                    $sampleCount++
                    if ($null -eq $maxWs -or $sm.workingSetBytes -gt $maxWs) { $maxWs = $sm.workingSetBytes }
                    if ($null -eq $maxPriv -or $sm.privateBytes -gt $maxPriv) { $maxPriv = $sm.privateBytes }
                    $cpuAfter = $sm.cpuSec
                }
            }
            Start-Sleep -Milliseconds 200
        }
        $timedOut = $false; $exitCode = $null
        if ($cliProc.HasExited) { [void]$cliProc.WaitForExit(); try { $exitCode = $cliProc.ExitCode } catch { $exitCode = $null } }
        else {
            $timedOut = $true
            try { $cliProc.Kill() } catch { }
            [void]$cliProc.WaitForExit(5000)
        }
        $swCli.Stop()
        $cliStdout = ''; $cliStderr = ''
        $cliTasksDone = [System.Threading.Tasks.Task]::WaitAll([System.Threading.Tasks.Task[]]@($cliOutTask, $cliErrTask), 5000)
        if ($cliTasksDone) { $cliStdout = $cliOutTask.Result; $cliStderr = $cliErrTask.Result }
        try { $cliProc.Dispose() } catch { }
    } finally {
        if ($tokenApplied) { [Environment]::SetEnvironmentVariable('TASK_MCP_TOKEN', $tokenSavedValue) }
        Restore-ChildEnv $savedEnv
    }
    if ($ServerInfo) { $s1 = Sample-Server ([int]$ServerInfo.pid); if ($s1) { $cpuAfter = $s1.cpuSec } }
    $driver = $null; $driverErr = $null
    if (Test-Path -LiteralPath $outDriver) {
        try { $driver = Get-Content -LiteralPath $outDriver -Raw | ConvertFrom-Json } catch { $driverErr = $_.Exception.Message }
    } else { $driverErr = 'driver output file missing' }
    $latencies = @(); $attachValues = @(); $reqBytes = @(); $respBytes = @(); $allocCounts = @(); $allocBytes = @()
    $correct = $false
    if ($driver -and $driver.samples) {
        foreach ($sample in $driver.samples) {
            $latencies += ConvertTo-Double ([string]$sample.latencyUs)
            if ($null -ne $sample.requestBytes) { $reqBytes += [double]$sample.requestBytes }
            if ($null -ne $sample.responseBytes) { $respBytes += [double]$sample.responseBytes }
            if ($null -ne $sample.attachUs) { $attachValues += ConvertTo-Double ([string]$sample.attachUs) }
            if ($null -ne $sample.allocCount) { $allocCounts += [double]$sample.allocCount }
            if ($null -ne $sample.allocBytes) { $allocBytes += [double]$sample.allocBytes }
        }
        $correct = ($driver.equal -eq $true) -and ([int]$driver.okCount -eq [int]$driver.totalCount) -and ([int]$driver.samples.Count -eq [int]$driver.totalCount) -and ([int]$driver.totalCount -eq [int]$Workload.count)
        if ([string]$contract.dataset.equalityMode -eq 'frozen') {
            $expected = @($Workload.params.benchExpectedDigests)
            $correct = $correct -and ($driver.parityClaim -eq 'exact-frozen') -and ($driver.equalityMode -eq 'frozen') -and (@($driver.volatileFieldsNormalized | Where-Object { $null -ne $_ }).Count -eq 0) -and ($expected.Count -eq [int]$Workload.count)
            for ($i = 0; $i -lt $driver.samples.Count; $i++) {
                $s = $driver.samples[$i]
                if ($i -ge $expected.Count -or $s.ok -ne $true -or $s.invariantPass -ne $true -or [string]$s.normalizedDigest -cne [string]$expected[$i]) { $correct = $false }
            }
        }
        if ([string]$contract.dataset.equalityMode -eq 'normalized') {
            $correct = $correct -and ($null -ne $driver.volatileFieldsNormalized) -and (@($driver.volatileFieldsNormalized).Count -ge 1)
        }
        if ($Workload.dependsOn -and -not $ctxBefore) { $correct = $false }
        if ($driver.context) { $script:LastDriverContext = $driver.context }
    }
    $cpuDelta = $null
    if ($null -ne $cpuBefore -and $null -ne $cpuAfter) { $cpuDelta = $cpuAfter - $cpuBefore }
    return [ordered]@{
        mode = $ModeName; op = [string]$Workload.op; label = [string]$Workload.label
        wallMs = [long]$swCli.Elapsed.TotalMilliseconds; exitCode = $exitCode; timedOut = $timedOut
        correct = $correct; driverError = $driverErr
        volatileFieldsNormalized = $(if ($driver -and $driver.volatileFieldsNormalized) { @($driver.volatileFieldsNormalized) } else { $null })
        parityClaim = $(if ($driver -and $driver.parityClaim) { [string]$driver.parityClaim } else { $null })
        equalityMode = $(if ($driver -and $driver.equalityMode) { [string]$driver.equalityMode } else { $null })
        driverSuccessCount = $(if ($driver -and $null -ne $driver.successCount) { [int]$driver.successCount } else { $null })
        driverTypedErrorCount = $(if ($driver -and $null -ne $driver.typedErrorCount) { [int]$driver.typedErrorCount } else { $null })
        driverMalformedCount = $(if ($driver -and $null -ne $driver.malformedCount) { [int]$driver.malformedCount } else { $null })
        driverErrorCodeDistribution = $(if ($driver -and $driver.errorCodeDistribution) { $driver.errorCodeDistribution } else { $null })
        distinctDigestCount = $(if ($driver -and $null -ne $driver.distinctDigestCount) { [int]$driver.distinctDigestCount } else { $null })
        driverSampleDigests = $(if ($driver -and $driver.samples) { @($driver.samples | ForEach-Object { $_.normalizedDigest }) } else { $null })
        driverInvariantFailures = $(if ($driver -and $driver.samples) { @($driver.samples | ForEach-Object { $_.invariantFailures } | Sort-Object -Unique) } else { $null })
        driverPhaseTimingMediansUs = $(if ($driver -and $driver.phaseTimingMediansUs) { $driver.phaseTimingMediansUs } else { $null })
        driverPhaseTimingCount = $(if ($driver -and $null -ne $driver.phaseTimingCount) { [int]$driver.phaseTimingCount } else { $null })
        driverPhaseTimingRequested = $(if ($driver) { $driver.phaseTimingRequested -eq $true } else { $false })
        driverOutsideMcpClientMedianUs = $(if ($driver -and $null -ne $driver.outsideMcpClientMedianUs) { [double]$driver.outsideMcpClientMedianUs } else { $null })
        driverSamplePhases = $(if ($driver -and $driver.samples) { @($driver.samples | ForEach-Object { $_.phaseTiming }) } else { $null })
        latenciesUs = $latencies; attachUs = $attachValues
        requestBytesMedian = $(if ($reqBytes.Count) { Get-ProperMedian $reqBytes } else { $null })
        responseBytesMedian = $(if ($respBytes.Count) { Get-ProperMedian $respBytes } else { $null })
        allocCountMedian = $(if ($allocCounts.Count) { Get-ProperMedian $allocCounts } else { $null })
        allocBytesMedian = $(if ($allocBytes.Count) { Get-ProperMedian $allocBytes } else { $null })
        driverClientCpuUs = $(if ($driver -and $null -ne $driver.clientCpuUs) { [double]$driver.clientCpuUs } else { $null })
        serverCpuDeltaSecSampled = $cpuDelta; serverMaxWorkingSetBytes = $maxWs
        serverMaxPrivateBytes = $maxPriv; serverSampleCount = $sampleCount
        healthState = $(if ($ServerInfo) { $ServerInfo.healthState } else { $null })
        healthSnapshot = $(if ($ServerInfo) { $ServerInfo.healthSnapshot } else { $null })
        stdout = $cliStdout; stderr = $cliStderr
    }
}

try {
    $scratchInfo = New-BenchScratchRoot
    $script:BenchScratchRoot = $scratchInfo.root
    $script:ScratchInfo = $scratchInfo
    if ($IdleSeconds -ge 300 -and -not $scratchInfo.aclRestricted) {
        throw 'qualifying engaged idle requires owner-restricted temporary session token/proof storage; ACL hardening failed'
    }
    $sequence = @()
    for ($cycleIdx = 1; $cycleIdx -le $Repetitions; $cycleIdx++) {
        $sequence += [ordered]@{ cycle = $cycleIdx; mode = 'legacy' }
        $sequence += [ordered]@{ cycle = $cycleIdx; mode = 'vectoripc' }
        $sequence += [ordered]@{ cycle = $cycleIdx; mode = 'vectoripc' }
        $sequence += [ordered]@{ cycle = $cycleIdx; mode = 'legacy' }
        if ($hasSerializer) { $sequence += [ordered]@{ cycle = $cycleIdx; mode = 'serializer' } }
    }
    $harnessSw = [System.Diagnostics.Stopwatch]::StartNew()
    foreach ($block in $sequence) {
        $modeName = [string]$block.mode
        $serverInfo = $null
        if ($modeName -ne 'serializer') {
            $serverInfo = Start-FixtureServer $modeName
            if (-not $serverInfo.ready) {
                $failures += "$modeName cycle $($block.cycle): server not ready within ${ReadyTimeoutSec}s"
                Stop-FixtureServer $serverInfo
                continue
            }
            if ($serverInfo.healthState -and ([string]$serverInfo.healthState -match 'Fail')) {
                $failures += "$modeName cycle $($block.cycle): listener health FailedTerminal at block start state=$($serverInfo.healthState)"
                Stop-FixtureServer $serverInfo
                continue
            }
            Write-Host ("parity {0} cycle {1}: server pid={2} readyMs={3}" -f $modeName, $block.cycle, $serverInfo.pid, $serverInfo.readyMs)
        }
        try {
            foreach ($wl in $contract.workloads) {
                $res = Invoke-Workload $modeName $serverInfo $wl
                $res['cycle'] = $block.cycle
                $res['serverReadyMs'] = $(if ($serverInfo) { $serverInfo.readyMs } else { $null })
                $runList += $res
                if (-not $res.correct -or $res.timedOut -or $res.exitCode -ne 0) {
                    $failures += "$modeName/$($wl.label) cycle $($block.cycle): correct=$($res.correct) exit=$($res.exitCode) timedOut=$($res.timedOut) driverErr=$($res.driverError)"
                }
                Write-Host ("parity {0} cycle {1} {2}: n={3} wallMs={4} correct={5}" -f $modeName, $block.cycle, $wl.label, $res.latenciesUs.Count, $res.wallMs, $res.correct)
            }
        } finally {
            if ($serverInfo) {
                $endHealth = Read-HealthSnapshot $serverInfo.healthPath
                $expectedReq = 0
                foreach ($wlBlock in $contract.workloads) { $expectedReq += [int]$wlBlock.count }
                $deltaDisp = $null; $deltaResp = $null; $deltaMatches = $null
                $startSnap = $serverInfo.healthSnapshot
                if ($startSnap -and $endHealth -and $null -ne $startSnap.PSObject.Properties['requests_dispatched'] -and $null -ne $endHealth.snapshot.PSObject.Properties['requests_dispatched']) {
                    $deltaDisp = [long]$endHealth.snapshot.requests_dispatched - [long]$startSnap.requests_dispatched
                    if ($null -ne $startSnap.PSObject.Properties['responses_sent'] -and $null -ne $endHealth.snapshot.PSObject.Properties['responses_sent']) {
                        $deltaResp = [long]$endHealth.snapshot.responses_sent - [long]$startSnap.responses_sent
                        $deltaMatches = ($deltaDisp -eq $expectedReq -and $deltaResp -eq $expectedReq)
                    }
                }
                $deltaSeq = $null; $deltaCapPolls = $null; $progressObserved = $null
                if ($startSnap -and $endHealth -and $null -ne $startSnap.PSObject.Properties['accept_sequence'] -and $null -ne $endHealth.snapshot.PSObject.Properties['accept_sequence']) {
                    $deltaSeq = [long]$endHealth.snapshot.accept_sequence - [long]$startSnap.accept_sequence
                    $progressObserved = ($deltaSeq -gt 0)
                }
                if ($startSnap -and $endHealth -and $null -ne $startSnap.PSObject.Properties['capacity_saturated_polls'] -and $null -ne $endHealth.snapshot.PSObject.Properties['capacity_saturated_polls']) {
                    $deltaCapPolls = [long]$endHealth.snapshot.capacity_saturated_polls - [long]$startSnap.capacity_saturated_polls
                }
                if ($endHealth -and $endHealth.state -and ([string]$endHealth.state -match 'Fail')) {
                    $failures += "$modeName cycle $($block.cycle): listener health FailedTerminal at block end state=$($endHealth.state)"
                }
                $healthBlocks += [ordered]@{
                    mode = $modeName; cycle = $block.cycle
                    healthStartState = $serverInfo.healthState
                    healthEndState = $(if ($endHealth) { $endHealth.state } else { $null })
                    deltaRequestsDispatched = $deltaDisp; deltaResponsesSent = $deltaResp
                    expectedRequests = $expectedReq; deltaMatchesExpected = $deltaMatches
                    deltaAcceptSequence = $deltaSeq; deltaCapacitySaturatedPolls = $deltaCapPolls; progressObserved = $progressObserved
                    acceptSequenceStart = $(if ($startSnap -and $null -ne $startSnap.PSObject.Properties['accept_sequence']) { [long]$startSnap.accept_sequence } else { $null })
                    acceptSequenceEnd = $(if ($endHealth -and $null -ne $endHealth.snapshot.PSObject.Properties['accept_sequence']) { [long]$endHealth.snapshot.accept_sequence } else { $null })
                    note = 'Diagnostic/correctness only - counters are never timing input. Delta null when fixture health snapshot lacks counter fields.'
                }
                Stop-FixtureServer $serverInfo
            }
        }
    }
    if ($IdleSeconds -gt 0) {
        foreach ($idleMode in @('legacy', 'vectoripc')) {
            $idleServer = Start-FixtureServer $idleMode
            if (-not $idleServer.ready) {
                $failures += "idle/${idleMode}: server not ready"
                Stop-FixtureServer $idleServer
                continue
            }
            $idleHoldProc = $null; $idleSavedEnv = $null; $idleTokenSaved = $null; $idleTokenApplied = $false
            $holdProofPath = $null; $holdProof = $null; $holdChildPid = $null
            try {
                $holdCfg = $contract.idle.hold.PSObject.Properties[$idleMode].Value
                $holdKind = [string]$holdCfg.kind
                $holdProofPath = Get-ScratchPath ("vipc-parity-engaged-" + [guid]::NewGuid().ToString('N') + ".json")
                $holdTokens = @{
                    '{mode}' = $idleMode; '{endpoint}' = $endpointName; '{seed}' = $seedText
                    '{legacyPipe}' = $(if ($idleServer.legacyPipeValue) { [string]$idleServer.legacyPipeValue } else { 'unused-in-vectoripc-mode' }); '{pid}' = ''; '{creationTicks}' = ''
                    '{proofFile}' = $holdProofPath
                }
                $holdArgv = Resolve-ContractScriptArgs (Expand-Argv @($holdCfg.argv) $holdTokens)
                $idleModeCfg = $contract.modes.$idleMode
                $idleSavedEnv = Set-ChildEnv $(if ($idleModeCfg) { $idleModeCfg.env } else { $null }) $idleMode $endpointName
                if ($idleServer.tokenValue) {
                    $idleTokenSaved = [Environment]::GetEnvironmentVariable('TASK_MCP_TOKEN')
                    [Environment]::SetEnvironmentVariable('TASK_MCP_TOKEN', [string]$idleServer.tokenValue)
                    $idleTokenApplied = $true
                }
                elseif ($idleServer.tokenPath -and (Test-Path -LiteralPath $idleServer.tokenPath)) {
                    $idleTokenSaved = [Environment]::GetEnvironmentVariable('TASK_MCP_TOKEN')
                    $idleTokFallback = (Get-Content -LiteralPath $idleServer.tokenPath -Raw).Trim()
                    Remove-Item -LiteralPath $idleServer.tokenPath -Force -ErrorAction SilentlyContinue
                    [Environment]::SetEnvironmentVariable('TASK_MCP_TOKEN', $idleTokFallback)
                    $idleTokenApplied = $true
                }
                $holdId = [guid]::NewGuid().ToString('N')
                $holdLog = Get-ScratchPath "vipc-parity-hold-$holdId.out"
                $holdErr = Get-ScratchPath "vipc-parity-hold-$holdId.err"
                $spHold = @{
                    FilePath = Resolve-FixtureLaunchExe ([string]$holdArgv[0]); WorkingDirectory = $idleServer.workDir
                    NoNewWindow = $true; PassThru = $true
                    RedirectStandardOutput = $holdLog; RedirectStandardError = $holdErr
                }
                if ($holdArgv.Count -gt 1) { $spHold['ArgumentList'] = @($holdArgv[1..($holdArgv.Count - 1)]) }
                $idleHoldProc = Start-Process @spHold
                $proofReadFailures = 0; $maxHeartbeatAgeMs = 0; $heartbeatCount = 0
                if ($holdKind -eq 'engaged-mcp') {
                    # Start timing ONLY after one authenticated Task status request
                    # has succeeded over the real client transport. A parked
                    # listener or an uninitialized MCP process is not engaged.
                    $swHandshake = [System.Diagnostics.Stopwatch]::StartNew()
                    while ($swHandshake.Elapsed.TotalSeconds -lt [Math]::Min(20, $ReadyTimeoutSec)) {
                        $idleHoldProc.Refresh()
                        if ($idleHoldProc.HasExited) { break }
                        if (Test-Path -LiteralPath $holdProofPath) {
                            try {
                                $candidate = Get-Content -LiteralPath $holdProofPath -Raw | ConvertFrom-Json
                                if ($candidate.schema -eq 'task-vectoripc-engaged-hold/1' -and
                                    $candidate.mode -eq $idleMode -and $candidate.ready -eq $true -and
                                    $candidate.initialConnectionSucceeded -eq $true -and
                                    [int]$candidate.successfulHeartbeats -ge 1 -and [int]$candidate.mcpPid -gt 0) {
                                    $holdProof = $candidate
                                    $holdChildPid = [int]$candidate.mcpPid
                                    break
                                }
                            } catch { $proofReadFailures++ }
                        }
                        Start-Sleep -Milliseconds 150
                    }
                    $swHandshake.Stop()
                    if (-not $holdProof) { throw "idle/${idleMode}: no authenticated MCP status heartbeat (proof absent/invalid/child failed)" }
                    # Proof PID alone is untrusted. Require a live task-mcp
                    # binary parented by the exact holder we spawned, so a
                    # stale/reused PID cannot certify a disconnected channel.
                    $mcpIdentity = Get-CimInstance Win32_Process -Filter "ProcessId=$holdChildPid" -ErrorAction Stop
                    if (-not $mcpIdentity -or [int]$mcpIdentity.ParentProcessId -ne [int]$idleHoldProc.Id -or
                        [string]$mcpIdentity.Name -ne 'task-mcp.exe') {
                        throw "idle/${idleMode}: proof MCP child is not a live child of this hold process"
                    }
                }
                $srvCpu0 = $null; $holdCpu0 = $null; $srvCpu1 = $null; $holdCpu1 = $null
                $mcpCpu0 = $null; $mcpCpu1 = $null; $mcpMaxWs = $null
                $maxSrvWs = $null; $maxSrvPriv = $null; $maxHoldWs = $null; $maxHoldPriv = $null; $idleSampleCount = 0
                $swIdle = [System.Diagnostics.Stopwatch]::StartNew()
                while ($swIdle.Elapsed.TotalSeconds -lt $IdleSeconds) {
                    # A fixed one-second sleep AFTER Win32/JSON sampling drifts
                    # to ~1.1s cadence and loses ~10% coverage. Include work
                    # time in the sampling period, without fabricating samples.
                    $idleCycleStartedMs = $swIdle.ElapsedMilliseconds
                    $idleHoldProc.Refresh()
                    if ($idleHoldProc.HasExited) { throw "idle/${idleMode}: engaged hold process exited before $IdleSeconds seconds" }
                    $srvSample = Sample-Server ([int]$idleServer.pid)
                    $holdSample = Sample-Server ([int]$idleHoldProc.Id)
                    if ($holdKind -eq 'engaged-mcp') {
                        $mcpSample = Sample-Server $holdChildPid
                        if ($mcpSample) {
                            if ($null -eq $mcpCpu0) { $mcpCpu0 = $mcpSample.cpuSec }
                            $mcpCpu1 = $mcpSample.cpuSec
                            if ($null -eq $mcpMaxWs -or $mcpSample.workingSetBytes -gt $mcpMaxWs) { $mcpMaxWs = $mcpSample.workingSetBytes }
                        }
                        if (Test-Path -LiteralPath $holdProofPath) {
                            try {
                                $latestProof = Get-Content -LiteralPath $holdProofPath -Raw | ConvertFrom-Json
                                if ($latestProof.schema -ne 'task-vectoripc-engaged-hold/1' -or $latestProof.mode -ne $idleMode -or
                                    -not $latestProof.ready -or $latestProof.mcpPid -ne $holdChildPid -or
                                    [int]$latestProof.failedHeartbeats -gt 0) {
                                    throw "engaged MCP proof invalid or heartbeat failed"
                                }
                                $holdProof = $latestProof
                                $heartbeatCount = [int]$latestProof.successfulHeartbeats
                                $ageMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$latestProof.lastSuccessEpochMs
                                if ($ageMs -gt $maxHeartbeatAgeMs) { $maxHeartbeatAgeMs = $ageMs }
                                if ($ageMs -gt (2 * [int]$holdCfg.intervalMs + 8000)) {
                                    throw "engaged heartbeat stale for $ageMs ms (interval=$($holdCfg.intervalMs))"
                                }
                            } catch {
                                if ($_.Exception.Message -match '^engaged') { throw }
                                $proofReadFailures++
                            }
                        }
                    }
                    if ($srvSample) {
                        if ($null -eq $srvCpu0) { $srvCpu0 = $srvSample.cpuSec }
                        $srvCpu1 = $srvSample.cpuSec
                        if ($null -eq $maxSrvWs -or $srvSample.workingSetBytes -gt $maxSrvWs) { $maxSrvWs = $srvSample.workingSetBytes }
                        if ($null -eq $maxSrvPriv -or $srvSample.privateBytes -gt $maxSrvPriv) { $maxSrvPriv = $srvSample.privateBytes }
                    }
                    if ($holdSample) {
                        if ($null -eq $holdCpu0) { $holdCpu0 = $holdSample.cpuSec }
                        $holdCpu1 = $holdSample.cpuSec
                        if ($null -eq $maxHoldWs -or $holdSample.workingSetBytes -gt $maxHoldWs) { $maxHoldWs = $holdSample.workingSetBytes }
                        if ($null -eq $maxHoldPriv -or $holdSample.privateBytes -gt $maxHoldPriv) { $maxHoldPriv = $holdSample.privateBytes }
                    }
                    $idleSampleCount++
                    $idleCycleWorkMs = $swIdle.ElapsedMilliseconds - $idleCycleStartedMs
                    if ($idleCycleWorkMs -lt 1000) {
                        Start-Sleep -Milliseconds ([int](1000 - $idleCycleWorkMs))
                    }
                }
                $swIdle.Stop()
                $engagedVerified = $false; $lastHeartbeatAgeMs = $null
                if ($holdKind -eq 'engaged-mcp' -and $holdProof) {
                    # A qualifying run must be accompanied by many proven
                    # authenticated status replies, not a one-time start.
                    # Permit two scheduler skips; any prolonged dropout fails.
                    $minimumHeartbeats = if ($IdleSeconds -ge 300) {
                        [Math]::Max(2, [Math]::Floor(1000.0 * $IdleSeconds / [int]$holdCfg.intervalMs) - 2)
                    } else { 1 }
                    $lastHeartbeatAgeMs = [DateTimeOffset]::UtcNow.ToUnixTimeMilliseconds() - [long]$holdProof.lastSuccessEpochMs
                    $engagedVerified = ($holdProof.ready -eq $true -and
                        [int]$holdProof.failedHeartbeats -eq 0 -and
                        [int]$holdProof.successfulHeartbeats -ge $minimumHeartbeats -and
                        $lastHeartbeatAgeMs -ge 0 -and
                        $lastHeartbeatAgeMs -le (2 * [int]$holdCfg.intervalMs + 8000) -and
                        $null -ne $mcpCpu0 -and $null -ne $mcpCpu1)
                    if (-not $engagedVerified) {
                        $failures += "idle/${idleMode}: engagement proof invalid (count=$($holdProof.successfulHeartbeats) minimum=$minimumHeartbeats lastAgeMs=$lastHeartbeatAgeMs failures=$($holdProof.failedHeartbeats))"
                    }
                }
                $idleResults += [ordered]@{
                    mode = $idleMode; requestedSeconds = $IdleSeconds
                    kind = $(if ($holdKind) { $holdKind } else { 'parked-listener-only' })
                    engagedAuthenticated = $engagedVerified
                    qualifying = ($IdleSeconds -ge 300 -and $engagedVerified -and $swIdle.Elapsed.TotalSeconds -ge 300)
                    serverCpuDeltaSec = $(if ($null -ne $srvCpu0 -and $null -ne $srvCpu1) { $srvCpu1 - $srvCpu0 } else { $null })
                    holdCpuDeltaSec = $(if ($null -ne $holdCpu0 -and $null -ne $holdCpu1) { $holdCpu1 - $holdCpu0 } else { $null })
                    mcpClientCpuDeltaSec = $(if ($null -ne $mcpCpu0 -and $null -ne $mcpCpu1) { $mcpCpu1 - $mcpCpu0 } else { $null })
                    serverMaxWorkingSetBytes = $maxSrvWs; serverMaxPrivateBytes = $maxSrvPriv
                    holdMaxWorkingSetBytes = $maxHoldWs; holdMaxPrivateBytes = $maxHoldPriv
                    mcpClientMaxWorkingSetBytes = $mcpMaxWs
                    successfulHeartbeats = $(if ($holdProof) { [int]$holdProof.successfulHeartbeats } else { $null })
                    heartbeatIntervalMs = $(if ($holdKind -eq 'engaged-mcp') { [int]$holdCfg.intervalMs } else { $null })
                    maxHeartbeatAgeMs = $(if ($holdKind -eq 'engaged-mcp') { $maxHeartbeatAgeMs } else { $null })
                    lastHeartbeatAgeMs = $lastHeartbeatAgeMs
                    proofReadFailures = $proofReadFailures
                    sampleCount = $idleSampleCount; wallMs = [long]$swIdle.Elapsed.TotalMilliseconds
                }
            } finally {
                # The Node proof process owns a real task-mcp child. Only
                # terminate a child whose Win32 parent and executable name
                # match the exact holder we spawned; never kill a PID based
                # on an unverified proof alone.
                if ($holdChildPid -and $idleHoldProc) {
                    try {
                        $owned = Get-CimInstance Win32_Process -Filter "ProcessId=$holdChildPid" -ErrorAction Stop
                        if ($owned -and [int]$owned.ParentProcessId -eq [int]$idleHoldProc.Id -and
                            [string]$owned.Name -eq 'task-mcp.exe') {
                            Stop-Process -Id $holdChildPid -Force -ErrorAction SilentlyContinue
                        }
                    } catch { }
                }
                if ($idleHoldProc) { try { Stop-Process -Id $idleHoldProc.Id -Force -ErrorAction SilentlyContinue } catch { } }
                if ($holdProofPath -and (Test-Path -LiteralPath $holdProofPath)) {
                    Remove-Item -LiteralPath $holdProofPath -Force -ErrorAction SilentlyContinue
                }
                if ($idleTokenApplied) { [Environment]::SetEnvironmentVariable('TASK_MCP_TOKEN', $idleTokenSaved) }
                if ($idleSavedEnv) { Restore-ChildEnv $idleSavedEnv }
                Stop-FixtureServer $idleServer
            }
        }
    }
    $harnessSw.Stop()
}
finally {
    foreach ($tmpDriver in $script:driverTempFiles) {
        Remove-Item -LiteralPath $tmpDriver -Force -ErrorAction SilentlyContinue
    }
    try {
        if ($script:BenchScratchRoot -and (Test-Path -LiteralPath $script:BenchScratchRoot)) {
            $rootFull = [System.IO.Path]::GetFullPath($script:BenchScratchRoot)
            $leaf = Split-Path -Leaf $rootFull
            if ($leaf -match '^vipc-parity-[0-9a-f]{32}$' -and (Test-UnderTemp $rootFull)) {
                Remove-Item -LiteralPath $rootFull -Recurse -Force -ErrorAction SilentlyContinue
            }
        }
    } catch { }
}

# ---- aggregates -----------------------------------------------------------------
$aggList = @()
$labelsSeen = @()
foreach ($wl in $contract.workloads) { $labelsSeen += [string]$wl.label }
foreach ($modeName in @('legacy', 'vectoripc', 'serializer')) {
    foreach ($labelName in $labelsSeen) {
        $modeRuns = @($runList | Where-Object { $_.mode -eq $modeName -and $_.label -eq $labelName })
        if ($modeRuns.Count -eq 0) { continue }
        $repP50 = @(); $repP95 = @(); $repP99 = @(); $pooled = @(); $attachAll = @()
        $reqB = $null; $respB = $null; $cpuSum = 0.0; $cpuRuns = 0; $maxWsAll = $null; $maxPrivAll = $null
        $repAllocC = @(); $repAllocB = @(); $clientCpuVals = @()
        foreach ($mr in $modeRuns) {
            if ($mr.latenciesUs.Count -gt 0) {
                $sum = Get-Summary $mr.latenciesUs
                $repP50 += [double]$sum.p50Us; $repP95 += [double]$sum.p95Us; $repP99 += [double]$sum.p99Us
                $pooled += $mr.latenciesUs
            }
            $attachAll += $mr.attachUs
            if ($null -ne $mr.requestBytesMedian) { $reqB = $mr.requestBytesMedian }
            if ($null -ne $mr.responseBytesMedian) { $respB = $mr.responseBytesMedian }
            if ($null -ne $mr.allocCountMedian) { $repAllocC += [double]$mr.allocCountMedian }
            if ($null -ne $mr.allocBytesMedian) { $repAllocB += [double]$mr.allocBytesMedian }
            if ($null -ne $mr.driverClientCpuUs) { $clientCpuVals += [double]$mr.driverClientCpuUs }
            if ($null -ne $mr.serverCpuDeltaSecSampled) { $cpuSum += [double]$mr.serverCpuDeltaSecSampled; $cpuRuns++ }
            if ($null -ne $mr.serverMaxWorkingSetBytes -and ($null -eq $maxWsAll -or $mr.serverMaxWorkingSetBytes -gt $maxWsAll)) { $maxWsAll = $mr.serverMaxWorkingSetBytes }
            if ($null -ne $mr.serverMaxPrivateBytes -and ($null -eq $maxPrivAll -or $mr.serverMaxPrivateBytes -gt $maxPrivAll)) { $maxPrivAll = $mr.serverMaxPrivateBytes }
        }
        $aggList += [ordered]@{
            mode = $modeName; label = $labelName
            reps = $modeRuns.Count
            medianOfRepMediansUs = Get-ProperMedian $repP50
            medianOfRepP95Us = Get-ProperMedian $repP95
            medianOfRepP99Us = Get-ProperMedian $repP99
            pooled = Get-Summary $pooled
            attachUs = Get-Summary $attachAll
            requestBytesMedian = $reqB; responseBytesMedian = $respB
            allocCountMedianOfRepMedians = $(if ($repAllocC.Count) { Get-ProperMedian $repAllocC } else { $null })
            allocBytesMedianOfRepMedians = $(if ($repAllocB.Count) { Get-ProperMedian $repAllocB } else { $null })
            driverClientCpuUsMedian = $(if ($clientCpuVals.Count) { Get-ProperMedian $clientCpuVals } else { $null })
            serverCpuSecSampledPerInvocationMean = $(if ($cpuRuns -gt 0) { $cpuSum / $cpuRuns } else { $null })
            serverMaxWorkingSetBytes = $maxWsAll; serverMaxPrivateBytes = $maxPrivAll
            correctAllReps = (@($modeRuns | Where-Object { -not $_.correct }).Count -eq 0)
        }
    }
}

$comparisonRows = @()
foreach ($labelName in $labelsSeen) {
    $legAgg = @($aggList | Where-Object { $_.mode -eq 'legacy' -and $_.label -eq $labelName })
    $vipAgg = @($aggList | Where-Object { $_.mode -eq 'vectoripc' -and $_.label -eq $labelName })
    if ($legAgg.Count -gt 0 -and $vipAgg.Count -gt 0) {
        $comparisonRows += Compare-Aggregates $legAgg[0] $vipAgg[0]
    }
}

# Live/normalized conformance is not cross-transport response equality.
# Exact parity is defensible only when every measured sample in BOTH arms
# matched the SAME externally pinned expected per-sample digest.
$frozenExactParity = ($contract.dataset.equalityMode -eq 'frozen' -and
    $runList.Count -gt 0 -and
    @($runList | Where-Object { $_.mode -ne 'serializer' -and ($_.parityClaim -ne 'exact-frozen' -or -not $_.correct) }).Count -eq 0)
$result = [ordered]@{
    tool = 'task/scripts/bench-vectoripc-native-parity.ps1'
    schema = 'vectoripc-parity-performance/1'
    claimScope = 'Equivalent-workload parity fixture only. Adoption requires >=30% p95 gain at equal correctness (webview gate); no speedup is claimed by construction - report gate30Met verbatim.'
    correctnessGatePass = ($failures.Count -eq 0 -and @($runList | Where-Object { -not $_.correct }).Count -eq 0)
    crossTransportResponseEqualityVerified = ($frozenExactParity -and $failures.Count -eq 0)
    crossTransportEqualityScope = $(if ($frozenExactParity -and $failures.Count -eq 0) { 'same frozen digest sequence' } else { 'UNVERIFIED: per-mode conformance only (live/normalized, not equality)' })
    failures = @($failures)
    environment = $envRecord
    contract = [ordered]@{
        path = $contractPath
        sha256 = (Get-FileHash -LiteralPath $contractPath -Algorithm SHA256).Hash.ToLowerInvariant()
        endpoint = $endpointName; datasetSeed = $seedText
        datasetEqualityMode = $(if ($contract.dataset) { [string]$contract.dataset.equalityMode } else { $null })
        fixtureComposition = $(if ($contract.composition) { [string]$contract.composition } else { $null })
        datasetFingerprint = $(if ($contract.dataset -and $contract.dataset.fingerprint) { [string]$contract.dataset.fingerprint } else { $null })
        fixtureKind = $(if ($fixtureKind) { $fixtureKind } else { $null })
        fixtureTopology = $(if ($contract.topology) { [string]$contract.topology } else { $null })
        healthProbeDeclared = $hasHealthFile; benchScratch = $script:ScratchInfo
        serverArgv0 = [ordered]@{ legacy = [string]$contract.modes.legacy.server.argv[0]; vectoripc = [string]$contract.modes.vectoripc.server.argv[0] }
        repetitions = $Repetitions; harnessWallMs = $harnessSw.ElapsedMilliseconds
    }
    runs = $runList
    idleResults = $idleResults
    healthBlocks = $healthBlocks
    idleSecondsRequested = $IdleSeconds
    aggregates = $aggList
    comparison = $comparisonRows
    limitations = @(
        'Driver-internal latency timing is the fixture responsibility; harness wall times per client invocation are recorded as cross-check.',
        'Server CPU delta sampled at 200ms polling (first/last observed TotalProcessorTime per invocation); short invocations may under-sample - sampleCount recorded per run.',
        'Memory is sampled max working-set/private over invocation windows, not peak-between-samples.',
        'Legacy has no warm mode (per-request attach inherent); VectorIPC cold attach factored via attachUs + first-invocation serverReadyMs.',
        'Synthetic canonical ping/matrix results (performance-results-2026-12-13T20-44-25Z.json) are calibration only and are NOT used in this comparison.',
        'Cargo-test cross-layer fixtures (in-process stub dispatch, unique-endpoint remap) are conformance-only and rejected when fixtureKind is declared; production-equivalent runs require a headless process fixture for attributable CPU/memory.',
        'Production start() binds the sanctioned task.snapshot singleton: no other holder in the session during a run (a live Task with the adapter enabled => ENDPOINT_IN_USE => no readyFile => fail-closed recorded failure, no fallback). Serialized ABBA blocks only; shutdown frees the endpoint before the next block.',
        'Allocations and driver client CPU are recorded only when the fixture driver reports them (allocCount/allocBytes per sample, clientCpuUs per batch); absent fields aggregate to null, never fabricated.',
        'Listener health is read from the fixture-written health snapshot file at block start when contract.health.file is declared (Failed* state fails the block closed with no sampled workloads); without it, mid-block listener death surfaces only as workload failures - fixture liveness probes between blocks remain required. Health counters are diagnostic/correctness evidence only (end-of-block deltas in healthBlocks) and are never used as timing input; accept_sequence delta is a two-sample liveness diagnostic only (saturating — a zero delta at u64::MAX is indistinguishable from no-progress in the delta alone, start/end values are recorded), and capacity_saturated_polls counts occupied-loop pauses, not distinct denied peers.',
        'Terminal publication is CAS-claimed in current health.rs (claim_terminal AcqRel into PUBLISHING_TERMINAL; sole winner writes reason/native codes then Release-publishes final phase; snapshot() Acquire-loads phase first and masks terminal fields to None/zero until final). Harness gates only on Failed* phase and records snapshots verbatim; reason/code pairing is coherent in final snapshots but counters remain individually sampled (non-transactional across fields). Note: snapshot phase during a CAS reservation maps via from_raw default — treat Failed-with-reason-None at block boundaries as mid-publication evidence, not a timing signal.',
        'Engaged MCP idle: hold spawns real task-mcp, initializes stdio and invokes authenticated task_status every 5s on the same client. Qualifying 300s needs 300s after first authenticated reply, fresh continuous heartbeat proof and sampled MCP child. This is periodic session refresh, NOT zero-traffic kernel-channel idle. Parked listener-only holds are never qualifying.',
        'Idle captures server, holder and MCP child CPU/memory independently every second. Heartbeat counts, intervals, proof freshness and sampling coverage are emitted in idleResults. Shorter than 300s remains informational.',
        'Live/normalized response conformance is not exact response equality across transports. Only frozen-digest mode with fully verified expected sequence may set crossTransportResponseEqualityVerified=true.',
        'Fixture hygiene (Wave8): per-run unique scratch root under TEMP with owner-only ACL attempted via icacls (benchScratch.aclRestricted recorded); harness-owned logs/driver outputs live only there and are removed in finally; TEMP contracts without declared cwd get unique per-block workdirs so bare metadata filenames land in the restricted scratch; ready and legacy-pipe metadata files are deleted immediately after parse (values retained in memory only, token never written to results); token files are read-once-then-deleted on every path (Stop-FixtureServer re-attempts all metadata cleanup). Declared absolute fixture metadata paths outside the scratch remain fixture-owned locations with best-effort parent ACL restriction when under TEMP.'
    )
}

$outDir = Split-Path -Parent $OutJson
New-Item -ItemType Directory -Path $outDir -Force | Out-Null
# PowerShell 5.1 -Encoding UTF8 emits a BOM, which Node JSON.parse rejects.
# Emit standard BOM-free UTF-8 and preserve nested sampling evidence.
$json = $result | ConvertTo-Json -Depth 32
[System.IO.File]::WriteAllText($OutJson, $json, (New-Object System.Text.UTF8Encoding($false)))
Write-Host ""
Write-Host "wrote: $OutJson"
Write-Host "correctnessGatePass: $($result.correctnessGatePass)"
$aggList | ForEach-Object { [pscustomobject]$_ } | Format-Table mode, label, reps, medianOfRepMediansUs, medianOfRepP95Us, medianOfRepP99Us -AutoSize | Out-String | Write-Host
$comparisonRows | ForEach-Object { [pscustomobject]$_ } | Format-Table label, legacyP95Us, vectoripcP95Us, ratioP95, p95ImprovementPct, gate30Met -AutoSize | Out-String | Write-Host
if ($failures.Count -gt 0) { exit 1 }
if (-not $result.correctnessGatePass) { exit 1 }
exit 0
