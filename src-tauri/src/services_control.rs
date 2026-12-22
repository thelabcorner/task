//! Explicit SCM state changes. No service creation/deletion from the monitoring UI.
use serde::Deserialize;
#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ServiceChange {
    pub name: String,
    pub action: String,
    pub expected_state: String,
    pub expected_start_mode: String,
    pub start_mode: Option<String>,
}
fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 192
        && !name
            .chars()
            .any(|c| c == '/' || c == '\\' || c.is_control())
}
#[cfg(windows)]
mod native {
    use super::*;
    use std::{
        ptr, thread,
        time::{Duration, Instant},
    };
    use windows_sys::Win32::System::Services::*;
    struct Handle(SC_HANDLE);
    impl Drop for Handle {
        fn drop(&mut self) {
            if !self.0.is_null() {
                unsafe {
                    CloseServiceHandle(self.0);
                }
            }
        }
    }
    fn state(v: u32) -> &'static str {
        match v {
            SERVICE_STOPPED => "Stopped",
            SERVICE_RUNNING => "Running",
            SERVICE_PAUSED => "Paused",
            SERVICE_START_PENDING => "Start pending",
            SERVICE_STOP_PENDING => "Stop pending",
            SERVICE_PAUSE_PENDING => "Pause pending",
            SERVICE_CONTINUE_PENDING => "Continue pending",
            _ => "Unknown",
        }
    }
    fn mode(v: u32) -> &'static str {
        match v {
            SERVICE_AUTO_START => "Auto",
            SERVICE_DEMAND_START => "Manual",
            SERVICE_DISABLED => "Disabled",
            SERVICE_BOOT_START => "Boot",
            SERVICE_SYSTEM_START => "System",
            _ => "Unknown",
        }
    }
    fn current(service: &Handle) -> Result<SERVICE_STATUS_PROCESS, String> {
        let mut result = unsafe { std::mem::zeroed::<SERVICE_STATUS_PROCESS>() };
        let mut needed = 0;
        if unsafe {
            QueryServiceStatusEx(
                service.0,
                SC_STATUS_PROCESS_INFO,
                (&mut result as *mut SERVICE_STATUS_PROCESS).cast(),
                std::mem::size_of::<SERVICE_STATUS_PROCESS>() as u32,
                &mut needed,
            )
        } == 0
        {
            return Err(format!(
                "Cannot query service status: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(result)
    }
    fn startup(service: &Handle) -> Result<u32, String> {
        let mut needed = 0;
        unsafe {
            QueryServiceConfigW(service.0, ptr::null_mut(), 0, &mut needed);
        }
        if needed == 0 || needed > 32_768 {
            return Err("Service configuration unavailable".into());
        }
        let mut buffer = vec![0u64; (needed as usize).div_ceil(8)];
        let pointer = buffer.as_mut_ptr().cast::<QUERY_SERVICE_CONFIGW>();
        if unsafe {
            QueryServiceConfigW(service.0, pointer, (buffer.len() * 8) as u32, &mut needed)
        } == 0
        {
            return Err(format!(
                "Cannot query service configuration: {}",
                std::io::Error::last_os_error()
            ));
        }
        Ok(unsafe { (*pointer).dwStartType })
    }
    fn wait_stopped(service: &Handle) -> Result<(), String> {
        let deadline = Instant::now() + Duration::from_secs(18);
        while Instant::now() < deadline {
            if current(service)?.dwCurrentState == SERVICE_STOPPED {
                return Ok(());
            }
            thread::sleep(Duration::from_millis(120));
        }
        Err(
            "Stop was sent, but service did not reach Stopped in 18 seconds; refresh to inspect"
                .into(),
        )
    }
    pub fn change(change: ServiceChange) -> Result<(), String> {
        if !valid_name(&change.name) {
            return Err("Invalid service identifier".into());
        }
        let access = match change.action.as_str() {
            "start" => SERVICE_START,
            "stop" => SERVICE_STOP,
            "restart" => SERVICE_STOP | SERVICE_START,
            "pause" | "continue" => SERVICE_PAUSE_CONTINUE,
            "startMode" => SERVICE_CHANGE_CONFIG,
            _ => return Err("Unknown service action".into()),
        };
        let manager =
            Handle(unsafe { OpenSCManagerW(ptr::null(), ptr::null(), SC_MANAGER_CONNECT) });
        if manager.0.is_null() {
            return Err(format!(
                "SCM unavailable: {}",
                std::io::Error::last_os_error()
            ));
        }
        let name = change
            .name
            .encode_utf16()
            .chain(Some(0))
            .collect::<Vec<_>>();
        let service = Handle(unsafe {
            OpenServiceW(
                manager.0,
                name.as_ptr(),
                access | SERVICE_QUERY_STATUS | SERVICE_QUERY_CONFIG,
            )
        });
        if service.0.is_null() {
            return Err(format!(
                "Cannot access service: {}",
                std::io::Error::last_os_error()
            ));
        }
        let before = current(&service)?;
        let start = startup(&service)?;
        if state(before.dwCurrentState) != change.expected_state
            || mode(start) != change.expected_start_mode
        {
            return Err("Service state or startup type changed; refresh and retry".into());
        }
        match change.action.as_str() {
            "start" => {
                if before.dwCurrentState != SERVICE_STOPPED || start == SERVICE_DISABLED {
                    return Err("Service must be stopped and enabled to start".into());
                }
                if unsafe { StartServiceW(service.0, 0, ptr::null()) } == 0 {
                    return Err(format!(
                        "Windows denied Start: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                Ok(())
            }
            "stop" | "restart" => {
                if ![SERVICE_RUNNING, SERVICE_PAUSED].contains(&before.dwCurrentState)
                    || before.dwControlsAccepted & SERVICE_ACCEPT_STOP == 0
                {
                    return Err("Service does not currently accept Stop".into());
                }
                let mut output = unsafe { std::mem::zeroed::<SERVICE_STATUS>() };
                if unsafe { ControlService(service.0, SERVICE_CONTROL_STOP, &mut output) } == 0 {
                    return Err(format!(
                        "Windows denied Stop: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                if change.action == "restart" {
                    wait_stopped(&service)?;
                    if unsafe { StartServiceW(service.0, 0, ptr::null()) } == 0 {
                        return Err(format!(
                            "Service stopped but restart failed: {}",
                            std::io::Error::last_os_error()
                        ));
                    }
                }
                Ok(())
            }
            "pause" | "continue" => {
                let needed = if change.action == "pause" {
                    SERVICE_RUNNING
                } else {
                    SERVICE_PAUSED
                };
                if before.dwCurrentState != needed
                    || before.dwControlsAccepted & SERVICE_ACCEPT_PAUSE_CONTINUE == 0
                {
                    return Err("Service does not accept this state transition".into());
                }
                let mut output = unsafe { std::mem::zeroed::<SERVICE_STATUS>() };
                let opcode = if change.action == "pause" {
                    SERVICE_CONTROL_PAUSE
                } else {
                    SERVICE_CONTROL_CONTINUE
                };
                if unsafe { ControlService(service.0, opcode, &mut output) } == 0 {
                    return Err(format!(
                        "Windows denied service control: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                Ok(())
            }
            "startMode" => {
                let desired = match change.start_mode.as_deref() {
                    Some("Auto") => SERVICE_AUTO_START,
                    Some("Manual") => SERVICE_DEMAND_START,
                    Some("Disabled") => SERVICE_DISABLED,
                    _ => return Err("Choose Automatic, Manual or Disabled".into()),
                };
                if desired == SERVICE_DISABLED && before.dwCurrentState != SERVICE_STOPPED {
                    return Err("Stop the service before disabling its startup type".into());
                }
                if unsafe {
                    ChangeServiceConfigW(
                        service.0,
                        SERVICE_NO_CHANGE,
                        desired,
                        SERVICE_NO_CHANGE,
                        ptr::null(),
                        ptr::null(),
                        ptr::null_mut(),
                        ptr::null(),
                        ptr::null(),
                        ptr::null(),
                        ptr::null(),
                    )
                } == 0
                {
                    return Err(format!(
                        "Windows denied startup type change: {}",
                        std::io::Error::last_os_error()
                    ));
                }
                crate::services_scm::invalidate_configuration(&change.name);
                Ok(())
            }
            _ => unreachable!(),
        }
    }
}
#[cfg(windows)]
pub use native::change;
#[cfg(not(windows))]
pub fn change(_: ServiceChange) -> Result<(), String> {
    Err("Windows SCM required".into())
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_invalid_identifiers() {
        assert!(valid_name("W32Time"));
        assert!(!valid_name(""));
        assert!(!valid_name("a\\b"));
        assert!(!valid_name("a/b"));
        assert!(!valid_name("a\n"));
    }
}
