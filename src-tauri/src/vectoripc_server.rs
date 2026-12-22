//! Integration-facing VectorIPC server entrypoint (server-adapter lane).
//!
//! The canonical native transport lives in
//! `crate::vectoripc_server_adapter` (coordinator-owned, verified):
//! bounded accept/worker lifecycle, health publication, header
//! conformance, counters, and shutdown joins all stay there. This
//! module owns only the integration seam for that adapter:
//! sanctioned-endpoint config validation and generation capture at
//! start. It duplicates no transport, authentication, dispatch, or
//! lifecycle logic — start/stop delegate to the existing
//! `AgentAccess` wiring (`start_vectoripc_adapter` /
//! `stop_vectoripc_adapter`), which in turn drives the adapter over
//! `dispatch_payload`.
//!
//! The pure core (config + generation capture) is std-only so it can
//! be validated standalone; the `AgentAccess` delegation below is
//! compiled only when the integration owner declares this module
//! under the `vectoripc` feature in `lib.rs`.

/// The one sanctioned production endpoint token. Mirrors
/// `task_ipc_contract::ENDPOINT_TOKEN`; the endpoint is a public
/// per-session singleton name, never a credential.
pub(crate) const SANCTIONED_ENDPOINT: &str = "task.snapshot";

/// Integration-supplied server configuration. The endpoint allowlist
/// has exactly one member by architecture decision (fixed singleton);
/// any other value — including grammar-valid tokens, paths, or empty
/// strings — is rejected at construction, never passed onward.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub(crate) struct ServerConfig {
    endpoint: &'static str,
}

impl ServerConfig {
    /// Production configuration with the sanctioned endpoint.
    pub(crate) fn production() -> Self {
        Self {
            endpoint: SANCTIONED_ENDPOINT,
        }
    }

    /// Validates an integration-supplied endpoint against the
    /// exact-match allowlist. No default, no fallback, no grammar-only
    /// acceptance: only the sanctioned token is bindable.
    pub(crate) fn new(endpoint: &str) -> Result<Self, String> {
        if endpoint == SANCTIONED_ENDPOINT {
            Ok(Self {
                endpoint: SANCTIONED_ENDPOINT,
            })
        } else {
            Err(format!(
                "VectorIPC endpoint must be exactly {SANCTIONED_ENDPOINT:?}"
            ))
        }
    }

    pub(crate) fn endpoint(&self) -> &'static str {
        self.endpoint
    }
}

/// Source of the live AgentAccess session generation. Implemented
/// for the real `AgentAccess` by the integration wiring below; tests
/// use mocks. The generation is an incarnation tag, not a credential.
pub(crate) trait GenerationSource {
    fn current_generation(&self) -> Option<u64>;
}

/// Capture the live generation exactly once at adapter start.
/// `None` (disabled) and `0` (revoked sentinel) both fail closed:
/// no adapter instance may be started against them.
pub(crate) fn capture_generation(source: &impl GenerationSource) -> Result<u64, String> {
    match source.current_generation() {
        Some(generation) if generation != 0 => Ok(generation),
        _ => Err("Agent access generation not active".into()),
    }
}

/// Capture-then-start with the captured generation passed unchanged
/// to the starter. If the starter fails, the error propagates and no
/// generation is reported as bound. The starter must bind exactly
/// the captured generation (the production starter re-checks
/// liveness at bind inside `AdapterSession::start`).
pub(crate) fn start_with<S: GenerationSource>(
    source: &S,
    starter: impl FnOnce(u64) -> Result<(), String>,
) -> Result<u64, String> {
    let generation = capture_generation(source)?;
    starter(generation)?;
    Ok(generation)
}

#[cfg(feature = "vectoripc")]
impl GenerationSource for crate::agent_bridge::AgentAccess {
    fn current_generation(&self) -> Option<u64> {
        crate::agent_bridge::AgentAccess::current_generation(self)
    }
}

/// Start the VectorIPC adapter for the currently enabled session.
/// Captures the generation first, delegates the bind to the existing
/// integration wiring, then verifies the bound generation is still
/// the captured one; on any mismatch it stops the adapter and fails
/// closed rather than reporting a stale generation as bound.
#[cfg(feature = "vectoripc")]
pub(crate) fn start(
    access: &std::sync::Arc<crate::agent_bridge::AgentAccess>,
) -> Result<u64, String> {
    let _config = ServerConfig::production();
    let generation = capture_generation(access.as_ref())?;
    crate::agent_bridge::AgentAccess::start_vectoripc_adapter_for_generation(
        access.as_ref(),
        std::sync::Arc::clone(access),
        generation,
    )?;
    match access.current_generation() {
        Some(current) if current == generation => Ok(generation),
        _ => {
            // A concurrently enabled newer generation may already own the
            // singleton. Only clean up our captured generation; a broad
            // stop would revoke a legitimately rebound listener.
            crate::agent_bridge::AgentAccess::stop_vectoripc_adapter_for_generation(
                access.as_ref(), generation,
            );
            Err("Agent access generation changed during VectorIPC start".into())
        }
    }
}

/// Stop and join the VectorIPC adapter via the existing integration
/// wiring. Revocation is immediate at the dispatch seam regardless
/// of join latency; this call only drives shutdown to completion.
#[cfg(feature = "vectoripc")]
pub(crate) fn stop(access: &crate::agent_bridge::AgentAccess) {
    crate::agent_bridge::AgentAccess::stop_vectoripc_adapter(access);
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::cell::Cell;

    struct MockSource(Option<u64>);
    impl GenerationSource for MockSource {
        fn current_generation(&self) -> Option<u64> {
            self.0
        }
    }

    #[test]
    fn only_the_sanctioned_endpoint_is_accepted() {
        assert_eq!(
            ServerConfig::new("task.snapshot").unwrap().endpoint(),
            "task.snapshot"
        );
        assert_eq!(ServerConfig::production().endpoint(), "task.snapshot");
        for bad in [
            "",
            "task.snapshot ",
            "Task.snapshot",
            "task.other",
            "..",
            r"\\.\pipe\VectorIPC.1.task.snapshot",
            "a/b",
        ] {
            assert!(ServerConfig::new(bad).is_err(), "must reject {bad:?}");
        }
    }

    #[test]
    fn capture_rejects_disabled_and_zero_generation() {
        assert!(capture_generation(&MockSource(None)).is_err());
        assert!(capture_generation(&MockSource(Some(0))).is_err());
        assert_eq!(capture_generation(&MockSource(Some(7))).unwrap(), 7);
    }

    #[test]
    fn start_with_passes_captured_generation_exactly_once() {
        let calls = Cell::new(0u32);
        let seen = Cell::new(0u64);
        let bound = start_with(&MockSource(Some(42)), |generation| {
            calls.set(calls.get() + 1);
            seen.set(generation);
            Ok(())
        })
        .unwrap();
        assert_eq!(bound, 42);
        assert_eq!(calls.get(), 1);
        assert_eq!(seen.get(), 42);
    }

    #[test]
    fn start_with_never_starts_when_generation_inactive() {
        let calls = Cell::new(0u32);
        let result = start_with(&MockSource(None), |_| {
            calls.set(calls.get() + 1);
            Ok(())
        });
        assert!(result.is_err());
        assert_eq!(calls.get(), 0);
    }

    #[test]
    fn starter_error_propagates_without_reporting_bound() {
        let result = start_with(&MockSource(Some(9)), |_| Err("bind failed".into()));
        assert_eq!(result.unwrap_err(), "bind failed");
    }
}
