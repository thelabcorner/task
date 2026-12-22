//! On-demand, user-consented Windows user-mode minidumps.
//!
//! Safety contract (OBSERVED in the Windows API contract and enforced here):
//! - `MiniDumpNormal` only. No `MiniDumpWithFullMemory`, no handle data, no
//!   kernel dump, no credentials or elevated helper process.
//! - Alternate I/O (`IoStartCallback` + `IoWriteAllCallback`) is mandatory.
//!   Every write is rejected *before* it is issued when
//!   `offset + length > max_file_bytes`, so the output cannot exceed the cap
//!   at the write layer. A successful dump that did not use those callbacks is
//!   deleted and reported as unverified, never published.
//! - One pinned `PROCESS_QUERY_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION
//!   | PROCESS_VM_READ` handle supplies the exact creation FILETIME, image
//!   name, critical/PPL classification, and the dump itself. PID reuse cannot
//!   retarget it.
//! - Fixed per-user dump folder (`%LOCALAPPDATA%\Task\ProcessDumps`), no
//!   frontend-selected path, reparse-point rejection on every component, and
//!   a final-path recheck after opening the temporary file.
//! - Unique `CREATE_NEW` temporary file, validation of the `MDMP` signature,
//!   then `MoveFileExW` without replacement. Every failure after temporary
//!   creation removes that temporary file. No partial `.dmp` is published.
//! - Explicit consent is required in the native command and again in the
//!   two-step React confirmation. Task/Taskmgr.exe are explicitly refused even
//!   though they are not Windows-critical.
//!
//! HYPOTHESIS / residual limits, reported to the integrator:
//! - DbgHelp can allocate internal metadata proportional to thread/module
//!   counts. We preflight those counts and cap both; we do not claim a complete
//!   memory cap inside DbgHelp itself.
//! - A target that becomes critical/PPL after the guard is checked is a race.
//!   We never suspend, retry-mutate, or dump a second time. The dump is
//!   best-effort point-in-time user-mode data.
//! - The temporary file lives inside the same validated folder and is removed
//!   on every post-create failure. A hard process kill can leave an owned
//!   `task-dump-*.partial`; a bounded, prefix-scoped stale cleanup removes only
//!   our own partials older than one hour.
use serde::Serialize;

pub const MAX_DUMP_FILE_BYTES: u64 = 256 * 1024 * 1024;
pub const MAX_DUMP_DIR_BYTES: u64 = 1024 * 1024 * 1024;
pub const MIN_FREE_BYTES: u64 = 512 * 1024 * 1024;
pub const MAX_TARGET_THREADS: usize = 4096;
pub const MAX_TARGET_MODULES: usize = 8192;
/// `MiniDumpNormal`: thread stacks and module list, but not full process memory.
pub const DUMP_TYPE_NORMAL: u32 = 0x0000_0000;
pub const DUMP_TYPE_LABEL: &str = "MiniDumpNormal";
const PARTIAL_PREFIX: &str = "task-dump-";
const PARTIAL_SUFFIX: &str = ".partial";
const STALE_PARTIAL_AGE_SECONDS: u64 = 3600;

#[derive(Debug, Clone, Copy)]
pub struct DumpLimits {
    pub max_file_bytes: u64,
    pub max_dir_bytes: u64,
    pub min_free_bytes: u64,
    pub max_target_threads: usize,
    pub max_target_modules: usize,
}

impl Default for DumpLimits {
    fn default() -> Self {
        Self {
            max_file_bytes: MAX_DUMP_FILE_BYTES,
            max_dir_bytes: MAX_DUMP_DIR_BYTES,
            min_free_bytes: MIN_FREE_BYTES,
            max_target_threads: MAX_TARGET_THREADS,
            max_target_modules: MAX_TARGET_MODULES,
        }
    }
}

