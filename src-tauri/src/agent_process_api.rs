//! MCP projection of Task's existing exact-identity process actions.
//! No execution engine or independent sampler. Authorization is owned by agent_bridge.
use crate::Monitor;
use serde::Deserialize;
use serde_json::{Value, json};

pub const METHODS: &[&str] = &[
    "terminateProcess", "getProcessPriority", "setProcessPriority",
    "getProcessAffinity", "setProcessAffinity", "getProcessEfficiencyMode",
    "setProcessEfficiencyMode",
];

pub fn method_name(method: &str) -> Option<&'static str> {
    METHODS.iter().copied().find(|known| *known == method)
}

pub fn mutation(method: &str) -> bool {
    matches!(method, "terminateProcess" | "setProcessPriority" | "setProcessAffinity" | "setProcessEfficiencyMode")
}

pub struct ProcessError {
    pub code: &'static str,
    pub message: String,
}

impl ProcessError {
    fn invalid(message: impl Into<String>) -> Self {
        Self { code: "INVALID_PARAMETERS", message: message.into() }
    }
    fn native(message: impl Into<String>) -> Self {
        Self { code: "PROCESS_ACTION_FAILED", message: message.into() }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Identity { pid: u32, creation_ticks: String }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Priority { pid: u32, creation_ticks: String, expected_class: String, next_class: String }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Affinity { pid: u32, creation_ticks: String, expected_mask: String, next_mask: String }

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Efficiency {
    pid: u32, creation_ticks: String,
    expected_priority_class: String, expected_control_mask: u32, expected_state_mask: u32,
    target_priority_class: String, target_control_mask: u32, target_state_mask: u32,
}

fn parse<T: serde::de::DeserializeOwned>(value: Value) -> Result<T, ProcessError> {
    serde_json::from_value(value).map_err(|_| ProcessError::invalid("Invalid exact process action parameters."))
}

fn validate_identity(pid: u32, ticks: &str) -> Result<u64, ProcessError> {
    if pid <= 4 || ticks.is_empty() || ticks.len() > 20 || !ticks.bytes().all(|b| b.is_ascii_digit()) {
        return Err(ProcessError::invalid("Expected a live process PID greater than 4 and exact decimal creationTicks."));
    }
    ticks.parse::<u64>().ok().filter(|&t| t != 0)
        .ok_or_else(|| ProcessError::invalid("Invalid full-resolution creationTicks."))
}

fn encode<T: serde::Serialize>(value: T) -> Result<Value, ProcessError> {
    serde_json::to_value(value).map_err(|_| ProcessError::native("Unable to serialize process action result."))
}

pub fn execute(method: &str, params: Value, monitor: &Monitor) -> Result<Value, ProcessError> {
    match method {
        "terminateProcess" => {
            let i: Identity = parse(params)?;
            validate_identity(i.pid, &i.creation_ticks)?;
            monitor.terminate_exact(i.pid, &i.creation_ticks).map_err(ProcessError::native)?;
            Ok(json!({"pid":i.pid,"creationTicks":i.creation_ticks,"state":"termination_requested","confirmedExited":false}))
        }
        "getProcessPriority" => {
            let i: Identity = parse(params)?;
            let ticks = validate_identity(i.pid, &i.creation_ticks)?;
            let started_at = (ticks / 10_000_000).saturating_sub(11_644_473_600);
            let result = crate::process_actions::read(i.pid, started_at).map_err(ProcessError::native)?;
            if result.creation_ticks != i.creation_ticks {
                return Err(ProcessError {code:"STALE_IDENTITY",message:"Process creation identity changed; rediscover the process.".into()});
            }
            encode(result)
        }
        "setProcessPriority" => {
            let i: Priority = parse(params)?;
            validate_identity(i.pid, &i.creation_ticks)?;
            crate::process_actions::set(i.pid, &i.creation_ticks, &i.expected_class, &i.next_class).map_err(ProcessError::native)?;
            Ok(json!({"pid":i.pid,"creationTicks":i.creation_ticks,"priorityClass":i.next_class,"state":"applied"}))
        }
        "getProcessAffinity" => {
            let i: Identity = parse(params)?;
            validate_identity(i.pid, &i.creation_ticks)?;
            encode(crate::process_affinity::read(i.pid, &i.creation_ticks).map_err(ProcessError::native)?)
        }
        "setProcessAffinity" => {
            let i: Affinity = parse(params)?;
            validate_identity(i.pid, &i.creation_ticks)?;
            encode(crate::process_affinity::set(i.pid, &i.creation_ticks, &i.expected_mask, &i.next_mask).map_err(ProcessError::native)?)
        }
        "getProcessEfficiencyMode" => {
            let i: Identity = parse(params)?;
            validate_identity(i.pid, &i.creation_ticks)?;
            let _permit = crate::EFFICIENCY_MODE_PERMIT.try_acquire().map_err(|_| ProcessError {code:"SOURCE_BUSY",message:"Efficiency mode is busy; inspect again.".into()})?;
            encode(crate::process_efficiency_mode::read(i.pid, &i.creation_ticks).map_err(ProcessError::native)?)
        }
        "setProcessEfficiencyMode" => {
            let i: Efficiency = parse(params)?;
            validate_identity(i.pid, &i.creation_ticks)?;
            let _permit = crate::EFFICIENCY_MODE_PERMIT.try_acquire().map_err(|_| ProcessError {code:"SOURCE_BUSY",message:"Efficiency mode is busy; inspect again.".into()})?;
            encode(crate::process_efficiency_mode::set(
                i.pid,&i.creation_ticks,&i.expected_priority_class,i.expected_control_mask,i.expected_state_mask,
                &i.target_priority_class,i.target_control_mask,i.target_state_mask
            ).map_err(ProcessError::native)?)
        }
        _ => Err(ProcessError {code:"UNKNOWN_METHOD",message:"Unknown process action.".into()}),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn identities_are_exact_and_nonzero() {
        for value in ["", "0", "-1", "+1", "18446744073709551616", "1e3"] {
            assert!(validate_identity(100, value).is_err());
        }
        assert!(validate_identity(4, "1234").is_err());
        assert_eq!(validate_identity(100, "133500000000000000").ok(), Some(133500000000000000));
        assert!(parse::<Identity>(json!({"pid":100,"creationTicks":133500000000000000u64})).is_err());
        assert!(parse::<Identity>(json!({"pid":100,"creationTicks":"1","extra":true})).is_err());
    }
}
