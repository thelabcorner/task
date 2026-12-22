import { lazy, memo, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useWorkspacePreference } from "../lib/workspace-preferences";
import { invoke } from "@tauri-apps/api/core";
import { AlertCircle, ArrowDown, ArrowUp, Blocks, Cog, Copy, ExternalLink, FileCode2, Fingerprint, Globe2, ListTree } from "lucide-react";
import type { ListeningPort } from "../hooks/use-port-monitor";
import { portsForProcess,htmlPortsForProcess } from "../lib/port-association";
import { nativeRuntime } from "../hooks/use-monitor";
import { bytes, processKey, type ProcessRow } from "../lib/processes";
import { cn } from "../lib/utils";
import { ScrollView } from "./scroll-view";
import { BusyLabel, EmptyRow, IconButton, SearchField, SkeletonRows } from "./ui/workbench";

const ProcessImageDetails = lazy(() => import("./process-provenance")
  .then(module => ({ default: module.ProcessImageDetails })));
const ProcessReputation = lazy(() => import("./process-provenance")
  .then(module => ({ default: module.ProcessReputation })));

const INSPECTOR_TABS = [
  ["overview", "Overview", ListTree], ["threads", "Threads", Cog],
  ["modules", "DLLs", Blocks], ["ports", "Ports", Globe2],
  ["image", "Image", FileCode2], ["reputation", "VirusTotal", Fingerprint],
] as const;

export type ThreadInfo = { id: number; basePriority: number };
export type ModuleInfo = { name: string; path: string; sizeBytes: number; baseAddress: string };
export type Diagnostics = {
  pid: number; creationTicks: string;
  handleCount: number | null;
  priorityClass: number | null;
  threads: ThreadInfo[];
  modules: ModuleInfo[];
  threadEnumerationAvailable: boolean;
  moduleEnumerationAvailable: boolean;
  threadsTruncated: boolean;
  modulesTruncated: boolean;
};

/** What the Overview needs from the on-demand native diagnostics query. */
export type OverviewContext = {
  /** Identity-checked diagnostics for the selected process; null until loaded. */
  diagnostics: Diagnostics | null;
  loading: boolean;
  error: string | null;
  /** Ports owned by this exact process generation. */
  ownedPorts: readonly ListeningPort[];
  /** HTML-classified subset of `ownedPorts`. */
  htmlPorts: readonly ListeningPort[];
  openPortsTab: () => void;
};

type ThreadSort = { key: "id" | "priority"; dir: "asc" | "desc" } | null;
type ModuleSort = { key: "name" | "size"; dir: "asc" | "desc" } | null;
const NO_THREADS: readonly ThreadInfo[] = [];
const NO_MODULES: readonly ModuleInfo[] = [];

/** Native diagnostics stay stable across 1Hz process sampler updates.
 * Keep large thread/module collections out of their reconciliation path. */
const ThreadRows = memo(function ThreadRows({ rows }: { rows: readonly ThreadInfo[] }) {
  return <>{rows.map(thread => <div key={thread.id} role="row" className="wb-table-row inspector-thread-row">
    <span role="cell" className="wb-num">{thread.id}</span>
    <span role="cell" className="is-num">{thread.basePriority}</span>
  </div>)}</>;
});

const moduleDirectory = (path: string, name: string) => {
  const cut = Math.max(path.lastIndexOf("\\"), path.lastIndexOf("/"));
  return cut > 0 ? path.slice(0, cut + 1) : path.endsWith(name) ? path.slice(0, path.length - name.length) : "";
};
const ModuleRows = memo(function ModuleRows({ rows, onCopy }: {
  rows: readonly ModuleInfo[]; onCopy: (value: string) => void;
}) {
  return <>{rows.map(module => <div key={module.baseAddress} role="row"
    className="wb-table-row inspector-mod-row"
    title={module.path + "\n" + module.baseAddress}>
    <span role="cell" className="inspector-mod-name">
      <span className="inspector-mod-base">{module.name}</span>
      <span className="inspector-mod-dir wb-mono">{moduleDirectory(module.path, module.name)}</span>
    </span>
    <span role="cell" className="is-num">{bytes(module.sizeBytes)}</span>
    <span role="cell" className="inspector-row-action">
      <IconButton size="sm" label={"Copy path of " + module.name}
        onClick={() => onCopy(module.path)}><Copy aria-hidden="true"/></IconButton>
    </span>
  </div>)}</>;
});