impl DumpLimits {
    /// Free space required before writing: two output caps plus a reserve.
    /// The second cap covers DbgHelp writing through a path that does not honor
    /// alternate I/O before we detect and delete it; normal bounded writes use
    /// at most one cap.
    pub fn required_free_bytes(self) -> u64 {
        self.max_file_bytes
            .saturating_mul(2)
            .saturating_add(self.min_free_bytes)
    }
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DumpOutcome {
    pub pid: u32,
    pub creation_ticks: String,
    pub image_name: String,
    pub path: String,
    pub bytes: u64,
    pub dump_type: String,
    pub created_at_unix_ms: u64,
    pub cleanup: String,
    pub target_exited_during_dump: bool,
    pub write_chunks: u64,
    pub largest_write_bytes: u64,
    pub hard_cap_enforced: bool,
    pub limit_bytes: u64,
    pub directory_quota_bytes: u64,
    pub target_threads: usize,
    pub target_modules: usize,
}

pub fn default_output_dir() -> Result<std::path::PathBuf, String> {
    let local = std::env::var_os("LOCALAPPDATA")
        .ok_or_else(|| "LOCALAPPDATA is unavailable; cannot resolve the fixed dump folder".to_string())?;
    Ok(std::path::PathBuf::from(local).join("Task").join("ProcessDumps"))
}

/// Production entry point. The frontend never supplies a destination.
pub fn create_default(pid: u32, creation_ticks: &str, consent: bool) -> Result<DumpOutcome, String> {
    let directory = default_output_dir()?;
    create_with_limits(pid, creation_ticks, consent, &directory, &DumpLimits::default())
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::ffi::c_void;
    use std::fs::{File, OpenOptions};
    use std::io::Read;
    use std::mem::{offset_of, size_of, zeroed};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::FileExt;
    use std::os::windows::io::AsRawHandle;
    use std::path::{Component, Path, PathBuf};
    use std::ptr;
    use std::sync::atomic::{AtomicU64, Ordering};
    use std::sync::{Mutex, TryLockError};
    use std::time::{Duration, SystemTime, UNIX_EPOCH};
    use windows_sys::Win32::{
        Foundation::{
            CloseHandle, FILETIME, GetLastError, HANDLE, INVALID_HANDLE_VALUE, SetLastError,
        },
        Security::{
            ACL, ACL_REVISION, AddAccessAllowedAce, AddAccessAllowedAceEx,
            CONTAINER_INHERIT_ACE, DACL_SECURITY_INFORMATION, GetLengthSid, GetTokenInformation,
            InitializeAcl, InitializeSecurityDescriptor, OBJECT_INHERIT_ACE,
            PROTECTED_DACL_SECURITY_INFORMATION, SECURITY_DESCRIPTOR, SetSecurityDescriptorDacl,
            TOKEN_QUERY, TOKEN_USER, TokenUser,
        },
        Security::Authorization::{SE_FILE_OBJECT, SetNamedSecurityInfoW},
        Storage::FileSystem::{
            GetDiskFreeSpaceExW, GetFileAttributesW, GetFinalPathNameByHandleW, MoveFileExW,
            FILE_ALL_ACCESS, FILE_ATTRIBUTE_REPARSE_POINT, INVALID_FILE_ATTRIBUTES,
            MOVEFILE_WRITE_THROUGH,
        },
        System::{
            Diagnostics::ToolHelp::{
                CreateToolhelp32Snapshot, Module32FirstW, Module32NextW, Thread32First,
                Thread32Next, MODULEENTRY32W, TH32CS_SNAPMODULE, TH32CS_SNAPMODULE32,
                TH32CS_SNAPTHREAD, THREADENTRY32,
            },
            SystemInformation::GetSystemDirectoryW,
            Threading::{
                GetCurrentProcess, GetExitCodeProcess, GetProcessTimes, OpenProcess,
                OpenProcessToken, QueryFullProcessImageNameW, PROCESS_QUERY_INFORMATION,
                PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_VM_READ,
            },
        },
    };

    const STILL_ACTIVE: u32 = 259;
    const S_OK: i32 = 0;
    const S_FALSE: i32 = 1;
    const IO_START_CALLBACK: u32 = 11;
    const IO_WRITE_ALL_CALLBACK: u32 = 12;
    const IO_FINISH_CALLBACK: u32 = 13;

    static DUMP_LOCK: Mutex<()> = Mutex::new(());
    static DUMP_SEQUENCE: AtomicU64 = AtomicU64::new(0);

    // ABI matches the actual minidumpapiset.h contract: the whole header is
    // wrapped in pshpack4.h/poppack.h, so these structures use 4-byte packing.
    // A natural-alignment guess puts CallbackType at offset 16 and Io at 24,
    // which silently misreads every callback type. The const assertions below
    // make that mistake a compile error instead of a runtime no-op.
    #[repr(C, packed(4))]
    struct MinidumpIoCallback {
        handle: HANDLE,
        offset: u64,
        buffer: *const c_void,
        buffer_bytes: u32,
    }
    #[repr(C, packed(4))]
    struct MinidumpCallbackInput {
        process_id: u32,
        process_handle: HANDLE,
        callback_type: u32,
        io: MinidumpIoCallback,
    }
    #[repr(C, packed(4))]
    struct MinidumpCallbackOutput {
        status: i32,
        _reserved: [u8; 48],
    }
    const _: () = assert!(size_of::<MinidumpIoCallback>() == 28);
    const _: () = assert!(offset_of!(MinidumpIoCallback, offset) == 8);
    const _: () = assert!(offset_of!(MinidumpIoCallback, buffer) == 16);
    const _: () = assert!(offset_of!(MinidumpIoCallback, buffer_bytes) == 24);
    const _: () = assert!(size_of::<MinidumpCallbackInput>() == 44);
    const _: () = assert!(offset_of!(MinidumpCallbackInput, process_handle) == 4);
    const _: () = assert!(offset_of!(MinidumpCallbackInput, callback_type) == 12);
    const _: () = assert!(offset_of!(MinidumpCallbackInput, io) == 16);
    const _: () = assert!(size_of::<MinidumpCallbackOutput>() == 52);
    const _: () = assert!(offset_of!(MinidumpCallbackOutput, status) == 0);

    type MiniDumpWriteDumpFn = unsafe extern "system" fn(
        hprocess: HANDLE,
        process_id: u32,
        hfile: HANDLE,
        dump_type: u32,
        exception_param: *const c_void,
        user_stream_param: *const c_void,
        callback_param: *const MinidumpCallbackInformation,
    ) -> i32;
    type MinidumpCallbackRoutine = unsafe extern "system" fn(
        callback_param: *mut c_void,
        callback_input: *const MinidumpCallbackInput,
        callback_output: *mut MinidumpCallbackOutput,
    ) -> i32;
    #[repr(C)]
    struct MinidumpCallbackInformation {
        callback_routine: MinidumpCallbackRoutine,
        callback_parameter: *mut c_void,
    }

    #[derive(Clone, Copy)]
    enum CallbackFailure {
        SizeCap { offset: u64, bytes: u64 },
        NullBuffer,
        Write,
    }

    struct CallbackContext {
        file: File,
        limit: u64,
        max_end: u64,
        chunks: u64,
        largest_write: u64,
        callbacks: u64,
        last_callback_type: u32,
        io_started: bool,
        failure: Option<CallbackFailure>,
    }

    struct ProcessHandle(HANDLE);
    impl ProcessHandle {
        fn open(pid: u32, rights: u32) -> Result<Self, String> {
            let handle = unsafe { OpenProcess(rights, 0, pid) };
            if handle.is_null() {
                return Err(format!(
                    "Cannot open process {pid} for a bounded dump: {}",
                    std::io::Error::last_os_error()
                ));
            }
            Ok(Self(handle))
        }
    }
    impl Drop for ProcessHandle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }

    fn wide(path: &Path) -> Vec<u16> {
        path.as_os_str().encode_wide().chain(Some(0)).collect()
    }

