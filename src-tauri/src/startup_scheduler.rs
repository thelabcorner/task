//! Native Task Scheduler 2.0 enumeration and source-aware state changes.
//!
//! No powershell.exe, schtasks.exe, cmd.exe, console windows, or child processes.
//! Runs exclusively in the on-demand blocking inventory lane. COM interfaces
//! stay inside the owning apartment and are never shared between threads.
#![cfg(windows)]

use crate::system_inventory::StartupEntry;
use windows::{
    Win32::{
        Foundation::VARIANT_BOOL,
        System::{
            Com::{
                CLSCTX_INPROC_SERVER, COINIT_MULTITHREADED, CoCreateInstance, CoInitializeEx,
                CoUninitialize,
            },
            TaskScheduler::{
                IActionCollection, IExecAction, IRegisteredTask, ITaskDefinition, ITaskService,
                TASK_ACTION_EXEC, TASK_ENUM_HIDDEN, TASK_TRIGGER_BOOT, TASK_TRIGGER_LOGON,
                TASK_TRIGGER_TYPE2, TaskScheduler,
            },
            Variant::{VARIANT, VT_I4},
        },
    },
    core::{BSTR, Interface},
};

const MAX_TASKS: usize = 2048;
const MAX_FOLDERS: usize = 512;
const MAX_ACTIONS: i32 = 16;
const MAX_TRIGGERS: i32 = 32;

struct Apartment;
impl Apartment {
    fn enter() -> Result<Self, String> {
        unsafe { CoInitializeEx(None, COINIT_MULTITHREADED).ok() }
            .map_err(|error| format!("Task Scheduler COM apartment unavailable: {error}"))?;
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) {
        unsafe {
            CoUninitialize();
        }
    }
}

fn service() -> Result<ITaskService, String> {
    unsafe {
        let service: ITaskService = CoCreateInstance(&TaskScheduler, None, CLSCTX_INPROC_SERVER)
            .map_err(|error| format!("Task Scheduler service unavailable: {error}"))?;
        let empty = VARIANT::default();
        service
            .Connect(&empty, &empty, &empty, &empty)
            .map_err(|error| format!("Task Scheduler connection denied: {error}"))?;
        Ok(service)
    }
}

// The collection index in Task Scheduler COM is a one-based VT_I4 VARIANT,
// not a Rust usize or BSTR. Construct it without allocating OLE resources.
fn index_variant(index: i32) -> VARIANT {
    let mut value = VARIANT::default();
    unsafe {
        let body = &mut *value.Anonymous.Anonymous;
        body.vt = VT_I4;
        body.Anonymous.lVal = index;
    }
    value
}

fn limited(value: &str, max: usize) -> String {
    value
        .chars()
        .filter(|c| *c != '\0' && (!c.is_control() || *c == '\t'))
        .take(max)
        .collect()
}

fn has_logon_or_boot(definition: &ITaskDefinition) -> bool {
    let Ok(triggers) = (unsafe { definition.Triggers() }) else {
        return false;
    };
    let mut count = 0;
    if unsafe { triggers.Count(&mut count) }.is_err() {
        return false;
    }
    for index in 1..=count.clamp(0, MAX_TRIGGERS) {
        let Ok(trigger) = (unsafe { triggers.get_Item(index) }) else {
            continue;
        };
        let mut kind = TASK_TRIGGER_TYPE2::default();
        if unsafe { trigger.Type(&mut kind) }.is_ok()
            && (kind == TASK_TRIGGER_BOOT || kind == TASK_TRIGGER_LOGON)
        {
            return true;
        }
    }
    false
}

fn action_command(actions: &IActionCollection) -> String {
    let mut count = 0;
    if unsafe { actions.Count(&mut count) }.is_err() {
        return String::new();
    }
    let mut result = Vec::new();
    for index in 1..=count.clamp(0, MAX_ACTIONS) {
        let Ok(action) = (unsafe { actions.get_Item(index) }) else {
            continue;
        };
        let mut kind = Default::default();
        if unsafe { action.Type(&mut kind) }.is_err() || kind != TASK_ACTION_EXEC {
            continue;
        }
        let Ok(exec) = action.cast::<IExecAction>() else {
            continue;
        };
        let mut executable = BSTR::new();
        let mut arguments = BSTR::new();
        let _ = unsafe { exec.Path(&mut executable) };
        let _ = unsafe { exec.Arguments(&mut arguments) };
        let executable = limited(&executable.to_string(), 2048);
        let arguments = limited(&arguments.to_string(), 2048);
        if executable.is_empty() {
            continue;
        }
        let command = if arguments.is_empty() {
            executable
        } else {
            format!("{executable} {arguments}")
        };
        result.push(command);
    }
    limited(&result.join("; "), 4096)
}