function SortHead<K extends string>({ label, sortKey, sort, onSort, numeric }: {
  label: string; sortKey: K; sort: { key: K; dir: "asc" | "desc" } | null;
  onSort: (key: K) => void; numeric?: boolean;
}) {
  const active = sort?.key === sortKey ? sort.dir : null;
  return <span role="columnheader" className={cn(numeric && "is-num")}
    aria-sort={active === "asc" ? "ascending" : active === "desc" ? "descending" : "none"}>
    <button type="button" className="wb-sort" onClick={() => onSort(sortKey)}
      title={"Sort by " + label.toLowerCase()}>
      {label}
      {active === "asc" ? <ArrowUp aria-hidden="true"/> : active === "desc" ? <ArrowDown aria-hidden="true"/> : null}
    </button>
  </span>;
}

/** asc -> desc -> unsorted, so the native order is always one click away. */
function nextSort<K extends string>(current: { key: K; dir: "asc" | "desc" } | null, key: K,
  firstDir: "asc" | "desc"): { key: K; dir: "asc" | "desc" } | null {
  if (current?.key !== key) return { key, dir: firstDir };
  if (current.dir === firstDir) return { key, dir: firstDir === "asc" ? "desc" : "asc" };
  return null;
}

function FilterBar({ suggestions, value, onChange, label, placeholder, count }: {
  suggestions: import("../lib/search-suggestions").Source;
  value: string; onChange: (value: string) => void; label: string; placeholder: string; count: string;
}) {
  return <div className="inspector-filterbar">
    <SearchField suggestions={suggestions} value={value} onChange={onChange} label={label} placeholder={placeholder}/>
    <span className="wb-count" aria-live="polite">{count}</span>
  </div>;
}

/**
 * Native diagnostics are queried for the selected process only.
 * They never hold up the CPU/memory sampler or a virtualized process row.
 */
