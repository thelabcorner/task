# Wave 9 — dual-variant cancel/settle matrix runner.
#
# Stages hash-pinned copies of the canonical (pinned vendor) and 0.1.4
# candidate Windows transports into an isolated temporary build directory,
# compiles the same fault-injection translation unit against each variant,
# and reports exact source identity plus per-variant pass/fail.
#
# No file in either source tree is modified. The staged copies are read-only
# snapshots verified by SHA-256 before compiling; a mismatch aborts the run.

$ErrorActionPreference = "Stop"

$Repo      = "C:\Users\slooshied\WebstormProjects"
$Canonical = Join-Path $Repo "vector-ipc"
$Candidate = Join-Path $Repo "vector-ipc-readiness-poc"
$Harness   = Join-Path $Repo "task\tests\vectoripc-fault-tests"
$Stage     = Join-Path $env:TEMP "vectoripc-fault-wave9"

$CanonicalWinPipeHash = "D387773A6FF510A866D5D4C3C1C768DE4E7B19B359C67A8D161664AEB4DEF1EE"
$CandidateWinPipeHash = "0ED3FB02DCE683BF9F645DAC5CA024A20A8AF57EC7A31D2773F8A17048D49727"

function Get-Sha256([string]$Path) {
    return (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash
}

function Assert-Hash([string]$Path, [string]$Expected, [string]$Label) {
    $actual = Get-Sha256 $Path
    if ($actual -ne $Expected) {
        throw "$Label hash mismatch`n  expected $Expected`n  actual   $actual"
    }
    Write-Output ("{0}: sha256 {1} OK" -f $Label, $actual)
}

function Assert-Same([string]$Left, [string]$Right, [string]$Label) {
    $leftHash = Get-Sha256 $Left
    $rightHash = Get-Sha256 $Right
    if ($leftHash -ne $rightHash) {
        throw "$Label differs between candidate and canonical (candidate diff not confined?)"
    }
    Write-Output ("{0}: identical ({1})" -f $Label, $leftHash)
}

# vipc.h intentionally carries the 0.1.4 candidate version macros plus
# documentation-only comment edits. Enforce exactly that: after normalizing
# the version macros back to 0.1.3 and dropping full-line comments, the
# remaining code lines must be byte-identical.
function Get-CodeLines([string]$Path) {
    $result = @()
    foreach ($line in (Get-Content -LiteralPath $Path)) {
        $trim = $line.Trim()
        if ($trim -eq "") { continue }
        if ($trim.StartsWith("//")) { continue }
        if ($trim.StartsWith("/*")) { continue }
        if ($trim.StartsWith("*")) { continue }
        if ($trim.StartsWith("*/")) { continue }
        $result += $line
    }
    return $result
}

function Assert-HeaderVersionOnly([string]$CanonicalPath, [string]$CandidatePath, [string]$Label) {
    $canonicalLines = Get-CodeLines $CanonicalPath
    $candidateLines = Get-CodeLines $CandidatePath
    if ($canonicalLines.Count -ne $candidateLines.Count) {
        throw "$Label code line count differs after comment removal ($($canonicalLines.Count) vs $($candidateLines.Count))"
    }
    $versionChanges = 0
    for ($i = 0; $i -lt $canonicalLines.Count; $i++) {
        if ($canonicalLines[$i] -ceq $candidateLines[$i]) { continue }
        $c = $canonicalLines[$i].Trim()
        $d = $candidateLines[$i].Trim()
        if ($c -eq "#define VIPC_VERSION_PATCH 3u" -and $d -eq "#define VIPC_VERSION_PATCH 4u") { $versionChanges++; continue }
        if ($c -eq '#define VIPC_VERSION_STRING "0.1.3"' -and $d -eq '#define VIPC_VERSION_STRING "0.1.4"') { $versionChanges++; continue }
        throw "$Label unexpected code change at line $($i + 1): '$c' -> '$d'"
    }
    if ($versionChanges -ne 2) {
        throw "$Label expected exactly the 2 version macro changes, saw $versionChanges"
    }
    Write-Output ("{0}: code identical except VIPC_VERSION_PATCH/STRING 0.1.3 -> 0.1.4 (ABI unchanged)" -f $Label)
}

if (-not (Test-Path -LiteralPath $Harness)) {
    throw "harness directory missing: $Harness"
}
if (Test-Path -LiteralPath $Stage) {
    Remove-Item -LiteralPath $Stage -Recurse -Force
}
New-Item -ItemType Directory -Path $Stage | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Stage "canonical") | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Stage "candidate") | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Stage "core") | Out-Null
New-Item -ItemType Directory -Path (Join-Path $Stage "include") | Out-Null

Write-Output "=== source identity ==="
$candidateDescribe = (& git -C $Candidate describe --tags --always) 2>$null
$candidateHead = (& git -C $Candidate rev-parse HEAD) 2>$null
$canonicalHead = (& git -C $Canonical rev-parse HEAD) 2>$null
Write-Output "candidate worktree: $Candidate"
Write-Output "candidate commit:   $candidateHead ($candidateDescribe)"
Write-Output "canonical repo:     $Canonical"
Write-Output "canonical HEAD:     $canonicalHead"

Assert-Hash (Join-Path $Candidate "src\platform\win\vipc_win_pipe.c") $CandidateWinPipeHash "candidate win_pipe.c"
Assert-Hash (Join-Path $Canonical "src\platform\win\vipc_win_pipe.c") $CanonicalWinPipeHash "canonical win_pipe.c"

