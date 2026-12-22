# Task MCP management architecture — 2026-12-13

Supersedes the earlier proposal for per-operation approval dialogs. Task exposes a user-controlled, persistent local read/write capability, not an approval broker.

## Architecture

- Task's native process remains the authority; the MCP companion adapts protocol requests to the selected legacy named pipe or VectorIPC transport. No second sampler, shell runner, elevation, or background service.
- The startup preference is independent of enrollment and operation authority. Pairing material is generated locally and persisted using Windows DPAPI. The paired legacy address is stable; VectorIPC uses its existing endpoint. The copied client config remains usable across ordinary Task restarts. Disable access to revoke the pairing; re-enabling creates new credentials.
- Management defaults off. The explicit Settings toggle grants authenticated local clients process management, and its persistent marker is bound to the current pairing. No per-operation dialog. The shared grant is checked in the native bridge, including when the operation executes. Revocation synchronizes with in-flight mutation execution.
- Process actions require an exact PID and decimal creation FILETIME, not a name or broad selector. Native handle identity validation, critical/protected-process checks and OS access restrictions remain authoritative. Priority, affinity and efficiency changes use prior-state comparisons where applicable. No realtime priority or implicit elevation.
- Termination acknowledges the native request, not a confirmed exit. Reinspect to confirm the result. Never replay a possibly delivered mutation automatically; after uncertain delivery inspect live state.
- Read-only diagnostics reuse Task's existing hardware, port, service and startup providers; bounded pages retain source/availability semantics and omit unnecessary command-line data.
- The shared operation registry preserves the original seven IDs, adds process operations 0x110–0x116 and diagnostic operations 0x120–0x123. Both transports use the same native dispatch.
- Closing Task stops the listener. Its next launch restores explicitly enabled access. This is not an always-running Windows service or installation of OS autostart.

## Verification gates

Test pairing reload/revocation, persisted management permission, invalid credentials, exact process identity, disposable-child termination, operation mapping, source availability and client reconnection. Test packaged app close/relaunch and installed-client integration independently from source/unit tests.

## Boundaries

One pairing is shared by configured clients; disabling access revokes all of them. Service/startup diagnostics are read-only. Do not claim deployment or packaged end-to-end certification from a source build. No unrelated staging, commits or installer/system modifications.
