import { useEffect, useMemo, useRef, useState } from "react";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { Activity, AlertCircle, ArrowRight, Check, ChevronRight, CircleHelp, Copy, Cpu, FileJson, Link2, LockKeyhole, RefreshCw, Search, ShieldCheck, Terminal, X } from "lucide-react";
import { Button } from "./ui/button";
import { Badge } from "./ui/badge";
import { Spinner } from "./ui/workbench";
import { CompactSwitch } from "./compact-switch";
import { ScrollView } from "./scroll-view";
import { INTEGRATION_SECTIONS, type IntegrationSection as Section } from "./settings-navigation";
import type { SelectOption } from "./compact-select";
import { SettingsSelect } from "./settings-select";
import { agentMcpConfigurationReady, clientConfiguration, companionCommand, vectorIpcClientConfiguration, type Client } from "../lib/agent-mcp-config";
import "../agent-access.css";

type Connection = {
  enabled: boolean;
  pipeName: string | null;
  transport: "legacy" | "vectoripc" | null;
  sessionToken: string | null;
  readOnly: boolean;
  persistentPairingAvailable: boolean;
  vectoripcActive: boolean;
  vectoripcHealth: string | null;
  vectoripcTerminalReason: string | null;
  vectoripcAcceptSequence: number;
  mcpExecutablePath: string | null;
};
const DISABLED: Connection = {
  enabled: false, pipeName: null, transport: null, sessionToken: null,
  readOnly: true, persistentPairingAvailable: false,
  vectoripcActive: false, vectoripcHealth: null, vectoripcTerminalReason: null,
  vectoripcAcceptSequence: 0, mcpExecutablePath: null,
};

type AgentEvent = { id: number; at: number; method: string; result: string; success: boolean };
type Pending = "enable" | "disable" | "permission" | "refresh";
type ToolAccess = "Read" | "Write" | "UI";
const CLIENT_OPTIONS: readonly SelectOption<Client>[] = [
  { value: "opencode-v1", label: "OpenCode / OpenFork", description: "V1 · mcp.<name>" },
  { value: "opencode-v2", label: "OpenCode V2", description: "V2 · mcp.servers.<name>" },
  { value: "claude", label: "Claude Desktop", description: "mcpServers.<name>" },
];
const TOOLS: readonly { name: string; description: string; access: ToolAccess; group: string }[] = [
  {name:"task_status",description:"Sampler health, freshness, CPU and memory totals.",access:"Read",group:"System"},
  {name:"task_find_processes",description:"Find, filter and page live processes with exact creation identity.",access:"Read",group:"Processes"},
  {name:"task_inspect_process",description:"Inspect one process and its native resource metadata.",access:"Read",group:"Processes"},
  {name:"task_get_process_priority",description:"Read the current priority class.",access:"Read",group:"Processes"},
  {name:"task_get_process_affinity",description:"Read the process affinity and system mask.",access:"Read",group:"Processes"},
  {name:"task_get_process_efficiency_mode",description:"Read priority, EcoQoS and policy masks.",access:"Read",group:"Processes"},
  {name:"task_terminate_process",description:"Request termination of an exact process instance.",access:"Write",group:"Process management"},
  {name:"task_set_process_priority",description:"Change priority using the previously observed class.",access:"Write",group:"Process management"},
  {name:"task_set_process_affinity",description:"Change affinity using the previously observed mask.",access:"Write",group:"Process management"},
  {name:"task_set_process_efficiency_mode",description:"Apply an explicit priority and efficiency policy.",access:"Write",group:"Process management"},
  {name:"task_recent_history",description:"Read recent recorder frames and historical CPU leaders.",access:"Read",group:"System"},
  {name:"task_get_hardware",description:"Read hardware sensors and GPU telemetry.",access:"Read",group:"System"},
  {name:"task_find_ports",description:"Find listening ports and their owning processes.",access:"Read",group:"System"},
  {name:"task_get_services",description:"Read the Windows service inventory.",access:"Read",group:"System"},
  {name:"task_get_startup_entries",description:"Read startup entries and their enabled status.",access:"Read",group:"System"},
  {name:"task_open_view",description:"Request navigation to a Task workspace.",access:"UI",group:"Workspace"},
  {name:"task_focus_process",description:"Request selection of an exact process in Task.",access:"UI",group:"Workspace"},
  {name:"task_ui_status",description:"Verify whether the renderer applied a navigation request.",access:"UI",group:"Workspace"},
];
const TOOL_GROUPS = ["System", "Processes", "Process management", "Workspace"];
const REDACTED = "•••••••••••••••• (copy to include credential)";