export function ProcessInspectorTabs({ row, children, ports = [], onOpenHtmlPort, onCopy }: {
  row: ProcessRow; children: (context: OverviewContext) => ReactNode; ports?: readonly ListeningPort[];
  onOpenHtmlPort?:(port:ListeningPort)=>void;
  onCopy?: (value: string) => void;
}) {
  const [tab, setTab] = useWorkspacePreference("inspectorTab");
  const identity = processKey(row);
  const [details, setDetails] = useState<{ identity: string; value: Diagnostics } | null>(null);
  const [error, setError] = useState<{ identity: string; value: string } | null>(null);
  const [loading, setLoading] = useState(nativeRuntime);
  const [threadFilter, setThreadFilter] = useState("");
  const [moduleFilter, setModuleFilter] = useState("");
  const [threadSort, setThreadSort] = useState<ThreadSort>(null);
  const [moduleSort, setModuleSort] = useState<ModuleSort>(null);
  const detailViewport = useRef<HTMLDivElement>(null);
  const tabsRef = useRef<HTMLDivElement>(null);
  const selectTab = (next: typeof tab) => {
    setTab(next);
    if (detailViewport.current) detailViewport.current.scrollTop = 0;
  };

  useEffect(() => {
    if (detailViewport.current) detailViewport.current.scrollTop = 0;
    setDetails(null);
    setError(null);
    setThreadFilter(""); setModuleFilter("");
    if (!nativeRuntime) { setLoading(false); return; }
    let live = true;
    setLoading(true);
    void invoke<Diagnostics>("get_process_diagnostics", {
      pid: row.pid, startedAt: row.startedAt, creationTicks: row.creationTicks ?? null,
    })
      .then(result => {
        if (!live) return;
        if (row.creationTicks && result?.creationTicks !== row.creationTicks)
          throw new Error("Process diagnostics identity changed; refresh selection.");
        setDetails({ identity, value: result });
      })
      .catch(cause => { if (live) setError({ identity, value: String(cause) }); })
      .finally(() => { if (live) setLoading(false); });
    return () => { live = false; };
  }, [row.pid, row.startedAt, row.creationTicks]);

  const valid = details?.identity === identity ? details.value : null;
  const visibleError = error?.identity === identity ? error.value : null;
  const ownedPorts = useMemo(() => portsForProcess(ports, row),
    [ports, row.pid, row.startedAt]);
  const htmlPorts = useMemo(() => htmlPortsForProcess(ownedPorts,row),
    [ownedPorts,row.pid,row.startedAt]);

  const threads = valid?.threads ?? NO_THREADS;
  const shownThreads = useMemo(() => {
    const needle = threadFilter.trim();
    let list = needle ? threads.filter(thread => String(thread.id).includes(needle)
      || String(thread.basePriority) === needle) : threads;
    if (threadSort) {
      const sign = threadSort.dir === "asc" ? 1 : -1;
      list = [...list].sort((a, b) => sign * (threadSort.key === "id"
        ? a.id - b.id : a.basePriority - b.basePriority || a.id - b.id));
    }
    return list;
  }, [threads, threadFilter, threadSort]);
  const modules = valid?.modules ?? NO_MODULES;
  const shownModules = useMemo(() => {
    const needle = moduleFilter.trim().toLocaleLowerCase();
    let list = needle ? modules.filter(module => module.name.toLocaleLowerCase().includes(needle)
      || module.path.toLocaleLowerCase().includes(needle)) : modules;
    if (moduleSort) {
      const sign = moduleSort.dir === "asc" ? 1 : -1;
      list = [...list].sort((a, b) => sign * (moduleSort.key === "name"
        ? a.name.localeCompare(b.name) : a.sizeBytes - b.sizeBytes || a.name.localeCompare(b.name)));
    }
    return list;
  }, [modules, moduleFilter, moduleSort]);
  const copy = onCopy ?? ((value: string) => { void navigator.clipboard?.writeText(value); });

  const threadCount = valid?.threadEnumerationAvailable
    ? valid.threads.length.toLocaleString() + (valid.threadsTruncated ? "+" : "")
    : row.threadCount != null ? row.threadCount.toLocaleString() : null;
  const moduleCount = valid?.moduleEnumerationAvailable
    ? valid.modules.length.toLocaleString() + (valid.modulesTruncated ? "+" : "") : null;
  const counts: Partial<Record<typeof tab, string | null>> = {
    threads: threadCount, modules: moduleCount, ports: ownedPorts.length > 0 ? String(ownedPorts.length) : null,
  };

  return <>
    <div className="inspector-tabs" ref={tabsRef} role="tablist" aria-orientation="horizontal"
      aria-label="Process inspection panels"
      onKeyDown={event => {
        const index = INSPECTOR_TABS.findIndex(([key]) => key === tab);
        const nextIndex = event.key === "Home" ? 0
          : event.key === "End" ? INSPECTOR_TABS.length - 1
          : event.key === "ArrowRight" ? (index + 1) % INSPECTOR_TABS.length
          : event.key === "ArrowLeft" ? (index - 1 + INSPECTOR_TABS.length) % INSPECTOR_TABS.length
          : -1;
        if (nextIndex < 0 || event.altKey || event.ctrlKey || event.metaKey) return;
        event.preventDefault();
        event.stopPropagation();
        const next = INSPECTOR_TABS[nextIndex][0];
        selectTab(next);
        tabsRef.current?.querySelector<HTMLButtonElement>('[data-inspector-tab="' + next + '"]')
          ?.focus({preventScroll: true});
      }}>
      {INSPECTOR_TABS
        .map(([key, label, Icon]) => {
          const count = counts[key];
          return (
          <button type="button" key={key} role="tab" aria-selected={tab === key}
            aria-controls="process-inspector-panel" id={"process-inspector-tab-" + key}
            data-inspector-tab={key} tabIndex={tab === key ? 0 : -1}
            className={cn("inspector-tab", tab === key && "active")}
            onClick={() => selectTab(key)} title={count ? label + " (" + count + ")" : label}>
            <Icon size={13} strokeWidth={1.7} aria-hidden="true"/>
            <span className="inspector-tab-text">{label}
              {count != null && <span className="inspector-tab-count"> {count}</span>}</span>
          </button>
          );
        })}
    </div>
    <ScrollView className="inspector-detail-scroll" viewportClassName="inspector-detail-viewport"
      viewportRef={detailViewport} label="Scroll process inspection details" viewportTabIndex={0}>
    <div className="inspector-tab-content" id="process-inspector-panel" role="tabpanel"
      aria-labelledby={"process-inspector-tab-" + tab}>
    {tab === "overview" && children({
      diagnostics: valid, loading, error: visibleError, ownedPorts, htmlPorts,
      openPortsTab: () => selectTab("ports"),
    })}
    {tab === "threads" && <div className="inspector-data-view">
      {valid?.threadEnumerationAvailable && <FilterBar value={threadFilter} onChange={setThreadFilter}
        suggestions={offer => shownThreads.forEach(t => offer(t.id, "Thread", "Priority " + t.basePriority))}
        label="Filter threads" placeholder="Filter by thread ID"
        count={threadFilter.trim() ? shownThreads.length.toLocaleString() + " of " + threads.length.toLocaleString()
          : threads.length.toLocaleString() + (valid.threadsTruncated ? "+ displayed" : "")}/>}
      {loading && !valid?.threadEnumerationAvailable && <SkeletonRows rows={6} columns="minmax(0,1fr) 72px" label="Reading threads"/>}
      {valid?.threadEnumerationAvailable && <div className="wb-table" role="table" aria-label="Process threads"
        style={{ "--wb-cols": "minmax(0,1fr) 72px" } as React.CSSProperties}>
        <div className="wb-table-head" role="row">
          <SortHead label="Thread" sortKey="id" sort={threadSort}
            onSort={key => setThreadSort(current => nextSort(current, key, "asc"))}/>
          <SortHead label="Priority" sortKey="priority" sort={threadSort} numeric
            onSort={key => setThreadSort(current => nextSort(current, key, "desc"))}/>
        </div>
        <ThreadRows rows={shownThreads}/>
        {shownThreads.length === 0 && <EmptyRow>No threads match “{threadFilter.trim()}”</EmptyRow>}
      </div>}
      {!loading && !valid?.threadEnumerationAvailable && <p className="inspector-data-notice">{visibleError || "Windows did not expose a thread snapshot for this process."}</p>}
    </div>}
    {tab === "modules" && <div className="inspector-data-view">
      {valid?.moduleEnumerationAvailable && <FilterBar value={moduleFilter} onChange={setModuleFilter}
        suggestions={offer => shownModules.forEach(m => { offer(m.name, "Module"); offer(m.path, "Path"); })}
        label="Filter modules" placeholder="Filter by name or path"
        count={moduleFilter.trim() ? shownModules.length.toLocaleString() + " of " + modules.length.toLocaleString()
          : modules.length.toLocaleString() + (valid.modulesTruncated ? "+ displayed" : "")}/>}
      {loading && !valid?.moduleEnumerationAvailable && <SkeletonRows rows={6} columns="minmax(0,1fr) 64px 22px" label="Reading loaded modules"/>}
      {valid?.moduleEnumerationAvailable && <div className="wb-table" role="table" aria-label="Loaded modules"
        style={{ "--wb-cols": "minmax(0,1fr) 64px 22px" } as React.CSSProperties}>
        <div className="wb-table-head" role="row">
          <SortHead label="Module" sortKey="name" sort={moduleSort}
            onSort={key => setModuleSort(current => nextSort(current, key, "asc"))}/>
          <SortHead label="Size" sortKey="size" sort={moduleSort} numeric
            onSort={key => setModuleSort(current => nextSort(current, key, "desc"))}/>
          <span role="columnheader" className="wb-sr">Copy</span>
        </div>
        <ModuleRows rows={shownModules} onCopy={copy}/>
        {shownModules.length === 0 && <EmptyRow>No modules match “{moduleFilter.trim()}”</EmptyRow>}
      </div>}
      {!loading && !valid?.moduleEnumerationAvailable && <p className="inspector-data-notice">{visibleError || "Windows denied module enumeration for this process."}</p>}
    </div>}
    {tab === "ports" && <div className="inspector-data-view">
      {ownedPorts.length > 0 && <div className="wb-table" role="table" aria-label="Listening TCP ports"
        style={{ "--wb-cols": "minmax(0,1fr) 52px 24px" } as React.CSSProperties}>
        <div className="wb-table-head" role="row">
          <span role="columnheader">Listener</span><span role="columnheader">Protocol</span>
          <span role="columnheader" className="wb-sr">Open</span>
        </div>
        {ownedPorts.map(port => <div className="wb-table-row inspector-listener-row"
          role="row" key={port.port}
          title={port.bindings.join(", ") + (port.http?.title ? " · " + port.http.title : "")}>
          <span role="cell" className="inspector-listener-label">
            <span className="wb-num">:{port.port}</span>
            {port.http?.title && <small title={port.http.title}>{port.http.title}</small>}
          </span>
          <span role="cell" className={port.http?.state==="html"?"inspector-listener-html":undefined}>
            {port.http?.state === "html" ? "HTML" : port.http?.state === "http" ? "HTTP" : "—"}</span>
          <span role="cell" className="inspector-row-action">
          {port.http?.state==="html"&&port.http.url&&onOpenHtmlPort?
            <IconButton size="sm" label={"Open local website on port "+port.port}
              title={"Open "+port.http.url+" in default browser"}
              onClick={()=>onOpenHtmlPort(port)}>
              <ExternalLink aria-hidden="true"/></IconButton>:<span className="inspector-listener-na">—</span>}
          </span>
        </div>)}
      </div>}
      {ownedPorts.length === 0 && <p className="inspector-data-notice">No verified listening ports. This view does not include outgoing connections, UDP, or WSL/container ports.</p>}
      {ownedPorts.length > 0 && <p className="inspector-data-notice">Owner matched by PID and Windows creation time. Listening TCP only.</p>}
    </div>}
    {tab === "image" && <Suspense fallback={<BusyLabel reveal>Opening image inspector</BusyLabel>}>
      <ProcessImageDetails row={row} onCopy={copy}/>
    </Suspense>}
    {tab === "reputation" && <Suspense fallback={<BusyLabel reveal>Opening reputation inspector</BusyLabel>}>
      <ProcessReputation row={row} onCopy={copy}/>
    </Suspense>}
    </div>
    </ScrollView>
  </>;
}

/** Re-exported so the Overview shares the exact same error presentation. */
export function DiagnosticsAlert({ message }: { message: string }) {
  return <div className="wb-alert" role="alert"><AlertCircle aria-hidden="true"/><span>{message}</span></div>;
}