    fn security_wide(path: &Path) -> Vec<u16> {
        let text = path.to_string_lossy();
        let cleaned = text.strip_prefix(r"\\?\").unwrap_or(&text);
        std::ffi::OsStr::new(cleaned)
            .encode_wide()
            .chain(Some(0))
            .collect()
    }

    /// Replace the ambient inherited ACL with a protected, current-user-only
    /// DACL. Directory DACLs are inheritable; file DACLs are not. A failure is
    /// fatal: sensitive stack memory is never written into a broadly readable
    /// folder or file.
    fn restrict_dump_acl(path: &Path, inheritable: bool) -> Result<(), String> {
        let process = unsafe { GetCurrentProcess() };
        let mut token: HANDLE = ptr::null_mut();
        if unsafe { OpenProcessToken(process, TOKEN_QUERY, &mut token) } == 0 {
            return Err(format!(
                "Cannot open Task's process token to restrict dump ACL: {}",
                std::io::Error::last_os_error()
            ));
        }
        let result = (|| {
            let mut length = 0u32;
            unsafe {
                GetTokenInformation(token, TokenUser, ptr::null_mut(), 0, &mut length);
            }
            if length == 0 {
                return Err(format!(
                    "Cannot size Task's user SID for the dump ACL: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let mut token_buffer = vec![0u64; (length as usize).div_ceil(8)];
            if unsafe {
                GetTokenInformation(
                    token,
                    TokenUser,
                    token_buffer.as_mut_ptr().cast(),
                    length,
                    &mut length,
                )
            } == 0
            {
                return Err(format!(
                    "Cannot read Task's user SID for the dump ACL: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let user = unsafe { &*(token_buffer.as_ptr() as *const TOKEN_USER) };
            let sid = user.User.Sid;
            if sid.is_null() || unsafe { GetLengthSid(sid) } == 0 {
                return Err("Task's process token has no usable user SID for the dump ACL".into());
            }
            let mut acl_buffer = vec![0u32; 1024];
            let acl = acl_buffer.as_mut_ptr() as *mut ACL;
            if unsafe {
                InitializeAcl(acl, (acl_buffer.len() * 4) as u32, ACL_REVISION)
            } == 0
            {
                return Err(format!(
                    "Cannot initialize the dump ACL: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let ace_added = if inheritable {
                unsafe {
                    AddAccessAllowedAceEx(
                        acl,
                        ACL_REVISION,
                        CONTAINER_INHERIT_ACE | OBJECT_INHERIT_ACE,
                        FILE_ALL_ACCESS,
                        sid,
                    )
                }
            } else {
                unsafe { AddAccessAllowedAce(acl, ACL_REVISION, FILE_ALL_ACCESS, sid) }
            };
            if ace_added == 0 {
                return Err(format!(
                    "Cannot add the current-user dump ACL entry: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let mut descriptor: SECURITY_DESCRIPTOR = unsafe { zeroed() };
            if unsafe {
                InitializeSecurityDescriptor(
                    (&mut descriptor as *mut SECURITY_DESCRIPTOR).cast::<c_void>(),
                    1,
                )
            } == 0
            {
                return Err(format!(
                    "Cannot initialize the dump security descriptor: {}",
                    std::io::Error::last_os_error()
                ));
            }
            if unsafe {
                SetSecurityDescriptorDacl(
                    (&mut descriptor as *mut SECURITY_DESCRIPTOR).cast::<c_void>(),
                    1,
                    acl,
                    0,
                )
            } == 0
            {
                return Err(format!(
                    "Cannot attach the dump security descriptor ACL: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let mut wide_path = security_wide(path);
            let status = unsafe {
                SetNamedSecurityInfoW(
                    wide_path.as_mut_ptr(),
                    SE_FILE_OBJECT,
                    DACL_SECURITY_INFORMATION | PROTECTED_DACL_SECURITY_INFORMATION,
                    ptr::null_mut(),
                    ptr::null_mut(),
                    acl,
                    ptr::null_mut(),
                )
            };
            if status != 0 {
                return Err(format!(
                    "Cannot restrict the dump ACL on {}: Windows error {status}",
                    path.display()
                ));
            }
            Ok(())
        })();
        unsafe {
            CloseHandle(token);
        }
        result
    }

    fn unix_ms() -> u64 {
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_millis() as u64
    }

    fn display_path(path: &Path) -> String {
        let text = path.to_string_lossy();
        text.strip_prefix(r"\\?\").unwrap_or(&text).to_string()
    }

    fn image_stem(image_path: &str) -> String {
        let stem = Path::new(image_path)
            .file_stem()
            .and_then(|value| value.to_str())
            .unwrap_or("process");
        let mut sanitized = String::new();
        for character in stem.chars() {
            if sanitized.len() == 32 {
                break;
            }
            if character.is_ascii_alphanumeric() {
                sanitized.push(character.to_ascii_lowercase());
            } else {
                sanitized.push('_');
            }
        }
        let trimmed = sanitized.trim_matches('_');
        if trimmed.is_empty() {
            "process".to_string()
        } else {
            trimmed.to_string()
        }
    }

    fn is_reserved_image(image_path: &str) -> bool {
        Path::new(image_path)
            .file_name()
            .and_then(|name| name.to_str())
            .is_some_and(|name| {
                name.eq_ignore_ascii_case("Task.exe") || name.eq_ignore_ascii_case("Taskmgr.exe")
            })
    }

    fn is_reparse_point(path: &Path) -> Result<bool, String> {
        let wide_path = wide(path);
        let attributes = unsafe { GetFileAttributesW(wide_path.as_ptr()) };
        if attributes == INVALID_FILE_ATTRIBUTES {
            let error = std::io::Error::last_os_error();
            if error.kind() == std::io::ErrorKind::NotFound {
                return Ok(false);
            }
            return Err(format!(
                "Cannot inspect dump path component {}: {error}",
                path.display()
            ));
        }
        Ok(attributes & FILE_ATTRIBUTE_REPARSE_POINT != 0)
    }

    fn validate_directory(dir: &Path) -> Result<PathBuf, String> {
        if dir.as_os_str().is_empty() {
            return Err("Dump folder is empty".into());
        }
        if !dir.is_absolute() {
            return Err("Dump folder must be an absolute path".into());
        }
        let text = dir.to_string_lossy();
        if text.starts_with("\\\\") || text.starts_with("//") {
            return Err("Network/UNC dump folders are not allowed".into());
        }
        for component in dir.components() {
            if matches!(component, Component::ParentDir | Component::CurDir) {
                return Err("Dump folder must not contain . or .. components".into());
            }
        }
        let mut current = PathBuf::new();
        for component in dir.components() {
            current.push(component.as_os_str());
            if matches!(component, Component::Prefix(_)) {
                continue;
            }
            if is_reparse_point(&current)? {
                return Err(format!(
                    "Dump folder component is a reparse point; refusing redirected writes: {}",
                    current.display()
                ));
            }
        }
        std::fs::create_dir_all(dir)
            .map_err(|error| format!("Cannot create dump folder {}: {error}", dir.display()))?;
        let canonical = std::fs::canonicalize(dir)
            .map_err(|error| format!("Cannot resolve dump folder {}: {error}", dir.display()))?;
        if is_reparse_point(&canonical)? {
            return Err("Dump folder is a reparse point; refusing redirected writes".into());
        }
        let metadata = std::fs::metadata(&canonical)
            .map_err(|error| format!("Cannot inspect dump folder {}: {error}", canonical.display()))?;
        if !metadata.is_dir() {
            return Err("Dump destination is not a directory".into());
        }
        restrict_dump_acl(&canonical, true)?;
        Ok(canonical)
    }

    fn directory_dump_bytes(dir: &Path) -> Result<u64, String> {
        let mut total = 0u64;
        let entries = std::fs::read_dir(dir)
            .map_err(|error| format!("Cannot enumerate dump folder {}: {error}", dir.display()))?;
        for entry in entries {
            let entry = entry
                .map_err(|error| format!("Cannot enumerate dump folder {}: {error}", dir.display()))?;
            let path = entry.path();
            let is_dump = path
                .extension()
                .and_then(|extension| extension.to_str())
                .is_some_and(|extension| extension.eq_ignore_ascii_case("dmp"));
            if !is_dump {
                continue;
            }
            let metadata = entry
                .metadata()
                .map_err(|error| format!("Cannot inspect {}: {error}", path.display()))?;
            if metadata.is_file() {
                total = total.saturating_add(metadata.len());
            }
        }
        Ok(total)
    }

    /// Best-effort removal of only our own interrupted temporary files. The
    /// age gate avoids racing another Task instance that is writing now.
    fn cleanup_stale_partials(dir: &Path, min_age: Duration) -> usize {
        let Ok(entries) = std::fs::read_dir(dir) else {
            return 0;
        };
        let now = SystemTime::now();
        let mut removed = 0usize;
        for entry in entries.flatten() {
            let name = entry.file_name();
            let name = name.to_string_lossy();
            if !name.starts_with(PARTIAL_PREFIX) || !name.ends_with(PARTIAL_SUFFIX) {
                continue;
            }
            let Ok(metadata) = entry.metadata() else {
                continue;
            };
            let Ok(modified) = metadata.modified() else {
                continue;
            };
            let age = now.duration_since(modified).unwrap_or_default();
            if age >= min_age && std::fs::remove_file(entry.path()).is_ok() {
                removed += 1;
            }
        }
        removed
    }

    fn free_bytes(dir: &Path) -> Result<u64, String> {
        let wide_dir = wide(dir);
        let mut free = 0u64;
        if unsafe {
            GetDiskFreeSpaceExW(
                wide_dir.as_ptr(),
                &mut free,
                ptr::null_mut(),
                ptr::null_mut(),
            )
        } == 0
        {
            return Err(format!(
                "Cannot read free disk space for {}: {}",
                dir.display(),
                std::io::Error::last_os_error()
            ));
        }
        Ok(free)
    }

    fn process_ticks(handle: HANDLE) -> Result<u64, String> {
        let mut created: FILETIME = unsafe { zeroed() };
        let mut exited: FILETIME = unsafe { zeroed() };
        let mut kernel: FILETIME = unsafe { zeroed() };
        let mut user: FILETIME = unsafe { zeroed() };
        if unsafe { GetProcessTimes(handle, &mut created, &mut exited, &mut kernel, &mut user) } == 0
        {
            return Err(format!(
                "Cannot read process creation identity: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok((u64::from(created.dwHighDateTime) << 32) | u64::from(created.dwLowDateTime))
    }

    fn verify_exact(handle: HANDLE, expected: u64) -> Result<(), String> {
        if process_ticks(handle)? != expected {
            return Err(
                "Process identity changed since selection; refresh the process list and retry."
                    .into(),
            );
        }
        Ok(())
    }

    fn exit_code(handle: HANDLE) -> Result<u32, String> {
        let mut code = 0u32;
        if unsafe { GetExitCodeProcess(handle, &mut code) } == 0 {
            return Err(format!(
                "Cannot read process exit state: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(code)
    }

    fn image_path(handle: HANDLE) -> Result<String, String> {
        let mut size = 32768u32;
        let mut buffer = vec![0u16; size as usize];
        if unsafe { QueryFullProcessImageNameW(handle, 0, buffer.as_mut_ptr(), &mut size) } == 0 {
            return Err(format!(
                "Cannot read the process image path: {}",
                std::io::Error::last_os_error()
            ));
        }
        String::from_utf16(&buffer[..size as usize])
            .map_err(|_| "Windows returned an invalid process image path".into())
    }

    fn target_complexity(pid: u32) -> Result<(usize, usize), String> {
        let thread_snapshot = unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPTHREAD, 0) };
        if thread_snapshot == INVALID_HANDLE_VALUE {
            return Err(format!(
                "Cannot bound the target thread count: {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut threads = 0usize;
        let mut thread_entry: THREADENTRY32 = unsafe { zeroed() };
        thread_entry.dwSize = size_of::<THREADENTRY32>() as u32;
        if unsafe { Thread32First(thread_snapshot, &mut thread_entry) } == 0 {
            unsafe {
                CloseHandle(thread_snapshot);
            }
            return Err(format!(
                "Cannot enumerate target threads: {}",
                std::io::Error::last_os_error()
            ));
        }
        loop {
            if thread_entry.th32OwnerProcessID == pid {
                threads = threads.saturating_add(1);
            }
            thread_entry.dwSize = size_of::<THREADENTRY32>() as u32;
            if unsafe { Thread32Next(thread_snapshot, &mut thread_entry) } == 0 {
                break;
            }
        }
        unsafe {
            CloseHandle(thread_snapshot);
        }

        let module_snapshot =
            unsafe { CreateToolhelp32Snapshot(TH32CS_SNAPMODULE | TH32CS_SNAPMODULE32, pid) };
        if module_snapshot == INVALID_HANDLE_VALUE {
            return Err(format!(
                "Cannot bound the target module count: {}",
                std::io::Error::last_os_error()
            ));
        }
        let mut modules = 0usize;
        let mut module_entry: MODULEENTRY32W = unsafe { zeroed() };
        module_entry.dwSize = size_of::<MODULEENTRY32W>() as u32;
        if unsafe { Module32FirstW(module_snapshot, &mut module_entry) } == 0 {
            unsafe {
                CloseHandle(module_snapshot);
            }
            return Err(format!(
                "Cannot enumerate target modules: {}",
                std::io::Error::last_os_error()
            ));
        }
        loop {
            modules = modules.saturating_add(1);
            module_entry.dwSize = size_of::<MODULEENTRY32W>() as u32;
            if unsafe { Module32NextW(module_snapshot, &mut module_entry) } == 0 {
                break;
            }
        }
        unsafe {
            CloseHandle(module_snapshot);
        }
        Ok((threads, modules))
    }

    fn dbghelp_path() -> Result<PathBuf, String> {
        let mut buffer = vec![0u16; 32768];
        let length = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) };
        if length == 0 || length as usize >= buffer.len() {
            return Err(format!(
                "Cannot resolve the system directory for dbghelp.dll: {}",
                std::io::Error::last_os_error()
            ));
        }
        let system = String::from_utf16_lossy(&buffer[..length as usize]);
        Ok(Path::new(&system).join("dbghelp.dll"))
    }

    fn load_dbghelp() -> Result<libloading::Library, String> {
        let path = dbghelp_path()?;
        unsafe { libloading::Library::new(&path) }.map_err(|error| {
            format!(
                "Cannot load the system dbghelp.dll at {}: {error}",
                path.display()
            )
        })
    }

    fn final_file_path(file: &File) -> Result<PathBuf, String> {
        let handle = file.as_raw_handle() as HANDLE;
        let mut size = 32768u32;
        loop {
            let mut buffer = vec![0u16; size as usize];
            let length =
                unsafe { GetFinalPathNameByHandleW(handle, buffer.as_mut_ptr(), size, 0) };
            if length == 0 {
                return Err(format!(
                    "Cannot verify the temporary dump path: {}",
                    std::io::Error::last_os_error()
                ));
            }
            if length < size {
                return Ok(PathBuf::from(String::from_utf16_lossy(
                    &buffer[..length as usize],
                )));
            }
            size = length.saturating_add(1);
            if size > 131_072 {
                return Err("Temporary dump path is unexpectedly long".into());
            }
        }
    }

    fn same_path(left: &Path, right: &Path) -> bool {
        left.to_string_lossy()
            .eq_ignore_ascii_case(&right.to_string_lossy())
    }

    fn write_all_at(file: &File, mut buffer: &[u8], mut offset: u64) -> std::io::Result<()> {
        while !buffer.is_empty() {
            match file.seek_write(buffer, offset) {
                Ok(0) => {
                    return Err(std::io::Error::new(
                        std::io::ErrorKind::WriteZero,
                        "zero-byte minidump write",
                    ));
                }
                Ok(written) => {
                    buffer = &buffer[written..];
                    offset += written as u64;
                }
                Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(error) => return Err(error),
            }
        }
        Ok(())
    }

    unsafe extern "system" fn minidump_callback(
        parameter: *mut c_void,
        input: *const MinidumpCallbackInput,
        output: *mut MinidumpCallbackOutput,
    ) -> i32 {
        if parameter.is_null() || input.is_null() || output.is_null() {
            return 0;
        }
        let context = unsafe { &mut *parameter.cast::<CallbackContext>() };
        let callback_type = unsafe {
            std::ptr::read_unaligned(std::ptr::addr_of!((*input).callback_type))
        };
        context.callbacks = context.callbacks.saturating_add(1);
        context.last_callback_type = callback_type;
        match callback_type {
            IO_START_CALLBACK => {
                // Request alternate I/O; this is what makes the byte cap
                // enforceable before each write instead of after the fact.
                unsafe {
                    (*output).status = S_FALSE;
                }
                context.io_started = true;
                1
            }
            IO_WRITE_ALL_CALLBACK => {
                let io = unsafe {
                    std::ptr::read_unaligned(std::ptr::addr_of!((*input).io))
                };
                let bytes = u64::from(io.buffer_bytes);
                let end = io.offset.saturating_add(bytes);
                if bytes > 0 && io.buffer.is_null() {
                    context.failure = Some(CallbackFailure::NullBuffer);
                    return 0;
                }
                if end > context.limit {
                    context.failure = Some(CallbackFailure::SizeCap {
                        offset: io.offset,
                        bytes,
                    });
                    return 0;
                }
                if bytes > 0 {
                    let buffer = unsafe {
                        std::slice::from_raw_parts(io.buffer.cast::<u8>(), io.buffer_bytes as usize)
                    };
                    if write_all_at(&context.file, buffer, io.offset).is_err() {
                        context.failure = Some(CallbackFailure::Write);
                        return 0;
                    }
                    context.max_end = context.max_end.max(end);
                    context.chunks = context.chunks.saturating_add(1);
                    context.largest_write = context.largest_write.max(bytes);
                }
                unsafe {
                    (*output).status = S_OK;
                }
                1
            }
            IO_FINISH_CALLBACK => {
                unsafe {
                    (*output).status = S_OK;
                }
                1
            }
            // Include/Memory/Cancel callbacks: keep DbgHelp's proposed values.
            _ => 1,
        }
    }

    fn publish_no_replace(temp: &Path, final_path: &Path) -> Result<(), String> {
        let source = wide(temp);
        let destination = wide(final_path);
        // No MOVEFILE_REPLACE_EXISTING: a name collision is an error, never a
        // silent overwrite. WRITE_THROUGH makes the publish as durable as the
        // filesystem supports.
        if unsafe {
            MoveFileExW(
                source.as_ptr(),
                destination.as_ptr(),
                MOVEFILE_WRITE_THROUGH,
            )
        } == 0
        {
            return Err(format!(
                "Cannot publish the completed minidump atomically: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(())
    }

    fn validate_minidump_file(path: &Path) -> Result<u64, String> {
        let mut file = File::open(path)
            .map_err(|error| format!("Cannot reopen the temporary minidump: {error}"))?;
        let length = file
            .metadata()
            .map_err(|error| format!("Cannot inspect the temporary minidump: {error}"))?
            .len();
        if length < 32 {
            return Err("Minidump is empty or truncated; refusing to publish it.".into());
        }
        let mut magic = [0u8; 4];
        file.read_exact(&mut magic)
            .map_err(|error| format!("Cannot read the minidump header: {error}"))?;
        if &magic != b"MDMP" {
            return Err("Minidump is missing the MDMP signature; refusing to publish it.".into());
        }
        Ok(length)
    }

    fn cleanup_temp(temp: &Path) -> Option<String> {
        match std::fs::remove_file(temp) {
            Ok(()) => None,
            Err(error) if error.kind() == std::io::ErrorKind::NotFound => None,
            Err(error) => Some(format!(
                "could not remove temporary file {}: {error}",
                temp.display()
            )),
        }
    }

    fn fail_after_temp(temp: &Path, message: String) -> String {
        match cleanup_temp(temp) {
            None => format!("{message} Temporary dump file removed; no dump was published."),
            Some(warning) => format!("{message} WARNING: {warning}"),
        }
    }

    /// Test/acceptance hook: the production entry point is `create_default`,
    /// which always uses the fixed per-user folder. This function still applies
    /// all path, identity, consent, quota, and size checks to a supplied test
    /// folder.
    #[doc(hidden)]
    pub fn create_with_limits(
        pid: u32,
        creation_ticks: &str,
        consent: bool,
        output_dir: &Path,
        limits: &DumpLimits,
    ) -> Result<DumpOutcome, String> {
        if !consent {
            return Err("Explicit user consent is required before creating a process minidump.".into());
        }
        if pid <= 4 {
            return Err("System and critical process IDs cannot be dumped.".into());
        }
        if pid == std::process::id() {
            return Err("Task's own process is deliberately excluded from dump capture.".into());
        }
        let expected_ticks: u64 = creation_ticks
            .parse()
            .map_err(|_| "Invalid full-resolution process identity".to_string())?;
        if expected_ticks == 0 {
            return Err("Missing process creation identity; refresh the process list.".into());
        }
        let _permit = DUMP_LOCK.try_lock().map_err(|error| match error {
            TryLockError::WouldBlock => {
                "Another minidump is already in progress; wait for it to finish.".to_string()
            }
            TryLockError::Poisoned(_) => {
                "A previous minidump attempt ended unexpectedly; restart Task before retrying."
                    .to_string()
            }
        })?;

        let directory = validate_directory(output_dir)?;
        cleanup_stale_partials(&directory, Duration::from_secs(STALE_PARTIAL_AGE_SECONDS));
        let existing = directory_dump_bytes(&directory)?;
        if existing.saturating_add(limits.max_file_bytes) > limits.max_dir_bytes {
            return Err(format!(
                "Dump folder quota would be exceeded: {} of {} bytes already used; a new dump could add up to {} bytes. Delete old dumps first.",
                existing, limits.max_dir_bytes, limits.max_file_bytes
            ));
        }
        let free = free_bytes(&directory)?;
        let required = limits.required_free_bytes();
        if free < required {
            return Err(format!(
                "Not enough free disk space for a bounded minidump: {free} bytes free, {required} bytes required (two {} byte output caps plus a {} byte reserve).",
                limits.max_file_bytes, limits.min_free_bytes
            ));
        }

        let process = ProcessHandle::open(
            pid,
            PROCESS_QUERY_INFORMATION | PROCESS_QUERY_LIMITED_INFORMATION | PROCESS_VM_READ,
        )?;
        verify_exact(process.0, expected_ticks)?;
        let initial_exit = exit_code(process.0)?;
        if initial_exit != STILL_ACTIVE {
            return Err(format!(
                "Process {pid} is no longer running (exit code {initial_exit}); refresh the process list."
            ));
        }
        // Same pinned handle as the dump. Critical/PPL denial happens before any
        // temporary file is created.
        crate::process_mutation_safety::require_unprotected_process(process.0)?;
        let image = image_path(process.0)?;
        if is_reserved_image(&image) {
            return Err(
                "Task and Windows Task Manager processes are deliberately excluded from dump capture."
                    .into(),
            );
        }
        let (threads, modules) = target_complexity(pid)?;
        if threads > limits.max_target_threads || modules > limits.max_target_modules {
            return Err(format!(
                "Target exceeds the bounded dump complexity limit ({} threads / {} modules; max {} / {}).",
                threads, modules, limits.max_target_threads, limits.max_target_modules
            ));
        }

        let library = load_dbghelp()?;
        let dump_fn = match unsafe { library.get::<MiniDumpWriteDumpFn>(b"MiniDumpWriteDump\0") } {
            Ok(function) => function,
            Err(error) => {
                return Err(format!(
                    "Cannot resolve MiniDumpWriteDump in the system dbghelp.dll: {error}"
                ));
            }
        };

        let created_at = unix_ms();
        let base = format!(
            "{}{}-{}-{}-{}-{}",
            PARTIAL_PREFIX,
            image_stem(&image),
            pid,
            expected_ticks,
            created_at,
            DUMP_SEQUENCE.fetch_add(1, Ordering::Relaxed)
        );
        let temp_path = directory.join(format!("{base}{PARTIAL_SUFFIX}"));
        let final_path = directory.join(format!("{base}.dmp"));
        let file = match OpenOptions::new()
            .read(true)
            .write(true)
            .create_new(true)
            .open(&temp_path)
        {
            Ok(file) => file,
            Err(error) => {
                return Err(format!(
                    "Cannot create the temporary minidump file {}: {error}",
                    temp_path.display()
                ));
            }
        };
        let actual_path = match final_file_path(&file) {
            Ok(path) => path,
            Err(error) => {
                drop(file);
                return Err(fail_after_temp(&temp_path, error));
            }
        };
        if !same_path(&actual_path, &temp_path)
            || !same_path(
                actual_path.parent().unwrap_or_else(|| Path::new("")),
                &directory,
            )
        {
            drop(file);
            return Err(fail_after_temp(
                &temp_path,
                "Temporary dump file resolved outside the validated dump folder; refusing redirected writes."
                    .into(),
            ));
        }

        let mut context = CallbackContext {
            file,
            limit: limits.max_file_bytes,
            max_end: 0,
            chunks: 0,
            largest_write: 0,
            callbacks: 0,
            last_callback_type: u32::MAX,
            io_started: false,
            failure: None,
        };
        let callback = MinidumpCallbackInformation {
            callback_routine: minidump_callback,
            callback_parameter: (&mut context as *mut CallbackContext).cast::<c_void>(),
        };
        unsafe {
            SetLastError(0);
        }
        let written = unsafe {
            dump_fn(
                process.0,
                pid,
                // Alternate I/O owns the bytes. A NULL hFile is required for
                // DbgHelp to route every write through IoWriteAllCallback on
                // this Windows build; our callback writes to the validated
                // temporary file instead.
                ptr::null_mut(),
                DUMP_TYPE_NORMAL,
                ptr::null(),
                ptr::null(),
                &callback,
            )
        };
        let last_error = unsafe { GetLastError() };
        let failure = context.failure;
        let io_started = context.io_started;
        let chunks = context.chunks;
        let largest_write = context.largest_write;
        let max_end = context.max_end;
        let callbacks = context.callbacks;
        let last_callback_type = context.last_callback_type;

        if written == 0 || failure.is_some() {
            let detail = match failure {
                Some(CallbackFailure::SizeCap { offset, bytes }) => format!(
                    "Minidump output would exceed the {} byte hard cap at offset {} ({} byte write); the write was aborted before writing the excess.",
                    limits.max_file_bytes, offset, bytes
                ),
                Some(CallbackFailure::NullBuffer) => {
                    "dbghelp supplied a null minidump buffer.".to_string()
                }
                Some(CallbackFailure::Write) => {
                    "Writing the minidump to the temporary file failed.".to_string()
                }
                None => format!("MiniDumpWriteDump failed (HRESULT 0x{last_error:08X})."),
            };
            drop(context);
            return Err(fail_after_temp(&temp_path, detail));
        }
        if !io_started || chunks == 0 || max_end == 0 {
            let direct_length = context.file.metadata().map(|metadata| metadata.len()).unwrap_or(u64::MAX);
            drop(context);
            return Err(fail_after_temp(
                &temp_path,
                format!(
                    "dbghelp did not use the bounded alternate-I/O callback (ioStarted={io_started}, writes={chunks}, maxEnd={max_end}, callbacks={callbacks}, lastCallbackType={last_callback_type}, directBytes={direct_length}); refusing output whose size cap cannot be proven."
                ),
            ));
        }
        let direct_length = match context.file.metadata() {
            Ok(metadata) => metadata.len(),
            Err(error) => {
                drop(context);
                return Err(fail_after_temp(
                    &temp_path,
                    format!("Cannot inspect the temporary minidump size: {error}"),
                ));
            }
        };
        if direct_length > max_end {
            drop(context);
            return Err(fail_after_temp(
                &temp_path,
                "dbghelp wrote outside the bounded callback stream; refusing unverified output.".into(),
            ));
        }
        if let Err(error) = context.file.set_len(max_end).and_then(|_| context.file.sync_all()) {
            drop(context);
            return Err(fail_after_temp(
                &temp_path,
                format!("Cannot finalize the temporary minidump: {error}"),
            ));
        }
        drop(context);
        if let Err(error) = restrict_dump_acl(&temp_path, false) {
            return Err(fail_after_temp(&temp_path, error));
        }

        let bytes = match validate_minidump_file(&temp_path) {
            Ok(bytes) => bytes,
            Err(error) => return Err(fail_after_temp(&temp_path, error)),
        };
        if bytes > limits.max_file_bytes {
            return Err(fail_after_temp(
                &temp_path,
                format!(
                    "Minidump exceeded the {} byte hard cap ({} bytes); removed.",
                    limits.max_file_bytes, bytes
                ),
            ));
        }
        if let Err(error) = verify_exact(process.0, expected_ticks) {
            return Err(fail_after_temp(&temp_path, error));
        }
        let after_exit = match exit_code(process.0) {
            Ok(code) => code,
            Err(error) => return Err(fail_after_temp(&temp_path, error)),
        };
        let target_exited_during_dump = after_exit != STILL_ACTIVE;
        if let Err(error) = publish_no_replace(&temp_path, &final_path) {
            return Err(fail_after_temp(&temp_path, error));
        }
        let final_bytes = match std::fs::metadata(&final_path) {
            Ok(metadata) => metadata.len(),
            Err(error) => {
                let _ = std::fs::remove_file(&final_path);
                return Err(format!("Cannot verify the published minidump: {error}"));
            }
        };
        if final_bytes > limits.max_file_bytes {
            let _ = std::fs::remove_file(&final_path);
            return Err(format!(
                "Published minidump exceeded the {} byte hard cap ({} bytes); removed.",
                limits.max_file_bytes, final_bytes
            ));
        }

        let image_name = Path::new(&image)
            .file_name()
            .and_then(|name| name.to_str())
            .unwrap_or("process")
            .to_string();
        Ok(DumpOutcome {
            pid,
            creation_ticks: expected_ticks.to_string(),
            image_name,
            path: display_path(&final_path),
            bytes: final_bytes,
            dump_type: DUMP_TYPE_LABEL.to_string(),
            created_at_unix_ms: created_at,
            cleanup: "none".to_string(),
            target_exited_during_dump,
            write_chunks: chunks,
            largest_write_bytes: largest_write,
            hard_cap_enforced: true,
            limit_bytes: limits.max_file_bytes,
            directory_quota_bytes: limits.max_dir_bytes,
            target_threads: threads,
            target_modules: modules,
        })
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::process::{Child, Command, Stdio};

        static TEST_SEQUENCE: AtomicU64 = AtomicU64::new(0);
        // The production DUMP_LOCK is intentionally try_lock (one dump at a
        // time). Lib tests run in parallel by default, so tests that exercise
        // the dump path must serialize their own shared lock contention.
        static TEST_LOCK: Mutex<()> = Mutex::new(());

        fn serial_test() -> std::sync::MutexGuard<'static, ()> {
            // A prior panicking test must not poison every subsequent dump test.
            DUMP_LOCK.clear_poison();
            TEST_LOCK
                .lock()
                .unwrap_or_else(|poisoned| poisoned.into_inner())
        }

        struct TestChild(Child);
        impl Drop for TestChild {
            fn drop(&mut self) {
                let _ = self.0.kill();
                let _ = self.0.wait();
            }
        }

        struct TestDir(PathBuf);
        impl TestDir {
            fn new() -> Self {
                let path = std::env::temp_dir().join(format!(
                    "task-dump-e-{}-{}",
                    std::process::id(),
                    TEST_SEQUENCE.fetch_add(1, Ordering::Relaxed)
                ));
                std::fs::create_dir_all(&path).expect("create isolated test dump folder");
                Self(path)
            }
            fn path(&self) -> &Path {
                &self.0
            }
        }
        impl Drop for TestDir {
            fn drop(&mut self) {
                let _ = std::fs::remove_dir_all(&self.0);
            }
        }

        fn test_limits() -> DumpLimits {
            DumpLimits {
                max_file_bytes: 32 * 1024 * 1024,
                max_dir_bytes: 256 * 1024 * 1024,
                min_free_bytes: 0,
                max_target_threads: MAX_TARGET_THREADS,
                max_target_modules: MAX_TARGET_MODULES,
            }
        }

        fn spawn_test_child() -> (TestChild, u32, u64) {
            // A test-owned, short-lived, noncritical child under the test
            // user's ACL. Never a running Task, Taskmgr, or user application.
            let child = Command::new("ping.exe")
                .args(["-n", "30", "127.0.0.1"])
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .spawn()
                .expect("spawn disposable ping child");
            let pid = child.id();
            let ticks = child_ticks(pid).expect("read disposable child creation identity");
            (TestChild(child), pid, ticks)
        }

        fn child_ticks(pid: u32) -> Result<u64, String> {
            let handle = unsafe {
                OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid)
            };
            if handle.is_null() {
                return Err(format!(
                    "Cannot open test child {pid}: {}",
                    std::io::Error::last_os_error()
                ));
            }
            let ticks = process_ticks(handle);
            unsafe {
                CloseHandle(handle);
            }
            ticks
        }

        fn self_ticks() -> u64 {
            process_ticks(unsafe {
                windows_sys::Win32::System::Threading::GetCurrentProcess()
            })
            .expect("current process identity")
        }

        fn names(dir: &Path) -> Vec<String> {
            let mut values: Vec<String> = std::fs::read_dir(dir)
                .expect("read test dump folder")
                .map(|entry| {
                    entry
                        .expect("test dump entry")
                        .file_name()
                        .to_string_lossy()
                        .into_owned()
                })
                .collect();
            values.sort();
            values
        }

        fn read_magic(path: &Path) -> [u8; 4] {
            let mut magic = [0u8; 4];
            File::open(path)
                .expect("open published minidump")
                .read_exact(&mut magic)
                .expect("read published minidump magic");
            magic
        }

        fn acl_text(path: &Path) -> String {
            let output = Command::new("icacls")
                .arg(path)
                .output()
                .expect("run icacls for dump ACL evidence");
            assert!(
                output.status.success(),
                "icacls failed: {}",
                String::from_utf8_lossy(&output.stderr)
            );
            String::from_utf8_lossy(&output.stdout).into_owned()
        }

        #[test]
        fn dump_policy_is_normal_read_safe_mode() {
            assert_eq!(DUMP_TYPE_NORMAL, 0);
            assert_eq!(DUMP_TYPE_LABEL, "MiniDumpNormal");
            assert_eq!(DUMP_TYPE_NORMAL & 0x0000_0002, 0, "no MiniDumpWithFullMemory");
        }

        #[test]
        fn production_entry_point_rejects_system_pid_before_writing() {
            let error = create_default(4, "1", true)
                .expect_err("production entry point must reject a system pid");
            assert!(
                error.contains("System") || error.contains("critical"),
                "{error}"
            );
        }

        #[test]
        fn default_policy_is_a_1_gib_free_space_gate() {
            assert_eq!(DumpLimits::default().required_free_bytes(), 1024 * 1024 * 1024);
            let directory = default_output_dir().expect("fixed per-user dump folder");
            assert!(
                directory.ends_with(Path::new("Task").join("ProcessDumps")),
                "unexpected fixed dump folder: {}",
                directory.display()
            );
        }

        #[test]
        fn outcome_serializes_the_f_handoff_contract() {
            let outcome = DumpOutcome {
                pid: 123,
                creation_ticks: "456".into(),
                image_name: "ping.exe".into(),
                path: "C:\\Temp\\bounded.dmp".into(),
                bytes: 25240,
                dump_type: DUMP_TYPE_LABEL.into(),
                created_at_unix_ms: 1,
                cleanup: "none".into(),
                target_exited_during_dump: false,
                write_chunks: 91,
                largest_write_bytes: 3144,
                hard_cap_enforced: true,
                limit_bytes: MAX_DUMP_FILE_BYTES,
                directory_quota_bytes: MAX_DUMP_DIR_BYTES,
                target_threads: 2,
                target_modules: 5,
            };
            let json = serde_json::to_value(&outcome).expect("serialize dump outcome");
            for key in [
                "pid",
                "creationTicks",
                "imageName",
                "path",
                "bytes",
                "dumpType",
                "createdAtUnixMs",
                "cleanup",
                "targetExitedDuringDump",
                "writeChunks",
                "largestWriteBytes",
                "hardCapEnforced",
                "limitBytes",
                "directoryQuotaBytes",
                "targetThreads",
                "targetModules",
            ] {
                assert!(json.get(key).is_some(), "missing outcome field {key}");
            }
        }

        #[test]
        fn reserved_images_are_refused_by_name() {
            assert!(is_reserved_image(r"C:\Windows\System32\Taskmgr.exe"));
            assert!(is_reserved_image(r"C:\Program Files\Task\Task.exe"));
            assert!(!is_reserved_image(r"C:\Windows\System32\PING.EXE"));
            assert!(!is_reserved_image(r"C:\Windows\System32\notepad.exe"));
        }

        #[test]
        fn bounded_minidump_for_disposable_child_is_published_and_cleaned() {
            let _serial = serial_test();
            let (child, pid, ticks) = spawn_test_child();
            let dir = TestDir::new();
            let limits = test_limits();
            let outcome = create_with_limits(pid, &ticks.to_string(), true, dir.path(), &limits)
                .expect("bounded minidump of disposable child");
            assert_eq!(outcome.pid, pid);
            assert_eq!(outcome.creation_ticks, ticks.to_string());
            assert_eq!(outcome.dump_type, "MiniDumpNormal");
            assert_eq!(outcome.cleanup, "none");
            assert!(outcome.hard_cap_enforced);
            assert!(outcome.write_chunks > 0, "alternate I/O must be used");
            assert!(outcome.largest_write_bytes > 0);
            assert!(outcome.largest_write_bytes <= limits.max_file_bytes);
            assert!(outcome.bytes >= 32);
            assert!(outcome.bytes <= limits.max_file_bytes);
            assert!(!outcome.target_exited_during_dump);
            let path = PathBuf::from(&outcome.path);
            assert!(path.is_file(), "published dump must exist");
            assert_eq!(path.extension().and_then(|value| value.to_str()), Some("dmp"));
            assert_eq!(read_magic(&path), *b"MDMP");
            let acl = acl_text(&path);
            assert!(
                !acl.contains("(I)"),
                "published dump must not keep inherited ACLs: {acl}"
            );
            assert!(
                !acl.to_ascii_lowercase().contains("codexsandboxusers"),
                "published dump ACL still exposes the sandbox group: {acl}"
            );
            println!("OBSERVED published dump ACL: {}", acl.trim());
            assert!(
                names(dir.path()).iter().all(|name| !name.ends_with(PARTIAL_SUFFIX)),
                "no temporary file may survive a success"
            );
            let published_names = names(dir.path());
            assert_eq!(published_names.len(), 1, "expected exactly one published dump: {published_names:?}");
            println!(
                "OBSERVED disposable-child dump bytes={} chunks={} largest_write={} path={}",
                outcome.bytes, outcome.write_chunks, outcome.largest_write_bytes, outcome.path
            );
            drop(child);
            // Windows may keep a terminated process object briefly openable by
            // PID. Confirm it is not STILL_ACTIVE rather than requiring the
            // object to be immediately deleted.
            let child_handle = unsafe { OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid) };
            if !child_handle.is_null() {
                let remaining = exit_code(child_handle);
                unsafe {
                    CloseHandle(child_handle);
                }
                assert!(
                    remaining.as_ref().map(|code| *code != STILL_ACTIVE).unwrap_or(true),
                    "disposable child must not still be running: {remaining:?}"
                );
            }
            let dir_path = dir.path().to_path_buf();
            drop(dir);
            assert!(!dir_path.exists(), "test dump folder must be removed");
        }

        #[test]
        fn consent_is_required_and_creates_no_file() {
            let (child, pid, ticks) = spawn_test_child();
            let dir = TestDir::new();
            let error = create_with_limits(pid, &ticks.to_string(), false, dir.path(), &test_limits())
                .expect_err("missing consent must fail closed");
            assert!(error.contains("consent"), "{error}");
            assert!(names(dir.path()).is_empty());
            drop(child);
        }

        #[test]
        fn stale_identity_is_rejected_and_creates_no_file() {
            let _serial = serial_test();
            let (child, pid, ticks) = spawn_test_child();
            let dir = TestDir::new();
            let error = create_with_limits(
                pid,
                &(ticks + 1).to_string(),
                true,
                dir.path(),
                &test_limits(),
            )
            .expect_err("stale identity must fail closed");
            assert!(error.contains("identity"), "{error}");
            assert!(names(dir.path()).is_empty());
            drop(child);
        }

        #[test]
        fn system_and_self_pids_are_rejected_without_files() {
            let dir = TestDir::new();
            let system = create_with_limits(4, "1", true, dir.path(), &test_limits())
                .expect_err("system pid must fail closed");
            assert!(
                system.contains("System") || system.contains("critical"),
                "{system}"
            );
            let own = create_with_limits(
                std::process::id(),
                &self_ticks().to_string(),
                true,
                dir.path(),
                &test_limits(),
            )
            .expect_err("Task's own process must fail closed");
            assert!(own.contains("own"), "{own}");
            assert!(names(dir.path()).is_empty());
        }

        #[test]
        fn write_time_hard_cap_aborts_and_removes_the_partial() {
            let _serial = serial_test();
            let (child, pid, ticks) = spawn_test_child();
            let dir = TestDir::new();
            let mut limits = test_limits();
            limits.max_file_bytes = 1024;
            limits.max_dir_bytes = 1024 * 1024;
            let error = create_with_limits(pid, &ticks.to_string(), true, dir.path(), &limits)
                .expect_err("a 1 KiB cap must abort the minidump");
            assert!(error.contains("hard cap"), "{error}");
            assert!(
                error.contains("aborted before writing the excess"),
                "the cap must abort at the write callback, not after publication: {error}"
            );
            assert!(
                names(dir.path()).is_empty(),
                "aborted dump must leave no temporary or final file: {:?}",
                names(dir.path())
            );
            drop(child);
        }

        #[test]
        fn preflight_rejects_insufficient_free_space() {
            let _serial = serial_test();
            let (child, pid, ticks) = spawn_test_child();
            let dir = TestDir::new();
            let mut limits = test_limits();
            limits.min_free_bytes = u64::MAX;
            let error = create_with_limits(pid, &ticks.to_string(), true, dir.path(), &limits)
                .expect_err("impossible free-space reserve must fail closed");
            assert!(error.contains("free disk space"), "{error}");
            assert!(names(dir.path()).is_empty());
            drop(child);
        }

        #[test]
        fn directory_quota_is_rejected_without_touching_existing_dumps() {
            let _serial = serial_test();
            let (child, pid, ticks) = spawn_test_child();
            let dir = TestDir::new();
            std::fs::write(dir.path().join("existing.dmp"), vec![0u8; 2048])
                .expect("write synthetic existing dump");
            let mut limits = test_limits();
            limits.max_file_bytes = 1024;
            limits.max_dir_bytes = 2048;
            let error = create_with_limits(pid, &ticks.to_string(), true, dir.path(), &limits)
                .expect_err("quota must fail closed");
            assert!(error.contains("quota"), "{error}");
            assert_eq!(names(dir.path()), vec!["existing.dmp"]);
            drop(child);
        }

        #[test]
        fn relative_unc_and_parent_paths_are_rejected() {
            let _serial = serial_test();
            let (child, pid, ticks) = spawn_test_child();
            let dir = TestDir::new();
            let cases = [
                (PathBuf::from("relative"), "absolute"),
                (PathBuf::from(r"\\server\share"), "UNC"),
                (dir.path().join(".."), ".."),
            ];
            for (path, expected) in cases {
                let error = create_with_limits(pid, &ticks.to_string(), true, &path, &test_limits())
                    .expect_err("unsafe dump folder must fail closed");
                assert!(
                    error.contains(expected),
                    "expected {expected:?} in {error:?} for {}",
                    path.display()
                );
            }
            drop(child);
        }

        #[test]
        fn target_complexity_limit_is_enforced_before_writing() {
            let _serial = serial_test();
            let (child, pid, ticks) = spawn_test_child();
            let dir = TestDir::new();
            let mut limits = test_limits();
            limits.max_target_threads = 0;
            let error = create_with_limits(pid, &ticks.to_string(), true, dir.path(), &limits)
                .expect_err("thread complexity must fail closed");
            assert!(error.contains("complexity"), "{error}");
            assert!(names(dir.path()).is_empty());
            drop(child);
        }

        #[test]
        fn publish_no_replace_never_overwrites_an_existing_file() {
            let dir = TestDir::new();
            let temp = dir.path().join("candidate.partial");
            let final_path = dir.path().join("existing.dmp");
            std::fs::write(&temp, b"new dump").expect("write temporary file");
            std::fs::write(&final_path, b"old dump").expect("write existing file");
            let error = publish_no_replace(&temp, &final_path)
                .expect_err("no-replace publish must fail on collision");
            assert!(error.contains("publish"), "{error}");
            assert_eq!(std::fs::read(&temp).unwrap(), b"new dump");
            assert_eq!(std::fs::read(&final_path).unwrap(), b"old dump");
        }

        #[test]
        fn minidump_signature_validation_rejects_garbage() {
            let dir = TestDir::new();
            let bad = dir.path().join("bad.dmp");
            std::fs::write(&bad, b"not a minidump").expect("write garbage dump");
            let error = validate_minidump_file(&bad).expect_err("garbage must be rejected");
            assert!(
                error.contains("MDMP") || error.contains("truncated"),
                "{error}"
            );
        }

        #[test]
        fn cleanup_helper_removes_only_the_named_temporary_file() {
            let dir = TestDir::new();
            let temp = dir.path().join("forced.partial");
            std::fs::write(&temp, b"partial").expect("write partial file");
            let message = fail_after_temp(&temp, "forced post-write failure".into());
            assert!(message.contains("Temporary dump file removed"), "{message}");
            assert!(!temp.exists());
        }

        #[test]
        fn stale_partial_cleanup_is_prefix_scoped() {
            let dir = TestDir::new();
            let owned = dir.path().join("task-dump-old.partial");
            let unrelated = dir.path().join("other.partial");
            let kept_dump = dir.path().join("task-dump-keep.dmp");
            std::fs::write(&owned, b"owned").expect("write owned partial");
            std::fs::write(&unrelated, b"unrelated").expect("write unrelated partial");
            std::fs::write(&kept_dump, b"dump").expect("write kept dump");
            let removed = cleanup_stale_partials(dir.path(), Duration::ZERO);
            assert_eq!(removed, 1);
            assert!(!owned.exists());
            assert!(unrelated.exists(), "unrelated files must never be deleted");
            assert!(kept_dump.exists(), "final dumps must never be deleted");
        }

        #[test]
        fn dump_folder_acl_is_protected_and_owner_only() {
            let dir = TestDir::new();
            let canonical = validate_directory(dir.path()).expect("harden test dump folder");
            let displayed = display_path(&canonical);
            let acl = acl_text(Path::new(&displayed));
            assert!(
                !acl.contains("(I)"),
                "dump folder must not keep inherited ACLs: {acl}"
            );
            assert!(
                !acl.to_ascii_lowercase().contains("codexsandboxusers"),
                "dump folder ACL still exposes the sandbox group: {acl}"
            );
            println!("OBSERVED dump folder ACL: {}", acl.trim());
        }

        #[test]
        fn junction_dump_folder_is_rejected() {
            let dir = TestDir::new();
            let target = dir.path().join("target");
            std::fs::create_dir_all(&target).expect("create junction target");
            let link = dir.path().join("link");
            let status = Command::new("cmd.exe")
                .args(["/C", "mklink", "/J"])
                .arg(&link)
                .arg(&target)
                .stdout(Stdio::null())
                .stderr(Stdio::null())
                .status();
            match status {
                Ok(status) if status.success() => {}
                _ => {
                    eprintln!("SKIP junction test: this environment cannot create a junction");
                    return;
                }
            }
            let error = validate_directory(&link)
                .expect_err("a junction dump folder must be rejected");
            assert!(error.contains("reparse"), "{error}");
            let _ = std::fs::remove_dir(&link);
        }
    }
}

#[cfg(windows)]
pub use native::create_with_limits;

#[cfg(not(windows))]
pub fn create_with_limits(
    _pid: u32,
    _creation_ticks: &str,
    _consent: bool,
    _output_dir: &std::path::Path,
    _limits: &DumpLimits,
) -> Result<DumpOutcome, String> {
    Err("Bounded user-mode minidumps require Windows".into())
}