# The candidate diff must be confined to the Windows transport: shared core
# and public headers are byte-identical between the two trees.
Assert-Same (Join-Path $Candidate "src\core\vipc_protocol.c") (Join-Path $Canonical "src\core\vipc_protocol.c") "core/vipc_protocol.c"
Assert-Same (Join-Path $Candidate "src\core\vipc_status.c") (Join-Path $Canonical "src\core\vipc_status.c") "core/vipc_status.c"
Assert-Same (Join-Path $Candidate "include\vectoripc\vipc_protocol.h") (Join-Path $Canonical "include\vectoripc\vipc_protocol.h") "include/vectoripc/vipc_protocol.h"
Assert-Same (Join-Path $Candidate "include\vectoripc\vipc.hpp") (Join-Path $Canonical "include\vectoripc\vipc.hpp") "include/vectoripc/vipc.hpp"
Assert-HeaderVersionOnly (Join-Path $Canonical "include\vectoripc\vipc.h") (Join-Path $Candidate "include\vectoripc\vipc.h") "include/vectoripc/vipc.h"

Write-Output ""
Write-Output "=== staging ==="
Copy-Item -LiteralPath (Join-Path $Canonical "src\platform\win\vipc_win_pipe.c") -Destination (Join-Path $Stage "canonical\vipc_win_pipe.c")
Copy-Item -LiteralPath (Join-Path $Candidate "src\platform\win\vipc_win_pipe.c") -Destination (Join-Path $Stage "candidate\vipc_win_pipe.c")
Copy-Item -LiteralPath (Join-Path $Canonical "src\core\vipc_protocol.c") -Destination (Join-Path $Stage "core\vipc_protocol.c")
Copy-Item -LiteralPath (Join-Path $Canonical "src\core\vipc_status.c") -Destination (Join-Path $Stage "core\vipc_status.c")
Copy-Item -LiteralPath (Join-Path $Canonical "include\vectoripc") -Destination (Join-Path $Stage "include") -Recurse
Copy-Item -LiteralPath (Join-Path $Harness "cancel_matrix.c") -Destination (Join-Path $Stage "matrix.c")

Assert-Hash (Join-Path $Stage "canonical\vipc_win_pipe.c") $CanonicalWinPipeHash "staged canonical transport"
Assert-Hash (Join-Path $Stage "candidate\vipc_win_pipe.c") $CandidateWinPipeHash "staged candidate transport"

$cmakeLists = @'
cmake_minimum_required(VERSION 3.20)
project(vipc_fault_matrix C)

set(CMAKE_C_STANDARD 11)
set(CMAKE_C_STANDARD_REQUIRED ON)
set(CMAKE_C_EXTENSIONS OFF)

set(MATRIX_SOURCES matrix.c core/vipc_protocol.c core/vipc_status.c)

add_executable(matrix_canonical ${MATRIX_SOURCES})
target_include_directories(matrix_canonical PRIVATE include .)
target_compile_definitions(matrix_canonical PRIVATE
    WINPIPE_SOURCE="canonical/vipc_win_pipe.c"
    _WIN32_WINNT=0x0601)
target_compile_options(matrix_canonical PRIVATE /W4 /WX /sdl /guard:cf)
target_link_options(matrix_canonical PRIVATE /guard:cf)
target_link_libraries(matrix_canonical PRIVATE advapi32)

add_executable(matrix_candidate ${MATRIX_SOURCES})
target_include_directories(matrix_candidate PRIVATE include .)
target_compile_definitions(matrix_candidate PRIVATE
    WINPIPE_SOURCE="candidate/vipc_win_pipe.c"
    VARIANT_CANDIDATE=1
    _WIN32_WINNT=0x0601)
target_compile_options(matrix_candidate PRIVATE /W4 /WX /sdl /guard:cf)
target_link_options(matrix_candidate PRIVATE /guard:cf)
target_link_libraries(matrix_candidate PRIVATE advapi32)
'@
Set-Content -LiteralPath (Join-Path $Stage "CMakeLists.txt") -Value $cmakeLists -Encoding ASCII

Write-Output ""
Write-Output "=== configure + build (isolated: $Stage) ==="
& cmake -S $Stage -B (Join-Path $Stage "build") -G "Visual Studio 17 2022" -A x64 | Out-Host
if ($LASTEXITCODE -ne 0) { throw "cmake configure failed ($LASTEXITCODE)" }
& cmake --build (Join-Path $Stage "build") --config Release --parallel | Out-Host
if ($LASTEXITCODE -ne 0) { throw "cmake build failed ($LASTEXITCODE)" }

Write-Output ""
Write-Output "=== run ==="
$results = @()
foreach ($target in @("matrix_canonical", "matrix_candidate")) {
    $exe = Join-Path $Stage ("build\Release\{0}.exe" -f $target)
    & $exe
    $results += [pscustomobject]@{ Target = $target; Exit = $LASTEXITCODE }
}

Write-Output ""
Write-Output "=== summary ==="
foreach ($r in $results) {
    Write-Output ("{0,-18} exit {1}" -f $r.Target, $r.Exit)
}
$bad = $results | Where-Object { $_.Exit -ne 0 }
if ($bad) {
    throw ("fault matrix failures: " + (($bad | ForEach-Object { $_.Target }) -join ", "))
}
Write-Output "staged build directory: $Stage"
