//! Shared native HWND property protocol for an already-running Task instance.
//!
//! The per-launch random named event proves usable initial UI to the bridge that
//! launched Task. That event disappears when its short-lived bridge exits.
//! Later IFEO launches require a fresh timestamped HWND-local heartbeat, not a
//! permanent first-paint bit. The renderer refreshes it only while a native
//! process snapshot is available; the bridge rejects stale or future values.
//! Destroying the window automatically removes the marker.

pub const WINDOW_READY_PROPERTY: &str = "Task.NativeFrontendReady.V2";

/// Encode the monotonic GetTickCount64 value for storage in an HWND property.
/// A 32-bit build fails closed after its pointer-sized property cannot hold the
/// timestamp; supported release targets are 64-bit Windows.
#[allow(dead_code)] // The main Task binary writes the shared marker; the bridge only reads it.
pub fn encode_ready_timestamp(tick_ms: u64) -> Option<usize> {
    let encoded = usize::try_from(tick_ms).ok()?;
    (encoded != 0).then_some(encoded)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ready_property_protocol_is_versioned() {
        assert_eq!(WINDOW_READY_PROPERTY, "Task.NativeFrontendReady.V2");
        assert!(!WINDOW_READY_PROPERTY.contains('\0'));
    }

    #[test]
    fn marker_timestamp_must_be_nonzero_and_pointer_representable() {
        assert_eq!(encode_ready_timestamp(0), None);
        assert_eq!(encode_ready_timestamp(42), Some(42usize));
        #[cfg(target_pointer_width = "32")]
        assert_eq!(encode_ready_timestamp(u64::from(u32::MAX) + 1), None);
    }

}