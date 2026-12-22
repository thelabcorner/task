//! Explicit, user-initiated process launch. Never routes a command through an
//! implicit shell; argument text follows the native Windows command line.
//!
//! Two launch paths exist and are never interchanged silently:
//! - direct: `CreateProcess` through `std::process::Command`, optional explicit
//!   working directory, no shell inserted;
//! - elevated: `ShellExecuteExW` with the `runas` verb. Windows owns the UAC
//!   consent UI. A dismissed consent prompt starts nothing and is reported as
//!   cancellation, never as success.
use serde::{Deserialize, Serialize};

#[derive(Debug, Clone, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LaunchRequest {
    pub executable: String,
    #[serde(default)]
    pub arguments: String,
    #[serde(default)]
    pub working_directory: Option<String>,
    #[serde(default)]
    pub elevated: bool,
}

#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct LaunchOutcome {
    /// Present for the direct path and for an elevated launch whose process
    /// handle was still available. `None` never means "failed to launch"; it
    /// means Windows did not return a usable process handle after a successful
    /// ShellExecuteEx call.
    pub pid: Option<u32>,
    pub elevated: bool,
}

#[derive(Debug)]
struct ValidatedLaunch {
    executable: String,
    arguments: String,
    working_directory: Option<std::path::PathBuf>,
    elevated: bool,
}