function statusOf(connection: Connection, loaded: boolean, native: boolean, unavailable: boolean, pending: Pending | null) {
  if (!native) return { label: "Browser preview", tone: "neutral" };
  if (!loaded) return { label: "Reading agent access", tone: "neutral" };
  if (pending) return {label: pending === "enable" ? "Enabling access" : pending === "disable" ? "Disabling access" : pending === "permission" ? "Updating permissions" : "Refreshing", tone:"neutral"};
  if (unavailable) return { label: "Unavailable", tone: "error" };
  if (connection.vectoripcHealth === "failed") return {label:"Listener failed",tone:"error"};
  if (connection.vectoripcHealth === "stopping" || connection.vectoripcHealth === "stopped") return {label:"Listener stopped",tone:"warning"};
  if (connection.vectoripcHealth === "listening") return connection.vectoripcActive
    ? {label:"VectorIPC listening",tone:"success"} : {label:"VectorIPC starting",tone:"warning"};
  if (connection.enabled && connection.transport === "vectoripc")
    return {label:"VectorIPC unavailable",tone:"error"};
  return connection.enabled ? {label:"Listening",tone:"success"} : {label:"Disabled",tone:"neutral"};
}
function CodePreview({ json, vectoripc }: {json: string; vectoripc: boolean}) {
  // The input is already redacted. React text nodes keep arbitrary paths inert.
  return <pre className="task-agent-code" aria-label={vectoripc ? "VectorIPC MCP JSON configuration with redacted credential" : "MCP JSON configuration with redacted credential"}>
    <code>{json.split("\n").map((line, i) => {
      const parts = line.match(/^(\s*)("(?:[^"\\]|\\.)*")(\s*:\s*)(.*)$/);
      return <span className="task-agent-code-line" key={i}><span className="task-agent-line-number" aria-hidden="true">{i+1}</span><span>{parts ? <>{parts[1]}<span className="task-agent-json-key">{parts[2]}</span>{parts[3]}<span className="task-agent-json-value">{parts[4]}</span></> : line}</span></span>;
    })}</code>
  </pre>;
}
function SectionHeading({title, description, children}: {title: string; description: string; children?: React.ReactNode}) {
  return <header className="task-agent-page-head"><div><h2>{title}</h2><p>{description}</p></div>{children}</header>;
}
function Group({ title, children }: {title: string; children: React.ReactNode}) {
  return <section className="task-agent-group"><h3>{title}</h3><div className="task-agent-group-body">{children}</div></section>;
}
function Field({label, children}: {label: string; children: React.ReactNode}) {
  return <div className="task-agent-field"><dt>{label}</dt><dd>{children}</dd></div>;
}
function SearchBox({value,onChange,label}: {value:string;onChange:(v:string)=>void;label:string}) {
  return <div className="task-agent-search"><Search size={13} aria-hidden="true"/><input aria-label={label} placeholder={label} value={value} onChange={e=>onChange(e.target.value)}/>{value && <button type="button" aria-label="Clear search" onClick={()=>onChange("")}><X size={12}/></button>}</div>;
}