fn task_identity(full_path: &str) -> Result<(&str, &str), String> {
    if !full_path.starts_with('\\')
        || full_path.len() > 1024
        || full_path.contains('\0')
        || full_path.contains('/')
    {
        return Err("Invalid Task Scheduler registration identity".into());
    }
    if full_path
        .split('\\')
        .skip(1)
        .any(|part| part.is_empty() || part == "." || part == "..")
    {
        return Err("Invalid Task Scheduler path segment".into());
    }
    let (parent, name) = full_path
        .rsplit_once('\\')
        .ok_or("Invalid Task Scheduler task path")?;
    if name.is_empty() || name == "." || name == ".." {
        return Err("Invalid scheduled task name".into());
    }
    if parent.is_empty() {
        Ok(("\\", name))
    } else {
        Ok((parent, name))
    }
}

fn task_entry(task: &IRegisteredTask) -> Option<StartupEntry> {
    let full_path = unsafe { task.Path().ok()? }.to_string();
    let (folder, name) = task_identity(&full_path).ok()?;
    let definition = unsafe { task.Definition().ok()? };
    if !has_logon_or_boot(&definition) {
        return None;
    }
    let command = action_command(&unsafe { definition.Actions().ok()? });
    let enabled = unsafe { task.Enabled().ok()?.0 != 0 };
    let protected = full_path
        .to_ascii_lowercase()
        .starts_with("\\microsoft\\windows\\");
    Some(StartupEntry {
        id: format!("scheduled|{full_path}"),
        name: limited(name, 160),
        command,
        location: if folder == "\\" {
            "\\".into()
        } else {
            format!("{folder}\\")
        },
        user: "Task Scheduler".into(),
        source_kind: "scheduled".into(),
        enabled,
        status_known: true,
        can_edit: false,
        can_delete: false,
        can_toggle: !protected,
        detail: if protected {
            "Windows-managed task"
        } else {
            "Logon / boot task"
        }
        .into(),
    })
}

/// Owns exactly one COM apartment and one Scheduler connection per blocking
/// batch. Never move this session across threads or retain it in an async task.
pub struct SchedulerSession {
    scheduler: ITaskService,
    // Drop the COM interface before CoUninitialize.
    _apartment: Apartment,
}
impl SchedulerSession {
    pub fn new() -> Result<Self, String> {
        let apartment = Apartment::enter()?;
        let scheduler = service()?;
        Ok(Self {
            scheduler,
            _apartment: apartment,
        })
    }
    /// Enumerate the hierarchical namespace with hard folder/row budgets.
    /// Inaccessible folders fail individually, not the entire inventory.
    pub fn enumerate(&self) -> Result<Vec<StartupEntry>, String> {
        let root = unsafe { self.scheduler.GetFolder(&BSTR::from("\\")) }
            .map_err(|error| format!("Task Scheduler root unavailable: {error}"))?;
        let mut pending = vec![root];
        let mut visited = 0usize;
        let mut rows = Vec::new();
        while let Some(folder) = pending.pop() {
            if visited >= MAX_FOLDERS || rows.len() >= MAX_TASKS {
                break;
            }
            visited += 1;
            if let Ok(tasks) = unsafe { folder.GetTasks(TASK_ENUM_HIDDEN.0) }
                && let Ok(count) = unsafe { tasks.Count() }
            {
                for i in 1..=count.clamp(0, MAX_TASKS as i32) {
                    if rows.len() >= MAX_TASKS {
                        break;
                    }
                    let index = index_variant(i);
                    let Ok(task) = (unsafe { tasks.get_Item(&index) }) else {
                        continue;
                    };
                    if let Some(row) = task_entry(&task) {
                        rows.push(row);
                    }
                }
            }
            let Ok(children) = (unsafe { folder.GetFolders(0) }) else {
                continue;
            };
            let Ok(count) = (unsafe { children.Count() }) else {
                continue;
            };
            for i in 1..=count.clamp(0, MAX_FOLDERS as i32) {
                if pending.len() + visited >= MAX_FOLDERS {
                    break;
                }
                let index = index_variant(i);
                if let Ok(sub) = unsafe { children.get_Item(&index) } {
                    pending.push(sub);
                }
            }
        }
        Ok(rows)
    }