impl ValidatedLaunch {
    fn route(&self) -> LaunchRoute {
        if self.elevated {
            LaunchRoute::Elevated
        } else {
            LaunchRoute::Direct
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum LaunchRoute {
    Direct,
    Elevated,
}

fn normalize_executable(raw: &str) -> Result<String, String> {
    let executable = raw.trim();
    if executable.is_empty() {
        return Err("Enter a program name or executable path.".into());
    }
    if executable.len() > 4096 {
        return Err("The program name or path is too long.".into());
    }
    if executable.chars().any(|c| c == '\0' || c.is_control()) {
        return Err("The program name must not contain control characters.".into());
    }
    // Accept the common copy/paste form `"C:\Program Files\App\app.exe"` but
    // never accept a second quote: arguments belong in the Arguments field,
    // not concatenated into an executable string.
    let unquoted = if executable.len() >= 2
        && executable.starts_with('"')
        && executable.ends_with('"')
        && !executable[1..executable.len() - 1].contains('"')
    {
        &executable[1..executable.len() - 1]
    } else {
        executable
    };
    if unquoted.is_empty() {
        return Err("Enter a program name or executable path.".into());
    }
    if unquoted.contains('"') {
        return Err(
            "Put arguments in the Arguments field; the program path cannot contain quotes."
                .into(),
        );
    }
    Ok(unquoted.to_string())
}

fn normalize_working_directory(
    raw: Option<&str>,
) -> Result<Option<std::path::PathBuf>, String> {
    let Some(raw) = raw else {
        return Ok(None);
    };
    let directory = raw.trim();
    if directory.is_empty() {
        return Ok(None);
    }
    if directory.len() > 4096 {
        return Err("The working directory is too long.".into());
    }
    if directory.chars().any(|c| c == '\0' || c.is_control()) {
        return Err("The working directory must not contain control characters.".into());
    }
    let path = std::path::PathBuf::from(directory);
    if !path.is_absolute() {
        return Err("The working directory must be an absolute path.".into());
    }
    let metadata = std::fs::metadata(&path).map_err(|error| {
        format!("The working directory is not accessible: {error}")
    })?;
    if !metadata.is_dir() {
        return Err("The working directory is not a folder.".into());
    }
    Ok(Some(path))
}

fn validate_request(request: &LaunchRequest) -> Result<ValidatedLaunch, String> {
    let executable = normalize_executable(&request.executable)?;
    if request.arguments.len() > 8192 {
        return Err("The arguments are too long.".into());
    }
    if request.arguments.contains('\0') {
        return Err("Arguments must not contain NUL bytes.".into());
    }
    Ok(ValidatedLaunch {
        executable,
        arguments: request.arguments.trim().to_string(),
        working_directory: normalize_working_directory(request.working_directory.as_deref())?,
        elevated: request.elevated,
    })
}

/// Legacy command contract retained for existing callers and IPC compatibility.
pub fn validate<'a>(executable: &'a str, arguments: &str) -> Result<&'a str, String> {
    let executable = executable.trim();
    if executable.is_empty() {
        return Err("Enter a program name or executable path.".into());
    }
    if executable.len() > 4096 || arguments.len() > 8192 {
        return Err("The program name or arguments are too long.".into());
    }
    if executable.contains('\0') || arguments.contains('\0') {
        return Err("Program names and arguments must not contain NUL bytes.".into());
    }
    Ok(executable)
}

/// Legacy direct launch retained so an older WebView2 bundle keeps working.
pub fn launch(executable: &str, arguments: &str) -> Result<u32, String> {
    let executable = validate(executable, arguments)?;
    #[cfg(windows)]
    {
        direct_spawn(executable, arguments.trim(), None)
    }
    #[cfg(not(windows))]
    {
        let _ = arguments;
        Err("Launching processes is only supported by the Windows desktop build.".into())
    }
}

#[cfg(windows)]
fn direct_spawn(
    executable: &str,
    arguments: &str,
    working_directory: Option<&std::path::Path>,
) -> Result<u32, String> {
    use std::os::windows::process::CommandExt;
    let mut command = std::process::Command::new(executable);
    if !arguments.is_empty() {
        // raw_arg preserves the user's own quoting; Task never concatenates
        // arguments into a shell command string.
        command.raw_arg(arguments);
    }
    if let Some(directory) = working_directory {
        command.current_dir(directory);
    }
    command.spawn().map(|child| child.id()).map_err(|error| {
        if error.raw_os_error() == Some(740) {
            format!(
                "Windows requires elevation to start {executable}. Enable Administrative privileges and try again."
            )
        } else {
            format!("Windows could not launch {executable}: {error}")
        }
    })
}

#[cfg(windows)]
fn wide(value: &str) -> Vec<u16> {
    use std::os::windows::ffi::OsStrExt;
    std::ffi::OsStr::new(value)
        .encode_wide()
        .chain(Some(0))
        .collect()
}

#[cfg(test)]
static ELEVATED_ATTEMPTS: std::sync::atomic::AtomicUsize =
    std::sync::atomic::AtomicUsize::new(0);

#[cfg(windows)]
fn elevated_spawn(plan: &ValidatedLaunch) -> Result<Option<u32>, String> {
    use windows_sys::Win32::{
        Foundation::{CloseHandle, ERROR_CANCELLED},
        System::Threading::GetProcessId,
        UI::{
            Shell::{SEE_MASK_NOCLOSEPROCESS, SHELLEXECUTEINFOW, ShellExecuteExW},
            WindowsAndMessaging::SW_SHOWNORMAL,
        },
    };
    #[cfg(test)]
    ELEVATED_ATTEMPTS.fetch_add(1, std::sync::atomic::Ordering::SeqCst);
    let verb = wide("runas");
    let file = wide(&plan.executable);
    let parameters = wide(&plan.arguments);
    let directory = plan
        .working_directory
        .as_ref()
        .map(|path| wide(&path.to_string_lossy()));
    let mut info: SHELLEXECUTEINFOW = unsafe { std::mem::zeroed() };
    info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
    info.fMask = SEE_MASK_NOCLOSEPROCESS;
    info.lpVerb = verb.as_ptr();
    info.lpFile = file.as_ptr();
    info.lpParameters = if plan.arguments.is_empty() {
        std::ptr::null()
    } else {
        parameters.as_ptr()
    };
    info.lpDirectory = directory
        .as_ref()
        .map_or(std::ptr::null(), |path| path.as_ptr());
    info.nShow = SW_SHOWNORMAL;
    if unsafe { ShellExecuteExW(&mut info) } == 0 {
        let error = std::io::Error::last_os_error();
        if error.raw_os_error() == Some(ERROR_CANCELLED as i32) {
            return Err("Elevation was cancelled; nothing was started.".into());
        }
        return Err(format!(
            "Windows could not start {} with administrative privileges: {error}",
            plan.executable
        ));
    }
    let pid = if info.hProcess.is_null() {
        None
    } else {
        let pid = unsafe { GetProcessId(info.hProcess) };
        unsafe {
            CloseHandle(info.hProcess);
        }
        (pid != 0).then_some(pid)
    };
    Ok(pid)
}

/// Validated, explicit launch. The elevated path requires an actual user
/// request; it is never a fallback when the direct path is denied.
pub fn launch_request(request: LaunchRequest) -> Result<LaunchOutcome, String> {
    let plan = validate_request(&request)?;
    #[cfg(windows)]
    {
        match plan.route() {
            LaunchRoute::Direct => {
                let pid = direct_spawn(
                    &plan.executable,
                    &plan.arguments,
                    plan.working_directory.as_deref(),
                )?;
                Ok(LaunchOutcome {
                    pid: Some(pid),
                    elevated: false,
                })
            }
            LaunchRoute::Elevated => Ok(LaunchOutcome {
                pid: elevated_spawn(&plan)?,
                elevated: true,
            }),
        }
    }
    #[cfg(not(windows))]
    {
        let _ = plan;
        Err("Launching processes is only supported by the Windows desktop build.".into())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn request(executable: &str, arguments: &str) -> LaunchRequest {
        LaunchRequest {
            executable: executable.into(),
            arguments: arguments.into(),
            working_directory: None,
            elevated: false,
        }
    }

    #[test]
    fn accepts_explicit_windows_paths_and_arguments() {
        assert_eq!(
            validate(
                " C:\\Program Files\\Example\\tool.exe ",
                "--name \"two words\""
            ),
            Ok("C:\\Program Files\\Example\\tool.exe")
        );
    }

    #[test]
    fn rejects_empty_and_oversized_inputs_without_executing_anything() {
        assert!(validate("  ", "").is_err());
        assert!(validate("notepad.exe", &"x".repeat(8193)).is_err());
        assert!(validate(&"x".repeat(4097), "").is_err());
        assert!(validate("nul\0.exe", "").is_err());
        assert!(validate("notepad.exe", "bad\0argument").is_err());
    }

    #[test]
    fn normalizes_a_fully_quoted_executable_and_preserves_argument_text() {
        let plan = validate_request(&LaunchRequest {
            executable: "  \"C:\\Program Files\\Example\\tool.exe\"  ".into(),
            arguments: "  --name \"two words\"  ".into(),
            working_directory: None,
            elevated: false,
        })
        .expect("quoted program path");
        assert_eq!(plan.executable, "C:\\Program Files\\Example\\tool.exe");
        assert_eq!(plan.arguments, "--name \"two words\"");
        assert_eq!(plan.route(), LaunchRoute::Direct);
    }

    #[test]
    fn rejects_concatenated_executable_and_arguments_and_control_characters() {
        for executable in [
            "\"C:\\Program Files\\Example\\tool.exe\" --flag",
            "C:\\Program Files\\Example\\tool.exe\" --flag",
            "tool.exe\n--flag",
            "\"\"",
            "   ",
            &"x".repeat(4097),
        ] {
            assert!(
                validate_request(&request(executable, "")).is_err(),
                "must reject {executable:?}"
            );
        }
        assert!(validate_request(&request("tool.exe", "bad\0argument")).is_err());
        assert!(validate_request(&request("tool.exe", &"x".repeat(8193))).is_err());
    }

    #[test]
    fn rejects_relative_missing_and_non_directory_working_directories_before_launch() {
        let relative = LaunchRequest {
            working_directory: Some("relative\\folder".into()),
            ..request("notepad.exe", "")
        };
        assert_eq!(
            validate_request(&relative).unwrap_err(),
            "The working directory must be an absolute path."
        );

        let temp = std::env::temp_dir().join(format!(
            "task-run-task-validation-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&temp);
        std::fs::create_dir_all(&temp).expect("temporary folder");
        let file = temp.join("not-a-folder.txt");
        std::fs::write(&file, b"x").expect("temporary file");

        let missing = LaunchRequest {
            working_directory: Some(temp.join("missing").to_string_lossy().into_owned()),
            ..request("notepad.exe", "")
        };
        assert!(
            validate_request(&missing)
                .unwrap_err()
                .starts_with("The working directory is not accessible:")
        );

        let file_request = LaunchRequest {
            working_directory: Some(file.to_string_lossy().into_owned()),
            ..request("notepad.exe", "")
        };
        assert_eq!(
            validate_request(&file_request).unwrap_err(),
            "The working directory is not a folder."
        );

        let folder_request = LaunchRequest {
            working_directory: Some(temp.to_string_lossy().into_owned()),
            ..request("notepad.exe", "")
        };
        assert_eq!(
            validate_request(&folder_request)
                .expect("existing absolute folder")
                .working_directory,
            Some(temp.clone())
        );
        let _ = std::fs::remove_dir_all(&temp);
    }

    #[test]
    fn invalid_elevated_requests_fail_validation_without_calling_runas() {
        let before = ELEVATED_ATTEMPTS.load(std::sync::atomic::Ordering::SeqCst);
        let invalid = LaunchRequest {
            executable: "  ".into(),
            elevated: true,
            ..request("", "")
        };
        assert!(launch_request(invalid).is_err());
        assert_eq!(
            ELEVATED_ATTEMPTS.load(std::sync::atomic::Ordering::SeqCst),
            before,
            "invalid input must fail before any ShellExecuteEx/UAC path"
        );
    }

    #[cfg(windows)]
    #[test]
    fn launches_a_disposable_child_in_an_explicit_working_directory() {
        use std::time::{Duration, Instant};
        let directory = std::env::temp_dir().join(format!(
            "task run task child {}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&directory);
        std::fs::create_dir_all(&directory).expect("temporary working folder");
        let script = directory.join("report-cwd.ps1");
        std::fs::write(
            &script,
            "$ErrorActionPreference='Stop'\r\n[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'cwd.txt'), (Get-Location).Path)\r\n",
        )
        .expect("cwd script");
        let arguments = format!(
            "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"{}\"",
            script.display()
        );
        let outcome = launch_request(LaunchRequest {
            executable: "powershell.exe".into(),
            arguments,
            working_directory: Some(directory.to_string_lossy().into_owned()),
            elevated: false,
        })
        .expect("disposable child must launch");
        assert!(!outcome.elevated);
        let pid = outcome.pid.expect("direct launch returns a PID");
        let report = directory.join("cwd.txt");
        let deadline = Instant::now() + Duration::from_secs(20);
        while !report.exists() && Instant::now() < deadline {
            std::thread::sleep(Duration::from_millis(50));
        }
        fn comparable(path: &str) -> String {
            path.trim()
                .trim_end_matches('\\')
                .trim_start_matches(r"\\?\")
                .to_ascii_lowercase()
        }
        let observed = comparable(
            &std::fs::read_to_string(&report).expect("child reported its working directory"),
        );
        let expected = comparable(
            &directory
                .canonicalize()
                .expect("canonical temporary folder")
                .to_string_lossy(),
        );
        assert_eq!(observed, expected);
        terminate(pid);
        let _ = std::fs::remove_dir_all(&directory);
        assert_eq!(
            ELEVATED_ATTEMPTS.load(std::sync::atomic::Ordering::SeqCst),
            0,
            "non-elevated launch must never enter the runas path"
        );
    }

    #[cfg(windows)]
    #[test]
    fn reports_a_missing_executable_without_falling_back_to_elevation() {
        let before = ELEVATED_ATTEMPTS.load(std::sync::atomic::Ordering::SeqCst);
        let missing = std::env::temp_dir().join(format!(
            "task-does-not-exist-{}.exe",
            std::process::id()
        ));
        let error = launch_request(LaunchRequest {
            executable: missing.to_string_lossy().into_owned(),
            ..request("", "")
        })
        .expect_err("missing executable must fail");
        assert!(error.starts_with("Windows could not launch"), "{error}");
        assert_eq!(
            ELEVATED_ATTEMPTS.load(std::sync::atomic::Ordering::SeqCst),
            before,
            "direct failure must not silently retry elevated"
        );
    }

    #[cfg(windows)]
    fn terminate(pid: u32) {
        use windows_sys::Win32::{
            Foundation::CloseHandle,
            System::Threading::{OpenProcess, PROCESS_TERMINATE, TerminateProcess},
        };
        let handle = unsafe { OpenProcess(PROCESS_TERMINATE, 0, pid) };
        if !handle.is_null() {
            unsafe {
                TerminateProcess(handle, 1);
                CloseHandle(handle);
            }
        }
    }
}