export function AgentAccessPanel({section,onSectionChange}:{section:Section;onSectionChange:(section:Section)=>void}) {
  const [connection, setConnection] = useState<Connection>(DISABLED);
  const [pending, setPending] = useState<Pending | null>(null);
  const [loaded, setLoaded] = useState(false);
  const [unavailable, setUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [activity, setActivity] = useState<AgentEvent[]>([]);
  const [activityRefreshing, setActivityRefreshing] = useState(false);
  const [activityError, setActivityError] = useState<string | null>(null);
  const [client, setClient] = useState<Client>("opencode-v1");
  const [toolQuery,setToolQuery] = useState("");
  const [toolAccess,setToolAccess] = useState<"All"|ToolAccess>("All");
  const [eventQuery,setEventQuery] = useState("");
  const [eventResult,setEventResult] = useState<"All"|"Success"|"Errors">("All");
  const native = isTauri();
  const busy = pending !== null;
  const mutation = useRef(false);
  const requestEpoch = useRef(0);
  const activityEpoch = useRef(0);
  const copyEpoch = useRef(0);
  const bodyRef = useRef<HTMLDivElement>(null);
  useEffect(()=>{bodyRef.current?.scrollTo({top:0});},[section]);

  useEffect(() => {
    if (!native) { setLoaded(true); return; }
    let active = true;
    const epoch = ++requestEpoch.current;
    void invoke<Connection>("get_agent_connection").then(value => {
      if (active && epoch === requestEpoch.current) {setConnection(value);setUnavailable(false);}
    }).catch(() => {
      if (active && epoch === requestEpoch.current) {setUnavailable(true);setError("The native agent bridge is unavailable in this build.");}
    }).finally(() => {
      if (active && epoch === requestEpoch.current) setLoaded(true);
    });
    return () => { active = false; };
  }, [native]);

  // One completion-scheduled poll, only for an active VectorIPC listener.
  useEffect(() => {
    if (!native || !connection.enabled || connection.vectoripcHealth === null || busy) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      const epoch = requestEpoch.current;
      if (!mutation.current && !document.hidden) {
        try {
          const value = await invoke<Connection>("get_agent_connection");
          if (active && epoch === requestEpoch.current && !mutation.current) {
            setConnection(value);setUnavailable(false);
          }
        } catch { if (active && epoch === requestEpoch.current) setUnavailable(true); }
      }
      if (active) timer = setTimeout(poll, 1000);
    }
    timer = setTimeout(poll, 1000);
    return () => { active = false; clearTimeout(timer); };
  }, [native, connection.enabled, connection.vectoripcHealth !== null, busy]);

  async function changeConnection(operation: Pending, action: () => Promise<Connection>) {
    if (!native || mutation.current) return;
    mutation.current = true;
    ++requestEpoch.current;
    ++copyEpoch.current;
    setPending(operation);setError(null);setCopied(false);
    try {
      const value = await action();
      setConnection(value);setUnavailable(false);
      if (!value.enabled) { ++activityEpoch.current;setActivity([]); }
    } catch (cause) {
      setError(String(cause));
      try {
        const current = await invoke<Connection>("get_agent_connection");
        setConnection(current);setUnavailable(false);
        if (!current.enabled) { ++activityEpoch.current;setActivity([]); }
      } catch { setUnavailable(true); }
    } finally {
      mutation.current = false;setLoaded(true);setPending(null);
    }
  }
  function updateAccess(enabled: boolean) {
    return changeConnection(enabled ? "enable" : "disable", () => invoke<Connection>("set_agent_connection", { enabled }));
  }
  function updateManagement(enabled: boolean) {
    if (!connection.enabled || unavailable) return;
    return changeConnection("permission", () => invoke<Connection>("set_agent_management", { enabled }));
  }
  function refreshConnection() {
    return changeConnection("refresh", () => invoke<Connection>("get_agent_connection"));
  }

  useEffect(() => {
    if (!native || section !== "activity" || !connection.enabled) return;
    const epoch = ++activityEpoch.current;
    setActivityRefreshing(true);setActivityError(null);
    void invoke<AgentEvent[]>("get_agent_activity").then(events => {
      if (epoch === activityEpoch.current) setActivity(events);
    }).catch(() => {
      if (epoch === activityEpoch.current) setActivityError("Unable to load local activity.");
    }).finally(() => {
      if (epoch === activityEpoch.current) setActivityRefreshing(false);
    });
    return () => {++activityEpoch.current;setActivityRefreshing(false);};
  }, [section, connection.enabled, native, connection.sessionToken]);

  async function refreshActivity() {
    if (activityRefreshing || !connection.enabled || !native) return;
    const epoch = ++activityEpoch.current;
    setActivityRefreshing(true);setActivityError(null);
    try {
      const events = await invoke<AgentEvent[]>("get_agent_activity");
      if (epoch === activityEpoch.current) setActivity(events);
    } catch { if (epoch === activityEpoch.current) setActivityError("Unable to refresh local activity."); }
    finally { if (epoch === activityEpoch.current) setActivityRefreshing(false); }
  }
  function selectSection(next: Section) {
    onSectionChange(next);
  }

  // Transport is a native-owned session identity, not a health inference.
  // A faulted listener must never cause the preview to fall back to a
  // legacy pipe pointing at the public VectorIPC endpoint token.
  const vectoripcMode = connection.transport === "vectoripc";
  const command = companionCommand(connection.mcpExecutablePath);
  const ready = agentMcpConfigurationReady(connection, unavailable);
  const preview = useMemo(() => JSON.stringify(vectoripcMode
    ? vectorIpcClientConfiguration(client, command, REDACTED)
    : clientConfiguration(client, command, connection.pipeName ?? "<assigned when enabled>", REDACTED),null,2),
    [vectoripcMode,client,command,connection.pipeName]);
  async function copyConfig() {
    if (!ready || busy || !connection.sessionToken) return;
    const epoch = ++copyEpoch.current;
    const config = vectoripcMode
      ? vectorIpcClientConfiguration(client, companionCommand(connection.mcpExecutablePath), connection.sessionToken)
      : connection.pipeName ? clientConfiguration(client, companionCommand(connection.mcpExecutablePath), connection.pipeName, connection.sessionToken) : null;
    if (!config) return;
    try {
      await navigator.clipboard.writeText(JSON.stringify(config,null,2));
      if (epoch === copyEpoch.current) setCopied(true);
    } catch { if (epoch === copyEpoch.current) setError("Clipboard access was denied. Copy configuration is unavailable."); }
  }
  useEffect(() => {
    if (!copied) return;
    const timeout = setTimeout(()=>setCopied(false),1800);
    return ()=>clearTimeout(timeout);
  },[copied]);
  const status = statusOf(connection,loaded,native,unavailable,pending);
  const filteredTools = useMemo(() => {
    const q = toolQuery.trim().toLowerCase();
    return TOOLS.filter(t => (toolAccess === "All" || t.access === toolAccess) &&
      (!q || (t.name+" "+t.description+" "+t.group).toLowerCase().includes(q)));
  },[toolQuery,toolAccess]);
  const filteredActivity = useMemo(() => {
    const q = eventQuery.trim().toLowerCase();
    return activity.filter(e => (eventResult === "All" || (eventResult === "Success" ? e.success : !e.success)) &&
      (!q || (e.method+" "+e.result).toLowerCase().includes(q)));
  },[activity,eventQuery,eventResult]);

  return <section className="task-agent-settings task-agent-workspace" aria-label="Integration settings">
      <div className="task-agent-toolbar"><div className="task-agent-breadcrumb"><Link2 size={14}/><span>Integrations</span><ChevronRight size={12}/><span>MCP</span><ChevronRight size={12}/><strong>{INTEGRATION_SECTIONS.find(s=>s.id===section)?.label}</strong></div>
        <div className="task-agent-toolbar-actions"><span className="task-agent-status" role="status" data-tone={status.tone}>{busy || !loaded ? <Spinner size={12}/> : <span className="task-agent-status-dot" data-tone={status.tone}/>}<span>{status.label}</span></span>
        <Button size="icon" variant="ghost" title="Refresh connection status" aria-label="Refresh connection status" disabled={!native || busy || !loaded} onClick={()=>void refreshConnection()}><RefreshCw size={14}/></Button></div>
      </div>
      <ScrollView label="Integration settings" className="task-agent-scroll" viewportClassName="task-settings-viewport" viewportRef={bodyRef}>
        <div className="task-agent-content">
          {error && <div className="task-agent-error" role="alert"><AlertCircle size={15}/><span>{error}</span><button type="button" aria-label="Dismiss error" onClick={()=>setError(null)}><X size={13}/></button></div>}
          {connection.vectoripcHealth === "failed" && <div className="task-agent-error" role="alert"><AlertCircle size={15}/><span>VectorIPC listener failed{connection.vectoripcTerminalReason ? ` (${connection.vectoripcTerminalReason})` : ""}. The agent session stays enabled; disable and re-enable access to retry. The native sampler is unaffected.</span></div>}
          {!native && <div className="task-agent-note"><CircleHelp size={14}/><span>Browser preview. Native agent controls are available in the Task desktop application.</span></div>}
          {section === "connections" && <>
            <SectionHeading title="Agent access" description="Connect local AI clients to Task's native monitoring and management tools."/>
            <Group title="Local server">
              <div className="setting-row"><div><strong>Allow local agents to connect</strong><p>Restore the listener when Task launches. Disabling access revokes the pairing.</p></div><CompactSwitch checked={connection.enabled} disabled={!native || busy || !loaded} label="Allow local MCP agents to connect" onChange={value=>void updateAccess(value)}/></div>
              <dl className="task-agent-fields">
                <Field label="Transport">{connection.enabled ? vectoripcMode ? "VectorIPC" : "Named pipe" : "Not active"} <span className="task-agent-muted">· stdio MCP</span></Field>
                <Field label="Pairing">{connection.enabled ? connection.persistentPairingAvailable ? "Persistent · same Windows account" : "Session only" : "Not paired"}</Field>
                <Field label="Access">{connection.enabled ? connection.readOnly ? "Read only" : "Read & write" : "Disabled"}{connection.enabled && <button type="button" className="task-agent-inline-link" onClick={()=>selectSection("permissions")}>Manage<ArrowRight size={12}/></button>}</Field>
              </dl>
            </Group>
            <Group title="Client configuration">
              <div className="setting-row"><div><strong>MCP client format</strong><p>Choose the configuration dialect for your agent host.</p></div><SettingsSelect value={client} options={CLIENT_OPTIONS} ariaLabel="MCP client configuration format" onChange={value=>{++copyEpoch.current;setClient(value);setCopied(false);}}/></div>
              <div className="task-agent-executable"><Terminal size={14}/><div><strong>Companion executable</strong><code title={command}>{command}</code><p>{connection.mcpExecutablePath ? "Resolved by the native bridge." : "Use an absolute executable path if it is not on PATH."}</p></div></div>
              <div className="task-agent-editor">
                <div className="task-agent-editor-head"><span><FileJson size={14}/> Configuration <span className="task-agent-muted">· JSON</span></span><Button size="sm" variant="secondary" disabled={!ready || busy} onClick={()=>void copyConfig()}>{copied ? <Check size={13}/> : <Copy size={13}/>} {copied ? "Copied" : "Copy configuration"}</Button></div>
                <CodePreview json={preview} vectoripc={vectoripcMode}/>
                <div className="task-agent-editor-footer"><LockKeyhole size={12}/><span>Credential hidden in preview. {ready ? "Copy includes the actual bearer token." : "Enable a working listener to copy a usable configuration."}</span></div>
              </div>
            </Group>
            <div className="task-agent-note"><CircleHelp size={14}/><span>Merge the configuration into your trusted local client. {connection.persistentPairingAvailable ? "The pairing survives Task restarts." : "Pairing availability is reported by Task."} Never share copied credentials in chat or logs.</span></div>
          </>}
          {section === "permissions" && <>
            <SectionHeading title="Permissions" description="Control what authenticated local MCP clients can do."/>
            <Group title="Access policy">
              <div className="setting-row"><div><strong>Read-only diagnostics</strong><p>Process data, hardware, ports, services and startup inventory.</p></div><Badge variant={connection.enabled && !unavailable ? "success" : "secondary"}>{connection.enabled && !unavailable ? "Available" : "Disabled"}</Badge></div>
              <div className="setting-row"><div><strong>Allow process management</strong><p>Terminate processes and change priority, affinity and efficiency mode without individual prompts.</p></div><CompactSwitch checked={connection.enabled && !connection.readOnly} disabled={!native || busy || !loaded || !connection.enabled || unavailable} label="Allow agent process management" onChange={value=>void updateManagement(value)}/></div>
              <div className="setting-row"><div><strong>Workspace navigation</strong><p>Open Task views and focus an exact process.</p></div><Badge variant="secondary">{connection.enabled && !unavailable ? "Available" : "Disabled"}</Badge></div>
            </Group>
            <div className="task-agent-note"><ShieldCheck size={15}/><span>Native Windows protection checks and exact process identities still apply. Service and startup changes are not included.</span></div>
            <Group title="Trust & lifecycle"><dl className="task-agent-fields">
              <Field label="Scope">Local Windows account</Field><Field label="Credential">{connection.persistentPairingAvailable ? "Persistent pairing" : connection.enabled ? "Session credential" : "Not paired"}</Field><Field label="Clients">Shared pairing</Field><Field label="Revocation"><button type="button" className="task-agent-inline-link" onClick={()=>selectSection("connections")}>Manage connection<ArrowRight size={12}/></button></Field>
            </dl></Group>
          </>}
          {section === "capabilities" && <>
            <SectionHeading title="MCP tools" description="Reference for the current Task MCP tool surface."/>
            <div className="task-agent-filterbar"><SearchBox value={toolQuery} onChange={setToolQuery} label="Search tools"/><div className="task-agent-filter" role="group" aria-label="Tool access filter">{(["All","Read","Write","UI"] as const).map(a=><button key={a} type="button" aria-pressed={toolAccess===a} onClick={()=>setToolAccess(a)}>{a}</button>)}</div></div>
            <div className="task-agent-table-meta"><span>{filteredTools.length} of {TOOLS.length} tools</span><span>{connection.enabled && !unavailable ? connection.readOnly ? "Read-only connection" : "Read & write connection" : "No active connection"}</span></div>
            <div className="task-agent-tool-table">
              {TOOL_GROUPS.map(group => {
                const items=filteredTools.filter(t=>t.group===group);
                return items.length > 0 && <section key={group}><h3>{group}</h3>{items.map(t=><div className="task-agent-tool-row" key={t.name}><div className="task-agent-tool-icon">{t.access==="Write"?<LockKeyhole size={14}/>:t.access==="UI"?<ChevronRight size={14}/>:<Cpu size={14}/>}</div><div className="task-agent-tool-text"><code>{t.name}</code><p>{t.description}</p></div><span className="task-agent-tool-access">{t.access}</span><span className="task-agent-tool-state" title={!connection.enabled || unavailable ? "No active connection" : t.access==="Write" && connection.readOnly ? "Requires process management" : "Permitted by access policy"}><span className="task-agent-status-dot" data-tone={connection.enabled&&!unavailable&&(t.access!=="Write"||!connection.readOnly)?"success":"neutral"}/></span></div>)}</section>;
              })}
              {!filteredTools.length && <div className="task-agent-empty"><Search size={20}/><strong>No matching tools</strong><p>Try a different search or access filter.</p><Button size="sm" variant="ghost" onClick={()=>{setToolQuery("");setToolAccess("All");}}>Clear filters</Button></div>}
            </div>
          </>}
          {section === "activity" && <>
            <SectionHeading title="Activity" description="Inspect the latest authenticated operations in this Task session."><Button size="sm" variant="secondary" disabled={!connection.enabled || activityRefreshing || !native} onClick={()=>void refreshActivity()}>{activityRefreshing?<Spinner size={13}/>:<RefreshCw size={13}/>} Refresh</Button></SectionHeading>
            <div className="task-agent-filterbar"><SearchBox value={eventQuery} onChange={setEventQuery} label="Search activity"/><div className="task-agent-filter" role="group" aria-label="Activity result filter">{(["All","Success","Errors"] as const).map(a=><button key={a} type="button" aria-pressed={eventResult===a} onClick={()=>setEventResult(a)}>{a}</button>)}</div></div>
            <div className="task-agent-table-meta"><span>{filteredActivity.length} of {activity.length} events</span><span>Latest 64 · session only</span></div>
            {activityError && <div className="task-agent-error" role="alert"><AlertCircle size={14}/>{activityError}</div>}
            <div className="task-agent-activity" role="table" aria-label="Recent agent operations">
              <div className="task-agent-activity-head" role="row"><span role="columnheader">Time</span><span role="columnheader">Operation</span><span role="columnheader">Result</span></div>
              {filteredActivity.map(event=><div className="task-agent-activity-row" role="row" key={event.id}><span role="cell" title={new Date(event.at).toLocaleString()}>{new Date(event.at).toLocaleTimeString()}</span><span role="cell" className="task-agent-activity-method" title={event.method}>{event.method}</span><span role="cell" className="task-agent-event-result" data-tone={event.success?"success":"error"} title={event.result}><span className="task-agent-status-dot" data-tone={event.success?"success":"error"}/>{event.result}</span></div>)}
            </div>
            {!filteredActivity.length && <div className="task-agent-empty">{activityRefreshing?<Spinner size={20}/>:<Activity size={20}/>}<strong>{activityRefreshing?"Loading activity":activity.length?"No matching events":connection.enabled?"No recorded operations":"Agent access is disabled"}</strong><p>{activity.length?"Change the search or result filter.":connection.enabled?"Authenticated operations appear here after a client calls Task.":"Enable the local server to record agent activity."}</p>{!connection.enabled&&<Button size="sm" variant="ghost" onClick={()=>selectSection("connections")}>Open connection<ArrowRight size={12}/></Button>}</div>}
            <div className="task-agent-note"><LockKeyhole size={14}/><span>Activity is cleared when Task exits or access is disabled. Credentials and request parameters are not recorded; clients share one pairing.</span></div>
          </>}
        </div>
      </ScrollView>
    </section>;
}