    /// Re-read the exact registered Task Scheduler definition immediately before
    /// changing it. A stale snapshot must not toggle a reused task name.
    pub fn set_enabled(
        &self,
        id: &str,
        expected_command: &str,
        expected_enabled: bool,
        desired: bool,
    ) -> Result<(), String> {
        let full_path = id
            .strip_prefix("scheduled|")
            .ok_or("Invalid Task Scheduler source identity")?;
        let (folder, name) = task_identity(full_path)?;
        if full_path
            .to_ascii_lowercase()
            .starts_with("\\microsoft\\windows\\")
        {
            return Err("Windows-managed scheduled tasks cannot be changed".into());
        }
        let folder = unsafe { self.scheduler.GetFolder(&BSTR::from(folder)) }
            .map_err(|error| format!("Task Scheduler folder unavailable: {error}"))?;
        let task = unsafe { folder.GetTask(&BSTR::from(name)) }
            .map_err(|error| format!("Scheduled task changed or was removed: {error}"))?;
        if unsafe { task.Path() }
            .ok()
            .is_none_or(|path| !path.to_string().eq_ignore_ascii_case(full_path))
        {
            return Err("Scheduled task path no longer matches; refresh".into());
        }
        let definition = unsafe { task.Definition() }
            .map_err(|error| format!("Task Scheduler definition unavailable: {error}"))?;
        if !has_logon_or_boot(&definition)
            || action_command(
                &unsafe { definition.Actions() }
                    .map_err(|error| format!("Task Scheduler actions unavailable: {error}"))?,
            ) != expected_command
        {
            return Err("Scheduled task changed externally; refresh and confirm again".into());
        }
        if (unsafe { task.Enabled() }
            .map_err(|error| format!("Task Scheduler state unavailable: {error}"))?
            .0
            != 0)
            != expected_enabled
        {
            return Err("Scheduled task state changed externally; refresh first".into());
        }
        unsafe { task.SetEnabled(VARIANT_BOOL(if desired { -1 } else { 0 })) }
            .map_err(|error| format!("Windows denied scheduled task change: {error}"))?;
        Ok(())
    }
}

pub fn enumerate() -> Result<Vec<StartupEntry>, String> {
    SchedulerSession::new()?.enumerate()
}
pub fn set_enabled(
    id: &str,
    expected_command: &str,
    expected_enabled: bool,
    desired: bool,
) -> Result<(), String> {
    SchedulerSession::new()?.set_enabled(id, expected_command, expected_enabled, desired)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn path_identity_is_exact_and_scoped() {
        assert_eq!(task_identity(r"\TaskName").unwrap(), ("\\", "TaskName"));
        assert_eq!(
            task_identity(r"\Vendor\TaskName").unwrap(),
            (r"\Vendor", "TaskName")
        );
        for invalid in [
            "",
            "TaskName",
            r"\Vendor\",
            "/",
            "/Task",
            r"\..",
            "\0",
            r"\Vendor\..\Task",
            r"\Vendor\.\Task",
            r"\Vendor\\Task",
        ] {
            assert!(task_identity(invalid).is_err(), "{invalid:?}");
        }
    }
    #[test]
    fn native_scheduler_rejects_stale_command_without_mutation() {
        let session = SchedulerSession::new().expect("native Scheduler session");
        let rows = session.enumerate().expect("read-only Scheduler scan");
        let Some(row) = rows.into_iter().find(|row| row.can_toggle) else {
            return;
        };
        let deliberately_stale = format!("{} --never-a-real-task-argument", row.command);
        assert!(
            session
                .set_enabled(&row.id, &deliberately_stale, row.enabled, !row.enabled)
                .is_err()
        );
        let current = session
            .enumerate()
            .unwrap()
            .into_iter()
            .find(|item| item.id == row.id)
            .expect("task remains registered after rejected operation");
        assert_eq!(
            current.enabled, row.enabled,
            "rejected change modified Windows state"
        );
    }
    #[test]
    fn native_scheduler_census_has_stable_ids() {
        let rows = enumerate().expect("Native Task Scheduler enumeration");
        let mut ids = std::collections::HashSet::new();
        for row in &rows {
            assert!(
                ids.insert(&row.id),
                "Duplicate native scheduled task ID: {}",
                row.id
            );
            assert!(row.id.starts_with("scheduled|\\"));
            assert_eq!(row.source_kind, "scheduled");
        }
    }
}
