//! Bounded read projections of Task's existing diagnostic providers.
//! No additional sampler, shell execution, external lookup or startup/service mutation.
use serde::Deserialize;
use serde_json::{Value, json};
use crate::system_inventory::InventoryEntries;

pub const METHODS: &[&str] = &["findPorts", "getHardware", "getServices", "getStartupEntries"];
pub fn method_name(method: &str) -> Option<&'static str> {
    METHODS.iter().copied().find(|known| *known == method)
}
pub fn needs_blocking(method: &str) -> bool {
    matches!(method, "getServices" | "getStartupEntries")
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
struct Query {
    #[serde(default)]
    query: String,
    #[serde(default)]
    offset: usize,
    limit: Option<usize>,
}

impl Query {
    fn parse(params: Value) -> Result<Self, String> {
        let mut value: Self = serde_json::from_value(params).map_err(|_| "Invalid diagnostic query")?;
        if value.query.len() > 128 || value.offset > 20_000 || !(1..=50).contains(&value.limit.unwrap_or(25)) {
            return Err("Query must be at most 128 bytes, offset at most 20000, and limit 1–50".into());
        }
        value.query = value.query.to_lowercase();
        Ok(value)
    }
    fn matches(&self, fields: &[&str]) -> bool {
        self.query.is_empty() || fields.iter().any(|f| f.to_lowercase().contains(&self.query))
    }
    fn page<T>(&self, rows: impl IntoIterator<Item=T>, project: impl Fn(T)->Value) -> Value {
        let limit = self.limit.unwrap_or(25);
        let mut selected = Vec::with_capacity(limit);
        let mut total = 0usize;
        for row in rows {
            if total >= self.offset && selected.len() < limit {
                selected.push(project(row));
            }
            total += 1;
        }
        let next = self.offset.saturating_add(selected.len());
        json!({"totalMatches":total,"returned":selected.len(),"rows":selected,
            "nextOffset": if next < total && next > self.offset { Some(next) } else { None }})
    }
}

fn short(value: &str) -> String { value.chars().take(128).collect() }

pub fn execute(method: &str, params: Value, app: Option<&crate::agent_bridge::UiHandle>) -> Result<Value, (&'static str,String,bool)> {
    let query = Query::parse(params).map_err(|e| ("INVALID_PARAMETERS", e, false))?;
    match method {
        "getServices" | "getStartupEntries" => {
            let kind = if method == "getServices" { "services" } else { "startup" };
            let snapshot = crate::system_inventory::collect_for_agent(kind)
                .map_err(|e| ("SOURCE_BUSY",e,true))?;
            let page = match &snapshot.entries {
                InventoryEntries::Services(rows) => query.page(rows.iter().filter(|r|
                    query.matches(&[&r.name,&r.display_name,&r.state,&r.start_mode])), |r| json!({
                    "name":short(&r.name),"displayName":short(&r.display_name),"state":short(&r.state),
                    "startMode":short(&r.start_mode),"processId":r.process_id
                })),
                InventoryEntries::Startup(rows) => query.page(rows.iter().filter(|r|
                    query.matches(&[&r.name,&r.source_kind])), |r| json!({
                    "name":short(&r.name),"sourceKind":short(&r.source_kind),"enabled":r.enabled,
                    "statusKnown":r.status_known
                })),
            };
            Ok(json!({"source":kind,"capturedAt":snapshot.captured_at,"status":snapshot.status,
                "partial":snapshot.truncated || snapshot.message.is_some(),"page":page}))
        }
        _ => desktop(method, &query, app)
    }
}

#[cfg(not(test))]
fn desktop(method: &str, query: &Query, app: Option<&crate::agent_bridge::UiHandle>) -> Result<Value, (&'static str,String,bool)> {
    use tauri::Manager;
    let unavailable = || ("SOURCE_UNAVAILABLE", "Task desktop diagnostic provider is unavailable.".into(), true);
    let app = app.ok_or_else(unavailable)?;
    if method == "findPorts" {
        let source = app.try_state::<crate::portgarden::PortMonitor>().ok_or_else(unavailable)?;
        let snapshot = source.since(0).map_err(|e| ("SOURCE_BUSY",e,true))?
            .ok_or(("NOT_READY","The existing Port Garden census has not published a snapshot yet.".into(),true))?;
        let page = query.page(snapshot.entries.iter().filter(|r| {
            query.matches(&[&r.pid.to_string(), &r.port.to_string()]) ||
                r.bindings.iter().any(|b| query.matches(&[b]))
        }), |r| json!({
            "pid":r.pid,"port":r.port,"startedAt":r.started_at,
            "bindings":r.bindings.iter().take(8).map(|s| s.chars().take(48).collect::<String>()).collect::<Vec<_>>(),
            "bindingCount":r.bindings.len(),
            "httpState":r.http.as_ref().map(|h| short(&h.state))
        }));
        return Ok(json!({"source":"Windows IP Helper","sequence":snapshot.sequence,
            "capturedAt":snapshot.captured_at,"partial":snapshot.error.is_some(),"page":page}));
    }
    if method == "getHardware" {
        let hardware = app.try_state::<crate::hardware_sensors::HardwareMonitor>()
            .and_then(|monitor| monitor.since(0).ok().flatten());
        let nvidia = app.try_state::<crate::nvidia_nvml::NvidiaMonitor>()
            .and_then(|monitor| monitor.since(0).ok().flatten());
        if hardware.is_none() && nvidia.is_none() { return Err(unavailable()); }
        let sensors = hardware.as_ref().map(|snapshot| {
            query.page(snapshot.sensors.iter().filter(|s| query.matches(&[&s.name,&s.parent,&s.kind])), |s| json!({
                "name":short(&s.name),"parent":short(&s.parent),"kind":short(&s.kind),"unit":s.unit,"value":s.value
            }))
        });
        let gpu = nvidia.as_ref().map(|snapshot| {
            query.page(snapshot.devices.iter().filter(|g| query.matches(&[&g.name])), |g| json!({
                "index":g.index,"name":short(&g.name),"temperatureCelsius":g.temperature_celsius,
                "utilizationPercent":g.utilization_percent,"memoryUsedBytes":g.memory_used_bytes,
                "memoryTotalBytes":g.memory_total_bytes,"fanPercent":g.fan_percent,"powerWatts":g.power_watts,
                "graphicsClockMhz":g.graphics_clock_mhz,"memoryClockMhz":g.memory_clock_mhz
            }))
        });
        return Ok(json!({
            "sensors":hardware.as_ref().map(|s| json!({"source":s.source,"capturedAt":s.captured_at,"sequence":s.sequence,"status":s.status,"page":sensors})),
            "nvidia":nvidia.as_ref().map(|s| json!({"source":s.source,"capturedAt":s.captured_at,"sequence":s.sequence,"status":s.status,"page":gpu}))
        }));
    }
    Err(("UNKNOWN_METHOD", "Unknown diagnostic operation".into(), false))
}

#[cfg(test)]
fn desktop(_: &str, _: &Query, _: Option<&crate::agent_bridge::UiHandle>) -> Result<Value, (&'static str,String,bool)> {
    Err(("SOURCE_UNAVAILABLE", "Desktop diagnostic provider not attached to this headless fixture.".into(), true))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn diagnostic_pages_are_bounded_and_preserve_total() {
        let query = Query::parse(json!({"offset":10,"limit":5})).unwrap();
        let page = query.page(0..100, |v| json!(v));
        assert_eq!(page["totalMatches"], 100);
        assert_eq!(page["returned"], 5);
        assert_eq!(page["nextOffset"], 15);
        assert_eq!(page["rows"], json!([10,11,12,13,14]));
        assert!(Query::parse(json!({"limit":51})).is_err());
        assert!(Query::parse(json!({"offset":20001})).is_err());
        assert!(Query::parse(json!({"extra":true})).is_err());
    }
}
