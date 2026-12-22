# vectoripc-sys (vendored in Task)

Raw Rust FFI bindings for the VectorIPC C ABI v1 (`VIPC/1.0`), with a
reproducible, offline native build. This is the **Stage B** crate:
the native sources are vendored inside the Task repository so shipping
builds need no sibling checkout of the upstream `vector-ipc` repo.

## Provenance & reproducibility

- `vendor/` contains a minimal vendored copy of the upstream native
  sources, byte-identical to
  [thelabcorner/vector-ipc](https://github.com/thelabcorner/vector-ipc)
  merged main commit `fab6e9397ddcdb63b2faa5a30742a42bb5514d67`
  (VectorIPC v0.1.4 native hardening, merged PR #4):
  the two public headers, `src/core/vipc_protocol.c`,
  `src/core/vipc_status.c`, the Windows pipe transport, the POSIX
  unsupported stub, and the MIT `LICENSE` (also at the crate root).
- `vendor/MANIFEST.sha256` records the upstream repository/tag/commit
  and the SHA-256 of every vendored file. `build.rs` verifies all
  digests (self-contained SHA-256, known-vector checked) before
  compiling and fails on any mismatch. Regenerate the manifest only
  from a verified upstream tag tree.
- No network fetch, git checkout, sibling path, or workstation-specific
  path is involved in a routine build. The only external build input
  is the `cc` compiler-driver crate (floor `1.11.0` in `Cargo.toml`);
  consumer lockfiles (`src-tauri`, `agent-mcp`) pin the resolved
  version. Build with `--locked --offline` once the cache is warm.
- Source list and flags mirror the upstream CMake `vectoripc` static
  library: MSVC `/W4 /WX /sdl`, GCC/Clang
  `-Wall -Wextra -Wpedantic -Wshadow -Wconversion`, Windows defines
  `WIN32_LEAN_AND_MEAN`, `NOMINMAX`, `_WIN32_WINNT=0x0601`, and a
  Windows-target public link to `advapi32`. One documented deviation:
  CMake's `/guard:cf` is an INTERFACE link option there and Cargo
  does not propagate it through a sys crate; consumers needing
  Control Flow Guard add it at their final link.
- The ExtendScript ExternalObject adapter and its ESABI FetchContent
  dependency are excluded by construction.

## Use (integration-owned wiring)

```toml
[dependencies]
vectoripc-sys = { path = "../crates/vectoripc-sys" }
```

This is a `-sys` crate: every function is `unsafe extern "C"`. Safe
ownership, timeouts, and product protocol belong in a wrapper above
it. Operation IDs `>= VIPC_APP_OPERATION_MIN` (`0x100`) are
application-owned; this crate freezes none. The POSIX transport is
the upstream explicit-`UNSUPPORTED` stub until the Unix-domain
transport lands upstream — do not claim portability. Static linking
only: no new shipped DLL or sidecar executable.

## Verify

```powershell
cargo test --locked --offline
```

At-decision vendor-pin verification (packaging gate; offline, compares
every manifest SHA-256 and git blob hash against upstream tag `v0.1.3`
and canonical `HEAD` — exit 0 only on full match):

```powershell
powershell -NoProfile -File vendor\verify-vendor.ps1
# explicit canonical checkout / ref:
powershell -NoProfile -File vendor\verify-vendor.ps1 -CanonicalRepo C:\path\to\vector-ipc -Ref daf0d4f955b30fa6786181642caa036e3dc81b7d
```
