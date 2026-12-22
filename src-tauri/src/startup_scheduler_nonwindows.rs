//! Non-Windows stub keeps the shared inventory/batch code portable.
//! Native Scheduler enumeration and mutation are available only on Windows.
use crate::system_inventory::StartupEntry;

pub(crate) struct SchedulerSession;
impl SchedulerSession {
    pub(crate) fn new() -> Result<Self, String> {
        Err("Task Scheduler requires Windows".into())
    }
    pub(crate) fn enumerate(&self) -> Result<Vec<StartupEntry>, String> {
        Err("Task Scheduler requires Windows".into())
    }
    pub(crate) fn set_enabled(&self, _: &str, _: &str, _: bool, _: bool) -> Result<(), String> {
        Err("Task Scheduler requires Windows".into())
    }
}
