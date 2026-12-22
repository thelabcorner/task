import { lazy, Suspense, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import {
  Activity, ArrowUpDown, CircleAlert, CircleHelp, GitBranch, Globe2, HelpCircle, HardDrive, History,
  SquareActivity, LayoutDashboard, LayoutList,
   Moon, Palette, PanelBottom, PanelRightClose, Pause,
   PanelRightOpen, Plus, RefreshCw, Settings2, ShieldAlert,
   Square, Sun, TerminalSquare, Thermometer, X, Rocket, ServerCog, Crosshair,
} from "lucide-react";
import { Button } from "./components/ui/button";
import { Chip, DotList, IconButton, Kbd, PaneFooter, PaneHeader, SearchField, SurfaceLoading, ToolbarSeparator, WarmingLabel } from "./components/ui/workbench";
import { Badge } from "./components/ui/badge";
import { ProcessTable } from "./components/process-table";
import { ProcessColumnPicker } from "./components/process-column-picker";
import { ProcessInspector } from "./components/process-inspector";
import { DiagnosticDrawer } from "./components/diagnostic-drawer";
import { usePortMonitor,type ListeningPort } from "./hooks/use-port-monitor";
import { htmlPortsForProcess } from "./lib/port-association";
import type { CommandId } from "./lib/command-registry";
import { CompactSelect, type SelectOption } from "./components/compact-select";
import { SettingsSelect } from "./components/settings-select";
import { CompactSwitch } from "./components/compact-switch";
import { GeneralSettingsWorkspace } from "./components/general-settings-workspace";
import { SettingsNavigation, type SettingsTab, type GeneralSection, type IntegrationSection } from "./components/settings-navigation";
import "./settings-workspace.css";
import { DesktopWindowControls } from "./components/desktop-window-controls";
import { clampInspectorWidth, shouldOverlayInspector } from "./lib/layout-preferences";
import { flushWorkspace, useWorkspacePreference } from "./lib/workspace-preferences";
import { ProcessContextMenu } from "./components/process-context-menu";
import {priorityLabel,type ProcessPriorityClass,type ProcessPrioritySnapshot} from "./lib/process-actions";
import {MAX_BULK_MUTATIONS,runBulkProcessAction,type BulkProcessReport,type BulkProcessProgress} from "./lib/process-bulk-actions";
import {EndProcessDialog,BulkEndProcessDialog} from "./components/end-process-dialog";
import {exactTerminationToken,quickTerminationIdentity,quickTerminationTarget,terminationGesture,QUICK_END_SHORTCUT} from "./lib/process-termination";
import { WorkspaceContextMenu, type WorkspaceAction } from "./components/workspace-context-menu";
import { useMonitor, nativeRuntime } from "./hooks/use-monitor";
import { useVisibleClock } from "./hooks/use-visible-clock";
import { isTaskSuspended, subscribeTaskActivity } from "./lib/window-activity";
import { bytes, compareRows, percent, processKey, systemCpuValue, type ProcessRow, type SortKey } from "./lib/processes";
import { recordDashSample, startDashTelemetry } from "./lib/dash-history";
import { RATE_MODES, SIZE_MODES, TEMPERATURE_MODES, setUnits, useUnits,
  type RateMode, type SizeMode, type TemperatureMode } from "./lib/unit-preferences";
import { ProcessViewIndex, type ReorderMode } from "./lib/process-view";
import { normalizeProcessColumns, PROCESS_COLUMN_PRESETS } from "./lib/process-columns";
import {nextProcessDensity,PROCESS_DENSITY_OPTIONS,type ProcessDensity} from "./lib/process-density";
import { applyProcessSelection, EMPTY_PROCESS_SELECTION, reconcileProcessSelection,
  selectAllDisplayedProcesses, singleProcessSelection, type ProcessSelectionGesture } from "./lib/process-selection";
import { includeAncestors } from "./lib/process-tree";
import {resolveProcessSubtree,treeTerminationOrder,subtreeParentKeys,type ProcessTreeMember} from "./lib/process-tree-context";
import { compileProcessQuery } from "./lib/process-query";
import { indexWindowTargets, resolveWindowTargetIndexed, revealTargetAncestry, type WindowTarget } from "./lib/window-target";
import { AutoReputationCoordinator, type AutoReputationStats, type SigcheckReport } from "./lib/reputation-batch";
import { withProcessSubtreeMetrics } from "./lib/process-subtree-totals";
import { cn } from "./lib/utils";
import { isSampleDelayed } from "./lib/sample-freshness";
import { clearRecorderProcessFocus, focusRecorderProcess,inspectRecorderProcessAt } from "./lib/flight-recorder-process-focus";
import {recorderPointForSnapshot,type ProcessRecorderInspection,
  type ProcessRecorderReturnContext} from "./lib/process-recorder-handoff";
import type {PerformanceRecorderInspection,PerformanceReturnContext} from "./lib/performance-recorder-handoff";
import {findCurrentIdentity,type RecordedProcess} from "./lib/flight-recorder-model";
import {resolveAgentProcessFocus,type AgentProcessFocusEvent} from "./lib/agent-process-focus";

// Keep forensic charts and native history UI out of the cold-start bundle.
const DashWorkspace = lazy(() => import("./components/dash-workspace")
  .then(module => ({ default: module.DashWorkspace })));
// Performance mode is a secondary tool window, not part of the rescue path.
const PerformanceWorkspace = lazy(() => import("./components/performance-workspace")
  .then(module => ({ default: module.PerformanceWorkspace })));
const FlightRecorderWorkspace = lazy(() => import("./components/flight-recorder-workspace")
  .then(module => ({ default: module.FlightRecorderWorkspace })));
const PerformanceTelemetryKeeper = lazy(() => import("./components/performance-telemetry-keeper")
  .then(module => ({ default: module.PerformanceTelemetryKeeper })));
const HardwareTelemetryKeeper = lazy(() => import("./components/hardware-telemetry-keeper")
  .then(module => ({ default: module.HardwareTelemetryKeeper })));
const NvidiaTelemetryKeeper = lazy(() => import("./components/nvidia-telemetry-keeper")
  .then(module => ({ default: module.NvidiaTelemetryKeeper })));
const HardwarePanel = lazy(() => import("./components/hardware-panel")
  .then(module => ({ default: module.HardwarePanel })));
const DevicesPanel = lazy(() => import("./components/devices-panel")
  .then(module => ({ default: module.DevicesPanel })));
const ServicesWorkspace = lazy(() => import("./components/services-workspace")
  .then(module => ({ default: module.ServicesWorkspace })));
const StartupAppsPanel = lazy(() => import("./components/startup-apps-panel")
  .then(module => ({ default: module.StartupAppsPanel })));
const ThemeCustomizer = lazy(() => import("./components/theme-customizer")
  .then(module => ({ default: module.ThemeCustomizer })));
const AgentAccessPanel = lazy(() => import("./components/agent-access-panel")
  .then(module => ({ default: module.AgentAccessPanel })));
const PortsPanel = lazy(() => import("./components/ports-panel")
  .then(module => ({ default: module.PortsPanel })));
const CommandPalette = lazy(() => import("./components/command-palette")
  .then(module => ({ default: module.CommandPalette })));
const RunTaskDialog = lazy(() => import("./components/run-task-dialog")
  .then(module => ({ default: module.RunTaskDialog })));

type View = "dash" | "processes" | "performance" | "recorder" | "ports" | "hardware" | "devices" | "startup" | "services" | "settings";
const AGENT_NAVIGABLE_VIEWS: ReadonlySet<string> = new Set<View>(
  ["dash","processes","performance","recorder","ports","hardware","devices","startup","services","settings"],
);
type AgentNavigationEvent = {requestId:number;view:View;
  focus?:{pid:number;creationTicks:string};minimumSequence?:number};
type TreeMenuContext = {members:readonly ProcessTreeMember[];visibleBranch:readonly string[];expanded:boolean};
type ContextMenu = { x: number; y: number; key: string; tree?:TreeMenuContext;
  recorded?:{row:RecordedProcess;selection:readonly RecordedProcess[]};
  dashKeys?: readonly string[];
} | null;
const ORDER_OPTIONS: readonly SelectOption<ReorderMode>[] = [
  { value: "stable", label: "Stable", description: "Keep rows still as readings change" },
  { value: "interval", label: "Every 5 seconds", description: "Periodically re-rank processes" },
  { value: "live", label: "Live sort", description: "Always rank by current values" },
];
const INTERVAL_OPTIONS: readonly SelectOption<number>[] = [
  { value: 1000, label: "1 second" }, { value: 2000, label: "2 seconds" },
  { value: 5000, label: "5 seconds" },
];
const QUERY_EXAMPLES = [
  { text: "cpu>10%", label: "CPU above 10%" },
  { text: "memory>2GiB", label: "Memory above 2 GiB" },
  { text: "name:WebStorm", label: "Name contains WebStorm" },
  { text: "read>5MB", label: "Read I/O above 5 MB/s" },
  { text: "-name:svchost", label: "Exclude svchost" },
] as const;
const TARGETING_EXPANDED: ReadonlySet<string> = new Set<string>();
const NO_WINDOW_TARGETS: ReadonlyMap<number, ProcessRow> = new Map();
const NO_ROWS: readonly ProcessRow[] = [];
const NO_PORTS: readonly ListeningPort[] = [];
type WindowHoverEvent = { target: WindowTarget | null; taskMinimized: boolean };
const isInput = (target: EventTarget | null) => target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;

function savePreference(key: string, value: string): void {
  try { localStorage.setItem(key, value); } catch { /* preferences are optional */ }
}
function FormattedTime({ unixMs }: { unixMs: number }) {
  return <span className="tabular-nums">{new Date(unixMs).toLocaleTimeString(undefined, { hour12: false })}</span>;
}
function SamplerState({ capturedAt, error, intervalMs, compact = false }: {
  capturedAt?: number; error: string | null; intervalMs: number; compact?: boolean;
}) {
  // Isolate the once-per-second freshness clock from the 20,000-row grid.
  // A missing native sample must eventually display 'delayed', even if no
  // further IPC update arrives, but that clock must not rerender App.
  const now = useVisibleClock();
  // A deliberately slower 5-second frontend poll is not a stalled sampler.
  // Freshness requires a missed polling opportunity, not merely elapsed time.
  const stale = isSampleDelayed(now, capturedAt, intervalMs);
  const status = error ? "Disconnected" : !capturedAt ? "Starting sampler"
    : !nativeRuntime ? "Preview data" : stale ? "Sample delayed" : "Live monitoring";
  if (compact) return <span title={status} className={cn("health-dot", (stale || !capturedAt) && "health-idle")} />;
  return <span className={cn("connection-state", error && "error", stale && "stale")}>
    <span className={cn("health-dot", !capturedAt && !error && "is-warming")}/>{status}
  </span>;
}
function NavItem({ active, label, icon: Icon, onClick }: {
  active: boolean; label: string;
  icon: typeof Activity; onClick: () => void;
}) {
  return (
    <button
      type="button"
      className={cn("sidebar-item", active && "active")}
      aria-label={label}
      aria-current={active ? "page" : undefined}
      onClick={onClick}
      title={label}
    >
      <Icon size={17} strokeWidth={1.8} aria-hidden="true" />
    </button>
  );
}
export default function App() {
  useEffect(() => {
    window.dispatchEvent(new Event("task-app-ready"));
    if (!nativeRuntime) return;
    let mounted = true;
    let stop: (() => void) | undefined;
    // A webview may be destroyed without a DOM pagehide event. Explicitly
    // commit the final text-edit debounce when Tauri requests native close.
    void import("@tauri-apps/api/window")
      .then(({ getCurrentWindow }) => getCurrentWindow().onCloseRequested(() => flushWorkspace()))
      .then(unlisten => { if (mounted) stop = unlisten; else unlisten(); })
      .catch(() => { /* pagehide/beforeunload remain as fallbacks */ });
    return () => { mounted = false; stop?.(); };
  }, []);
  const units = useUnits();
  const [theme, setTheme] = useWorkspacePreference("theme");
  const [settingsTab,setSettingsTab] = useState<SettingsTab>("general");
  const [generalSection,setGeneralSection] = useState<GeneralSection>("workspace");
  const [integrationSection,setIntegrationSection] = useState<IntegrationSection>("connections");
  const [view, setView] = useWorkspacePreference("view");
  const [performanceInspection,setPerformanceInspection]=useState<PerformanceRecorderInspection|null>(null);
  const [performanceReturn,setPerformanceReturn]=useState<PerformanceReturnContext|null>(null);
  const [performanceRestore,setPerformanceRestore]=useState<PerformanceReturnContext|null>(null);
  const [processInspection,setProcessInspection]=useState<ProcessRecorderInspection|null>(null);
  const [processReturn,setProcessReturn]=useState<ProcessRecorderReturnContext|null>(null);
  const [processScrollRestored,setProcessScrollRestored]=useState<number|null>(null);
  const [agentNavigationAck,setAgentNavigationAck] = useState<AgentNavigationEvent | null>(null);
  const [pendingAgentFocus,setPendingAgentFocus] = useState<AgentProcessFocusEvent|null>(null);
  const [agentFocusAck,setAgentFocusAck] = useState<{request:AgentProcessFocusEvent;key:string}|null>(null);
  const [devicesTab]=useWorkspacePreference("devicesTab");
  const [performanceResource,setPerformanceResource]=useWorkspacePreference("performanceResource");
  const [cpuSensors]=useWorkspacePreference("performanceCpuSensors");
  const beginPerformanceInspection=useCallback((request:PerformanceRecorderInspection)=>{
    setPerformanceInspection(request);setPerformanceReturn(request.returnContext);
    setPerformanceRestore(null);setView("recorder");
  },[setView]);
  const completePerformanceInspection=useCallback((requestId:number)=>{
    setPerformanceInspection(current=>current?.requestId===requestId?null:current);
  },[]);
  const restorePerformanceView=useCallback(()=>{
    if(!performanceReturn)return;
    setPerformanceRestore(performanceReturn);setPerformanceReturn(null);
    setPerformanceInspection(null);setPerformanceResource(performanceReturn.resourceId);
    setView("performance");
  },[performanceReturn,setPerformanceResource,setView]);
  const completePerformanceRestore=useCallback((requestId:number)=>{
    setPerformanceRestore(current=>current?.requestId===requestId?null:current);
  },[]);
  const completeProcessInspection=useCallback((requestId:number)=>{
    setProcessInspection(current=>current?.requestId===requestId?null:current);
    clearRecorderProcessFocus(requestId);
  },[]);
  const optionalCpuSensors=view==="performance"&&performanceResource==="cpu"&&cpuSensors;
  // The lightweight *data* worker lives across tab changes. Never preserve
  // the heavyweight charts, Canvas backing stores or resize observers.
  // Keep device histories collecting at the low off-view cadence from launch.
  // These are lightweight IPC readers, not mounted charts or Canvas surfaces.
  const [performanceVisited,setPerformanceVisited] = useState(true);
  const devicesGpu=view==="devices"&&devicesTab==="gpu";
  const [hardwareVisited,setHardwareVisited] = useState(
    view === "dash" || view === "hardware" || view==="recorder" || devicesGpu || optionalCpuSensors);
  const [nvidiaVisited,setNvidiaVisited] = useState(
    view === "dash" || view === "performance" || view==="recorder" || view === "hardware" || devicesGpu,
  );
  useEffect(()=>{
    if(view==="performance"||view==="recorder")setPerformanceVisited(true);
    if(view==="dash"||view==="hardware"||view==="recorder" || devicesGpu || optionalCpuSensors)setHardwareVisited(true);
    if(view==="dash"||view==="performance"||view==="recorder"||view==="hardware" || devicesGpu)setNvidiaVisited(true);
  },[view,devicesGpu,optionalCpuSensors]);
  const processView = view === "processes";
  const [processDensity, setProcessDensity] = useWorkspacePreference("processDensity");
  const dense = processDensity !== "wide";
  const [visibleColumns, setVisibleColumns] = useWorkspacePreference("visibleColumns");
  const [vtAutoLookup, setVtAutoLookup] = useWorkspacePreference("vtAutoLookup");
  const [vtAcceptedTerms, setVtAcceptedTerms] = useWorkspacePreference("vtAcceptedTerms");
  const [replacementStatus, setReplacementStatus] = useState<{enabled: boolean; effective: boolean; broken: boolean; details: string; canToggle:boolean; installError:string|null; oemRoute:"system"|"bridge"|null; oemError:string|null}>({enabled: false, effective: false, broken: false, details: 'Checking Windows configuration…', canToggle:false, installError:null, oemRoute:null, oemError:null});
  const [replacementBusy, setReplacementBusy] = useState(false);
  const [oemBusy,setOemBusy] = useState(false);
  const [replacementFeedback,setReplacementFeedback] = useState<{kind:"error"|"success";message:string}|null>(null);
  const replacementOperation=useRef(false);
  const replacementStatusRequest = useRef(0);
  const loadReplacementStatus = useCallback(async () => {
    if (!nativeRuntime) return;
    // Focus, toggle completion and startup can race. Only the newest request
    // may publish status; an older reply can never overwrite a newer one.
    const request = ++replacementStatusRequest.current;
    try {
      const res: any = await invoke('get_task_manager_replacement_status');
      if (request !== replacementStatusRequest.current) return;
      setReplacementStatus({
        enabled: !!res.enabled,
        effective: !!res.effective,
        broken: !!res.broken,
        details: res.details || '',
        canToggle: res.canToggle===true,
        installError: typeof res.installError==="string"?res.installError:null,
        oemRoute: res.oemRoute==="system"||res.oemRoute==="bridge"?res.oemRoute:null,
        oemError: typeof res.oemError==="string"?res.oemError:null,
      });
    } catch {
      if (request !== replacementStatusRequest.current) return;
      setReplacementStatus({enabled: false, effective: false, broken: true, details: 'Status check failed; replacement state is unknown',canToggle:false,installError:null,oemRoute:null,oemError:"Cannot verify Windows Task Manager launch eligibility."});
    }
  }, []);
  const toggleReplacement = useCallback(async (checked: boolean) => {
    if (!nativeRuntime || replacementOperation.current || !replacementStatus.canToggle) return;
    replacementOperation.current=true;
    setReplacementBusy(true);
    setReplacementFeedback(null);
    try {
      await invoke('set_task_manager_replacement_enabled', { enabled: checked });
      setReplacementFeedback({kind:"success",message:checked?"Task Manager replacement enabled and verified.":"Task Manager replacement disabled and verified."});
    } catch (e: any) {
      setReplacementFeedback({kind:"error",message:"Failed to change replacement: "+String(e?.message||e)});
    } finally {
      await loadReplacementStatus();
      replacementOperation.current=false;
      setReplacementBusy(false);
    }
  }, [replacementStatus.canToggle, loadReplacementStatus]);

  const openOemTaskManager = useCallback(async () => {
    if (!nativeRuntime || replacementOperation.current || !replacementStatus.oemRoute) return;
    replacementOperation.current=true;
    setOemBusy(true);
    setReplacementFeedback(null);
    try {
      const outcome=await invoke<{route:"system"|"bridge";pid:number|null;exitCode:number|null}>('launch_oem_task_manager');
      setReplacementFeedback({kind:"success",message:outcome.route==="system"?"Verified Windows Task Manager process started (PID "+outcome.pid+").":"OEM bridge confirmed launch and detachment of Windows Task Manager."});
    } catch (e: any) {
      setReplacementFeedback({kind:"error",message:"Failed to open Windows Task Manager: "+String(e?.message||e)});
    } finally {
      await loadReplacementStatus();
      replacementOperation.current=false;
      setOemBusy(false);
    }
  }, [replacementStatus.oemRoute,loadReplacementStatus]);
  const [processColumnOrder] = useWorkspacePreference("processColumnOrder");
  const [intervalMs, setIntervalMs] = useWorkspacePreference("intervalMs");
  const [minimizedEfficiency, setMinimizedEfficiency] = useWorkspacePreference("minimizedEfficiency");
  const [alwaysOnTop,setAlwaysOnTop] = useWorkspacePreference("alwaysOnTop");
  // Native Task Manager parity. Serialize toggles: rapid user clicks must not
  // let a delayed old window command override the latest preference.
  const alwaysOnTopQueue=useRef<Promise<void>>(Promise.resolve());
  useEffect(()=>{
    if (nativeRuntime) {
      void loadReplacementStatus();
    }
  }, [nativeRuntime, loadReplacementStatus]);

  // An external install/repair or the UAC prompt can finish while Task is in
  // the background. Re-read the verified state each time Task regains focus.
  useEffect(()=>{
    if(!nativeRuntime)return;
    let active=true;
    let stop:(()=>void)|undefined;
    void import("@tauri-apps/api/window")
      .then(({getCurrentWindow})=>getCurrentWindow().onFocusChanged(({payload})=>{
        if(payload&&active)void loadReplacementStatus();
      }))
      .then(unlisten=>{if(active)stop=unlisten;else unlisten();})
      .catch(()=>{});
    return()=>{active=false;stop?.();};
  },[nativeRuntime,loadReplacementStatus]);

  useEffect(()=>{
    if(!nativeRuntime)return;
    let active=true;
    alwaysOnTopQueue.current=alwaysOnTopQueue.current.then(async()=>{
      const {getCurrentWindow}=await import("@tauri-apps/api/window");
      await getCurrentWindow().setAlwaysOnTop(alwaysOnTop);
    }).catch(error=>{
      if(active&&alwaysOnTop){
        console.warn("Windows always-on-top permission failed",error);
        setAlwaysOnTop(false);
      }
    });
    return()=>{active=false;};
  },[alwaysOnTop,setAlwaysOnTop]);
  useEffect(()=>{
    if(nativeRuntime){
      void invoke("set_minimized_efficiency",{enabled:minimizedEfficiency}).catch(()=>{});
    }
  },[minimizedEfficiency]);
  const [query, setQuery] = useWorkspacePreference("processQuery");
  const deferredQuery = useDeferredValue(query);
  const [sortKey, setSortKey] = useWorkspacePreference("sortKey");
  const [descending, setDescending] = useWorkspacePreference("descending");
  const [treeMode, setTreeMode] = useWorkspacePreference("treeMode");
  const [collapsed, setCollapsed] = useState<ReadonlySet<string>>(() => new Set());
  const [reorderMode, setReorderMode] = useWorkspacePreference("reorderMode");
  const [queryHelpOpen, setQueryHelpOpen] = useState(false);
  const [commandOpen, setCommandOpen] = useState(false);
  const [drawerOpen, setDrawerOpen] = useWorkspacePreference("drawerOpen");
  const [orderEpoch, setOrderEpoch] = useState(0);
  const [tableInteracting, setTableInteracting] = useState(false);
  const orderIndex = useRef(new ProcessViewIndex());
  const [selection, setSelection] = useState(EMPTY_PROCESS_SELECTION);
  const selectedKey = selection.active;
  const [targetingWindow, setTargetingWindow] = useState(false);
  const targetWorkerActive = useRef(false);
  const [hoveredWindowTarget, setHoveredWindowTarget] = useState<WindowTarget | null>(null);
  const latestHover = useRef<WindowTarget | null>(null);
  const taskMinimized = useRef(false);
  const deferredWindowReveal = useRef(false);
  const [pendingWindowTarget, setPendingWindowTarget] = useState<WindowTarget | null>(null);
  const [revealSelection, setRevealSelection] = useState<{ key: string; id: number; focus?: boolean } | null>(null);
  const revealSequence = useRef(0);
  const [inspectorOpen, setInspectorOpen] = useWorkspacePreference("inspectorOpen");
  const [inspectorWidth, setInspectorWidth] = useWorkspacePreference("inspectorWidth");
  const shellRef = useRef<HTMLDivElement>(null);
  const inspectorToggleRef = useRef<HTMLButtonElement>(null);
  const [inspectorOverlay, setInspectorOverlay] = useState(() => typeof window !== "undefined"
    && shouldOverlayInspector(window.innerWidth, inspectorWidth));
  useLayoutEffect(() => {
    const shell = shellRef.current;
    if (!shell) return;
    const update = () => {
      const next = shouldOverlayInspector(shell.getBoundingClientRect().width, inspectorWidth);
      setInspectorOverlay(previous => previous === next ? previous : next);
    };
    const observer = new ResizeObserver(update);
    observer.observe(shell);
    update();
    return () => observer.disconnect();
  }, [inspectorWidth]);
  const [contextMenu, setContextMenu] = useState<ContextMenu>(null);
  const [portsFocusPid,setPortsFocusPid]=useState<number|null>(null);
  const [workspaceMenu, setWorkspaceMenu] = useState<{x:number;y:number}|null>(null);
  const [terminationIntent,setTerminationIntent]=useState<ProcessRow|null>(null);
  const confirmKey=terminationIntent?processKey(terminationIntent):null;
  const [bulkTerminateTargets,setBulkTerminateTargets] = useState<ProcessRow[]|null>(null);
  const [bulkTreeIntent,setBulkTreeIntent] = useState<{rootName:string;scope:"terminate"|"priority"}|null>(null);
  const [bulkPriorityIntent,setBulkPriorityIntent] = useState<{rows:ProcessRow[];next:ProcessPriorityClass}|null>(null);
  const [bulkBusy,setBulkBusy] = useState(false);
  const bulkMutationLock=useRef(false);
  const [bulkProgress,setBulkProgress]=useState<BulkProcessProgress|null>(null);
  const [bulkStopPending,setBulkStopPending] = useState(false);
  const bulkCancelRequested=useRef(false);
  const [bulkReport,setBulkReport] = useState<(BulkProcessReport & {title:string})|null>(null);
  const [verification,setVerification]=useState<{intent:ProcessRow;attempt:number;token:string|null;error:string|null}|null>(null);
  const [verifyAttempt,setVerifyAttempt]=useState(0);
  const [terminationError,setTerminationError]=useState<string|null>(null);
  const terminationLock=useRef(false);
  const confirmVerification=verification?.intent===terminationIntent&&verification?.attempt===verifyAttempt?verification:null;
  const confirmToken=confirmVerification?.token??null;
  const [terminating, setTerminating] = useState(false);
  const [priorityIntent,setPriorityIntent]=useState<{key:string;next:ProcessPriorityClass;observed:ProcessPrioritySnapshot}|null>(null);
  const [priorityBusy,setPriorityBusy]=useState(false);
  const priorityCancelRef=useRef<HTMLButtonElement>(null);
  const bulkCancelRef=useRef<HTMLButtonElement>(null);
  const bulkReportCloseRef=useRef<HTMLButtonElement>(null);
  const [runOpen, setRunOpen] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [vtAutoStats, setVtAutoStats] = useState<AutoReputationStats>({
    checked:0,failed:0,pending:0,running:false,stoppedReason:null,
  });
  const reputationCoordinator=useRef<AutoReputationCoordinator | null>(null);
  if(!reputationCoordinator.current){
    reputationCoordinator.current=new AutoReputationCoordinator(
      row=>invoke<SigcheckReport>("lookup_virustotal_sigcheck",{
        pid:row.pid,startedAt:row.startedAt,creationTicks:row.creationTicks,
        sigcheckPath:"",acceptedTerms:true,automatic:true,
      }),
      stats=>{
        // The native worker is stopped immediately on minimize; do not wake
        // React merely to display a hidden queue-status transition.
        if(isTaskSuspended())return;
        setVtAutoStats(previous=>
          previous.checked===stats.checked&&previous.failed===stats.failed&&
          previous.pending===stats.pending&&previous.running===stats.running&&
          previous.stoppedReason===stats.stoppedReason?previous:stats);
      },
    );
  }
  const searchRef = useRef<HTMLInputElement>(null);
  const pendingSearchFocus = useRef(false);
  const { snapshot, error, history, refresh } = useMonitor(intervalMs);
  // The Dash keeps 15 minutes of overview history from launch (cheap arrays,
  // no DOM), so its windows and activity log are full the moment it opens.
  useEffect(() => startDashTelemetry(), []);
  useEffect(() => { if (snapshot) recordDashSample(snapshot, history); }, [snapshot, history]);
  // Keep optional IPC and lazy graph modules out of the rescue path. Explicit
  // navigation still wins; a bounded fallback allows diagnostics if the
  // primary sampler is unavailable. Native recording remains independent.
  const [startupSettled, setStartupSettled] = useState(!nativeRuntime);
  useEffect(() => {
    if (startupSettled) return;
    const timer = window.setTimeout(() => setStartupSettled(true), 1500);
    return () => window.clearTimeout(timer);
  }, [startupSettled]);
  const [bridgeUiReady, setBridgeUiReady] = useState(false);
  // A painted shell with an empty/failed native sampler is not a usable Task
  // Manager. Publish readiness only after a real native snapshot exists and
  // the post-paint callbacks have run. A later sampler failure withdraws the
  // HWND marker so new IFEO launches do not reuse a degraded window.
  useEffect(() => {
    if (!nativeRuntime) return;
    if (!snapshot || error) {
      setBridgeUiReady(false);
      void invoke("notify_task_not_ready").catch(() => {});
      return;
    }

    let active = true;
    let first = 0;
    let second = 0;
    first = requestAnimationFrame(() => {
      if (!active) return;
      second = requestAnimationFrame(() => {
        if (!active) return;
        setStartupSettled(true);
        void invoke("notify_task_ready").then(() => {
          if (active) setBridgeUiReady(true);
        }).catch(cause => console.warn("Task readiness acknowledgement failed:", cause));
      });
    });
    return () => {
      active = false;
      if (first) cancelAnimationFrame(first);
      if (second) cancelAnimationFrame(second);
    };
  }, [nativeRuntime, snapshot !== null, error]);
  // The per-launch event is one-shot, but the HWND marker is a liveness
  // heartbeat. If the renderer stalls or crashes, the marker expires and the
  // bridge falls back instead of trusting an old first-paint acknowledgement.
  useEffect(() => {
    if (!nativeRuntime || !bridgeUiReady) return;
    let active = true;
    let pending = false;
    const heartbeat = window.setInterval(() => {
      if (!active || pending) return;
      pending = true;
      void invoke("notify_task_ready").catch(cause => {
        console.warn("Task readiness heartbeat failed:", cause);
        if (active) {
          setBridgeUiReady(false);
          void invoke("notify_task_not_ready").catch(() => {});
        }
      }).finally(() => { pending = false; });
    }, 5000);
    return () => {
      active = false;
      window.clearInterval(heartbeat);
    };
  }, [bridgeUiReady]);
  useEffect(() => {
    if (!nativeRuntime) return;
    return () => { void invoke("notify_task_not_ready").catch(() => {}); };
  }, []);
  const startWindowTarget = useCallback(() => {
    if (!nativeRuntime) return;
    if (targetWorkerActive.current) {
      void invoke("cancel_window_process_pick").catch(() => {});
      return;
    }
    targetWorkerActive.current = true;
    setTargetingWindow(true);
    setHoveredWindowTarget(null);
    latestHover.current = null;
    setPendingWindowTarget(null);
    const run = async () => {
      let unlisten: (() => void) | undefined;
      try {
        unlisten = await listen<WindowHoverEvent>("window-target-hover", event => {
          latestHover.current = event.payload.target;
          taskMinimized.current = event.payload.taskMinimized;
          // Avoid waking a minimized WebView for hover-only updates.
          if (!document.hidden && !taskMinimized.current) {
            setHoveredWindowTarget(previous => {
              const next = event.payload.target;
              return previous?.pid === next?.pid && previous?.creationTicks === next?.creationTicks
                ? previous : next;
            });
          }
        });
        const target = await invoke<WindowTarget>("pick_window_process");
        setPendingWindowTarget(target);
        void refresh();
      } catch (cause) {
        const message = String(cause);
        if (!message.toLowerCase().includes("cancelled")) {
          setNotice("Window targeting failed: " + message);
        }
      } finally {
        unlisten?.();
        latestHover.current = null;
        setHoveredWindowTarget(null);
        targetWorkerActive.current = false;
        setTargetingWindow(false);
      }
    };
    void run();
  }, [refresh]);
  // No additional O(n) indexing or allocation in the ordinary process sampler.
  // The index exists only while a target session is active or resolving.
  const processByPid = useMemo(() => targetingWindow || pendingWindowTarget
    ? indexWindowTargets(snapshot?.rows ?? []) : NO_WINDOW_TARGETS,
    [snapshot?.rows, targetingWindow, pendingWindowTarget]);
  const hoveredRow = useMemo(() => hoveredWindowTarget
    ? resolveWindowTargetIndexed(processByPid, hoveredWindowTarget) : null,
    [processByPid, hoveredWindowTarget]);
  const hoveredKey = hoveredRow ? processKey(hoveredRow) : null;
  useEffect(() => {
    if (!targetingWindow || !processView || !hoveredKey || document.hidden || taskMinimized.current) return;
    setRevealSelection({ key: hoveredKey, id: ++revealSequence.current, focus: false });
  }, [targetingWindow, processView, hoveredKey]);
  useEffect(() => {
    const revealAfterRestore = () => {
      if (!document.hidden && !taskMinimized.current && processView && deferredWindowReveal.current && selectedKey) {
        deferredWindowReveal.current = false;
        setRevealSelection({ key: selectedKey, id: ++revealSequence.current, focus: false });
      }
      if (!document.hidden && !taskMinimized.current && targetWorkerActive.current) {
        setHoveredWindowTarget(latestHover.current);
      }
      if (nativeRuntime && !document.hidden && taskMinimized.current) {
        void import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().isMinimized())
          .then(minimized => {
            taskMinimized.current = minimized;
            if (!minimized) {
              if (processView && deferredWindowReveal.current && selectedKey) {
                deferredWindowReveal.current = false;
                setRevealSelection({ key: selectedKey, id: ++revealSequence.current, focus: false });
              }
              if (targetWorkerActive.current) setHoveredWindowTarget(latestHover.current);
            }
          }).catch(() => {});
      }
    };
    document.addEventListener("visibilitychange", revealAfterRestore);
    window.addEventListener("focus", revealAfterRestore);
    revealAfterRestore();
    return () => {
      document.removeEventListener("visibilitychange", revealAfterRestore);
      window.removeEventListener("focus", revealAfterRestore);
    };
  }, [processView, selectedKey]);
  useEffect(() => {
    if (!pendingWindowTarget) return;
    // Newly created processes may require another sampler frame. Never
    // resolve a mismatched creation identity to a recycled PID.
    const timeout = window.setTimeout(() => {
      setPendingWindowTarget(current => {
        if (current === pendingWindowTarget) {
          setNotice("Window process " + current.pid + " is no longer in the process snapshot.");
          return null;
        }
        return current;
      });
    }, 9000);
    return () => window.clearTimeout(timeout);
  }, [pendingWindowTarget]);
  useEffect(() => () => {
    if (nativeRuntime && targetWorkerActive.current) {
      void invoke("cancel_window_process_pick").catch(() => {});
    }
  }, []);
  const { snapshot: portsSnapshot, byPid: portsByPid, error: portsError } = usePortMonitor(
    view === "ports" || (processView && (startupSettled || drawerOpen)),
  );

  const processMetricsRows = useMemo(() => {
    const sampled = snapshot?.rows;
    // Performance and other workspaces must not rebuild the
    // Processes-only sort/tree index on every native snapshot.
    if (!sampled || !processView) return [];
    // Materialize rollups only when actually displayed/sorted, and ALWAYS
    // from the unfiltered roster. Collapsing or searching must not change
    // what a parent really owns.
    return visibleColumns.includes("treeCpu") || visibleColumns.includes("treeMemory") ||
      sortKey === "treeCpu" || sortKey === "treeMemory"
      ? withProcessSubtreeMetrics(sampled, snapshot?.cpuSampleSource === "nt-kernel") : sampled;
  }, [snapshot?.rows, snapshot?.cpuSampleSource, visibleColumns, sortKey, processView]);
  const viewResult = useMemo(
    () => orderIndex.current.update(processMetricsRows, {
      query: targetingWindow && processView ? "" : deferredQuery, sortKey, descending,
      reorder: reorderMode, intervalMs: 5000, now: snapshot?.capturedAt ?? Date.now(),
      hold: tableInteracting, epoch: orderEpoch,
    }),
    [processMetricsRows, snapshot?.capturedAt, deferredQuery, sortKey, descending, reorderMode, tableInteracting, orderEpoch, targetingWindow, processView],
  );
  const rows = useMemo(() => {
    if (view !== "processes" || targetingWindow || !treeMode || !deferredQuery.trim() || !snapshot) return viewResult.rows;
    // Search results preserve ancestry in tree mode, including parent rows
    // that do not match the search terms themselves.
    return includeAncestors(processMetricsRows, viewResult.rows)
      .sort((left, right) => compareRows(left, right, sortKey, descending));
  }, [treeMode, view, targetingWindow, deferredQuery, snapshot, processMetricsRows, viewResult.rows, sortKey, descending]);
  const autoReputationActive=nativeRuntime&&processView&&
    visibleColumns.includes("virusTotal")&&vtAutoLookup&&vtAcceptedTerms;
  const prioritizeVisibleReputation=useCallback((visible:readonly ProcessRow[])=>{
    if(!isTaskSuspended())reputationCoordinator.current?.prioritize(visible);
  },[]);
  useEffect(()=>{
    const update=()=>reputationCoordinator.current?.update(autoReputationActive&&!isTaskSuspended(),rows);
    const unsubscribe=subscribeTaskActivity(update);
    update();
    return unsubscribe;
  },[autoReputationActive,rows]);
  useEffect(()=>()=>reputationCoordinator.current?.stop(),[]);
  useEffect(() => {
    if (!pendingWindowTarget) return;
    const match = resolveWindowTargetIndexed(processByPid, pendingWindowTarget);
    if (!match) return;
    const key = processKey(match);
    setSelection(singleProcessSelection(key));
    setCollapsed(previous => revealTargetAncestry(snapshot!.rows, key, previous));
    // Targeting suspends the filter. Only clear it on commit when the chosen
    // process is otherwise hidden. Never change the current workspace tab.
    if (query.trim() && !compileProcessQuery(query).predicate(match)) setQuery("");
    if (processView && !document.hidden && !taskMinimized.current) {
      setRevealSelection({ key, id: ++revealSequence.current, focus: false });
    } else {
      deferredWindowReveal.current = true;
    }
    setPendingWindowTarget(null);
    setNotice("Located " + (pendingWindowTarget.title || match.name) + " · PID " + match.pid);
  }, [pendingWindowTarget, snapshot?.rows, processByPid, query, processView]);
  const selectedRows = useMemo(() => selection.keys.size
    ? snapshot?.rows.filter(row => selection.keys.has(processKey(row))) ?? [] : [],
    [snapshot?.rows, selection.keys]);
  const selectedRow = useMemo(() => selectedKey
    ? selectedRows.find(row => processKey(row) === selectedKey) ?? null : null,
    [selectedRows, selectedKey]);
  const markProcessScrollRestored=useCallback((requestId:number)=>{
    if(processReturn?.requestId===requestId)setProcessScrollRestored(requestId);
  },[processReturn]);
  useEffect(()=>{
    const returned=processReturn;
    if(!returned||processScrollRestored!==returned.requestId||!snapshot||
      snapshot.sequence<=returned.snapshotSequence)return;
    if(!snapshot.rows.some(row=>processKey(row)===returned.processKey))
      setNotice("The traced process is no longer running.");
    setProcessReturn(current=>current?.requestId===returned.requestId?null:current);
    setProcessScrollRestored(current=>current===returned.requestId?null:current);
  },[processReturn,processScrollRestored,snapshot?.sequence,snapshot?.rows]);
  const contextMenuRow = useMemo(
    () => contextMenu && (!contextMenu.dashKeys || (view === "dash" &&
      contextMenu.dashKeys.length === selectedRows.length &&
      contextMenu.dashKeys.every(key => selection.keys.has(key))))
      ? snapshot?.rows.find(row => processKey(row) === contextMenu.key) ?? null : null,
    [contextMenu, snapshot?.rows, view, selectedRows, selection.keys],
  );
  useEffect(()=>{
    if(contextMenu?.dashKeys && !contextMenuRow){
      setContextMenu(null);
      if(view==="dash")setNotice("The process selection is no longer running. Open its menu again.");
    }
  },[contextMenu,contextMenuRow,view]);
  const confirming = useMemo(
    () => confirmKey ? snapshot?.rows.find(row => processKey(row) === confirmKey) || null : null,
    [snapshot?.rows, confirmKey],
  );
  // Targeting is a non-destructive preview until the final click. Do not let
  // Delete or an inspector action operate on a stale committed selection.
  const terminableRows = useMemo(() => selectedRows.filter(row => row.pid > 4), [selectedRows]);
  const canTerminate = nativeRuntime && !targetingWindow && !terminating && !bulkBusy && terminableRows.length > 0;
  const navigate = useCallback((next: View) => {
    setView(next); setContextMenu(null); setQueryHelpOpen(false);
    if(next!=="ports")setPortsFocusPid(null);
  }, []);
  const returnToProcesses=useCallback(()=>{
    setProcessInspection(null);
    if(processReturn)clearRecorderProcessFocus(processReturn.requestId);
    navigate("processes");
  },[navigate,processReturn]);
  useEffect(()=>{
    if(view!=="recorder"&&processInspection){
      const requestId=processInspection.requestId;
      setProcessInspection(current=>current?.requestId===requestId?null:current);
      clearRecorderProcessFocus(requestId);
    }
    if(view!=="recorder"&&view!=="processes"&&processReturn){
      setProcessReturn(null);
      setProcessScrollRestored(null);
    }
  },[view,processInspection,processReturn]);
  useEffect(()=>{
    if(!nativeRuntime)return;
    let active=true;
    let stop:(()=>void)|undefined;
    void listen<AgentNavigationEvent>("task-agent-navigate",event=>{
      if(!active)return;
      const request=event.payload;
      if(!request || !Number.isSafeInteger(request.requestId) || request.requestId<=0
        || !AGENT_NAVIGABLE_VIEWS.has(request.view))return;
      if(request.focus){
        // Never drop a focus request just because the generation floor is absent:
        // that silently discarded the request with no acknowledgment, which is the
        // stuck-pending failure. The resolver treats a missing floor as no floor.
        if(request.view!=="processes")return;
        setAgentNavigationAck(null);
        setAgentFocusAck(null);
        setPendingAgentFocus(request as AgentProcessFocusEvent);
        navigate("processes");
        return;
      }
      setPendingAgentFocus(null);
      setAgentNavigationAck(request);
      // Reuse human navigation, including context menu dismissal and view reset.
      navigate(request.view);
    }).then(unlisten=>{if(active)stop=unlisten;else unlisten();}).catch(()=>{});
    return()=>{active=false;stop?.();};
  },[navigate]);
  useEffect(()=>{
    if(!nativeRuntime || !agentNavigationAck || agentNavigationAck.view!==view)return;
    // This effect runs after React has committed the requested view.
    // Even same-view navigation acknowledges because requestId changes state.
    const requestId=agentNavigationAck.requestId;
    setAgentNavigationAck(null);
    // A rejected acknowledgement is why an agent request can sit `pending`
    // until it expires; swallowing the error hides the only clue. Surface it.
    void invoke("agent_ack_view",{requestId,view}).catch(cause=>console.warn("Agent agent_ack_view was rejected:",cause));
  },[agentNavigationAck,view]);
  // A focus request that stays `waiting` only because the newest client
  // snapshot trails the bridge's authorising generation must not hang forever.
  // The bridge re-validates liveness before confirming, so acking with the
  // newest observed row is safe.
  const agentFocusWaitMs = 2000;
  const pendingAgentFocusRef = useRef<AgentProcessFocusEvent|null>(null);
  const snapshotRef = useRef(snapshot);
  pendingAgentFocusRef.current = pendingAgentFocus;
  snapshotRef.current = snapshot;
  useEffect(()=>{
    if(!nativeRuntime || !pendingAgentFocus || view!=="processes")return;
    // WALL-CLOCK watchdog, deliberately outside the snapshot dependency: a
    // frozen snapshot never re-runs the resolver effect below, so a timer
    // gated on snapshot advance can never trip. This timeout fires once per
    // pending request, 2 s after it was accepted, whatever the snapshot does.
    const timer = window.setTimeout(()=>{
      const req = pendingAgentFocusRef.current;
      if(!req)return;
      const snap = snapshotRef.current;
      const waitRow = snap?.rows.find(row=>row.pid===req.focus.pid) ?? null;
      setPendingAgentFocus(current=>current?.requestId===req.requestId ? null : current);
      void invoke("agent_ack_focus",{
        requestId:req.requestId,pid:req.focus.pid,
        creationTicks:req.focus.creationTicks,
        found:waitRow!==null&&waitRow.creationTicks===req.focus.creationTicks,
      }).catch(cause=>console.warn("Agent agent_ack_focus (fallback) was rejected:",cause));
    }, agentFocusWaitMs);
    return ()=>window.clearTimeout(timer);
  },[nativeRuntime,pendingAgentFocus,view]);
  useEffect(()=>{
    if(!nativeRuntime || !pendingAgentFocus || view!=="processes")return;
    // Wait-anchored fallback: a focus request that stays `waiting` only because
    // the newest client snapshot trails the bridge's authorising generation must
    // not hang forever. The bridge re-validates liveness before confirming, so
    // acking with the newest observed row is safe.
    const resolution=resolveAgentProcessFocus(pendingAgentFocus,snapshot);
    if(resolution.state==="waiting"){
      void refresh();return;
    }
    const request=pendingAgentFocus;
    setPendingAgentFocus(null);
    if(resolution.state!=="found"){
      void invoke("agent_ack_focus",{
        requestId:request.requestId,pid:request.focus.pid,
        creationTicks:request.focus.creationTicks,found:false,
      }).catch(cause=>console.warn("Agent agent_ack_focus (not-found) was rejected:",cause));
      return;
    }
    const key=processKey(resolution.row);
    setSelection(singleProcessSelection(key));
    setQuery("pid:"+resolution.row.pid);
    setCollapsed(previous=>revealTargetAncestry(snapshot!.rows,key,previous));
    setInspectorOpen(true);
    savePreference("task.inspector","true");
    setRevealSelection({key,id:++revealSequence.current,focus:false});
    setAgentFocusAck({request,key});
  },[pendingAgentFocus,view,snapshot,refresh]);
  // Wait-anchored fallback: a focus request that stays `waiting` only because the
  // newest client snapshot trails the bridge's authorising generation must not
  // hang forever. The bridge re-validates liveness before confirming, so acking
  // with the newest observed row is safe. This terminates Scenario C within
  // `agentFocusWaitMs` instead of leaving the UI in a permanent waiting shape.
  useEffect(()=>{
    // The acknowledgement contract is: the process is selected AND the inspector
    // is showing it. Those are committed synchronously by the effect above.
    //
    // `deferredQuery === query` used to be a third condition. It is a *rendering*
    // detail (the filtered table catching up) and React's useDeferredValue can be
    // starved by the 900 ms sampler, so requiring it made the acknowledgement
    // fire only when the deferred value happened to settle in the same commit.
    // That is the intermittent "ack never sent" failure: the request simply never
    // satisfied all three terms at once. The guarantee below is complete without it.
    if(!nativeRuntime || !agentFocusAck || view!=="processes"
      || selectedKey!==agentFocusAck.key || !inspectorOpen)return;
    const {request}=agentFocusAck;
    setAgentFocusAck(null);
    // The process selection and inspector have committed; unlike dispatch,
    // this callback cannot report success for an unrendered or recycled PID.
    void invoke("agent_ack_focus",{
      requestId:request.requestId,pid:request.focus.pid,
      creationTicks:request.focus.creationTicks,found:true,
    }).catch(cause=>console.warn("Agent agent_ack_focus (confirmed) was rejected:",cause));
  },[agentFocusAck,view,selectedKey,inspectorOpen]);
  const openPorts = useCallback(() => {setPortsFocusPid(null);navigate("ports");}, [navigate]);
  const focusPortsForProcess=useCallback((row:{pid:number})=>{
    setPortsFocusPid(row.pid);navigate("ports");
  },[navigate]);
  // All launch entry points share the same native identity-verified path.
  // Do not accept arbitrary URLs or re-probe endpoints on the UI thread.
  const openingPorts=useRef(new Set<string>());
  const openLocalPort=useCallback((pid:number,startedAt:number,port:number)=>{
    if(!nativeRuntime||!Number.isSafeInteger(pid)||pid<=0||
      !Number.isSafeInteger(startedAt)||startedAt<=0||
      !Number.isInteger(port)||port<1||port>65535)return;
    const key=pid+":"+startedAt+":"+port;
    if(openingPorts.current.has(key))return;
    openingPorts.current.add(key);
    void invoke("open_local_port",{pid,startedAt,port})
      .catch(cause=>setNotice("Cannot open local website on port "+port+": "+String(cause)))
      .finally(()=>openingPorts.current.delete(key));
  },[]);
  const openHtmlPort=useCallback((entry:ListeningPort)=>{
    if(entry.http?.state!=="html"||!entry.http.url||entry.startedAt===null)return;
    openLocalPort(entry.pid,entry.startedAt,entry.port);
  },[openLocalPort]);
  const focusProcessSearch = useCallback(() => {
    if (processView) {
      searchRef.current?.focus();
      searchRef.current?.select();
    } else {
      pendingSearchFocus.current = true;
      setView("processes");
    }
  }, [processView]);
  useEffect(() => {
    if (!processView || !pendingSearchFocus.current) return;
    pendingSearchFocus.current = false;
    searchRef.current?.focus();
    searchRef.current?.select();
  }, [processView]);

  useEffect(() => {
    let active = true;
    // Preserve the legacy zero-lag Light/Dark switch while the optional
    // extended palette module loads on its own, cold-start-only path.
    if (theme === "light" || theme === "dark") {
      document.documentElement.dataset.theme = theme;
      document.documentElement.style.colorScheme = theme;
    }
    void import("./lib/theme-system").then(({applyTheme}) => {
      if(active)applyTheme(theme);
    });
    savePreference("task.theme", theme);
    return ()=>{active=false;};
  }, [theme]);
  useEffect(() => {
    if (!snapshot?.rows) return;
    // Reuse the already-filtered selected rows rather than allocate a key for
    // EVERY live process in each ~1Hz native monitor generation.
    const stillLive=new Set(selectedRows.map(processKey));
    setSelection(previous => reconcileProcessSelection(previous,stillLive));
  }, [selectedRows, snapshot?.rows]);
  useEffect(() => { if (priorityIntent) priorityCancelRef.current?.focus(); }, [priorityIntent]);
  useEffect(() => { if (bulkTerminateTargets||bulkPriorityIntent) bulkCancelRef.current?.focus(); }, [bulkTerminateTargets,bulkPriorityIntent]);
  useEffect(() => { if (bulkReport) bulkReportCloseRef.current?.focus(); }, [bulkReport]);
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 3500);
    return () => window.clearTimeout(t);
  }, [notice]);

  const sort = useCallback((key: SortKey) => {
    if (sortKey === key) setDescending(value => !value);
    else { setSortKey(key); setDescending(key !== "name" && key !== "pid"); }
  }, [sortKey]);
  const toggleTree = useCallback((key: string) => {
    setCollapsed(previous => {
      const next = new Set(previous);
      if (next.has(key)) next.delete(key); else next.add(key);
      return next;
    });
  }, []);
  const changeTreeMode = () => {
    setTreeMode(value => {
      savePreference("task.tree", String(!value));
      return !value;
    });
    setCollapsed(new Set());
  };
  const selectProcess = useCallback((gesture: ProcessSelectionGesture) => {
    setSelection(previous => applyProcessSelection(previous, gesture));
    setContextMenu(null);
  }, []);
  const selectAllProcesses = useCallback((keys: readonly string[]) => {
    setSelection(selectAllDisplayedProcesses(keys));
    setContextMenu(null);
  }, []);
  const clearSelection = useCallback(() => setSelection(EMPTY_PROCESS_SELECTION), []);
  const keepVisibleSelection = useCallback((keys:ReadonlySet<string>) => {
    setSelection(previous => reconcileProcessSelection(previous, keys));
  }, []);
  const inspectProcess = useCallback((key: string) => {
    setSelection(singleProcessSelection(key));
    setInspectorOpen(true);
    savePreference("task.inspector", "true");
    setContextMenu(null);
  }, []);
  const closeContext = useCallback(() => setContextMenu(null), []);
  const changeReorderMode = (mode: ReorderMode) => {
    setReorderMode(mode);
    savePreference("task.reorder", mode);
  };

  const changeDensity = (value: ProcessDensity) => {
    setProcessDensity(value);
    savePreference("task.dense", String(value !== "wide"));
  };
  const changeVisibleColumns = useCallback((columns: SortKey[]) => {
    const validated = normalizeProcessColumns(columns);
    setVisibleColumns(validated);
    savePreference("task.visibleColumns", JSON.stringify(validated));
    setSortKey(current => validated.includes(current) ? current : validated.includes("cpu") ? "cpu" : "name");
  }, []);
  const changeInspector = (value: boolean) => {
    setInspectorOpen(value);
    savePreference("task.inspector", String(value));
  };
  const commitInspectorWidth = useCallback((next: number) => {
    const safe = clampInspectorWidth(next);
    setInspectorWidth(safe);
    savePreference("task.inspectorWidth", String(safe));
    shellRef.current?.style.setProperty("--inspector-width", safe + "px");
  }, []);
  const copyText = async (value: string) => {
    try { await navigator.clipboard.writeText(value); setNotice("Copied to clipboard"); }
    catch { setNotice("Clipboard unavailable"); }
  };
  const runCommand = (id: CommandId) => {
    switch (id) {
        case "dash": case "processes": case "performance": case "recorder": case "ports": case "hardware": case "devices": case "startup": case "services": case "settings": navigate(id); break;
      case "search": focusProcessSearch(); break;
      case "inspector": changeInspector(!inspectorOpen); break;
      case "drawer": setDrawerOpen(value => { savePreference("task.drawer", String(!value)); return !value; }); break;
      case "copy-pid": if (selectedRow) void copyText(String(selectedRow.pid)); break;
      case "tree": changeTreeMode(); break;
      case "density": changeDensity(nextProcessDensity(processDensity)); break;
      case "theme":
        if(theme==="dark"||theme==="light")setTheme(theme==="dark"?"light":"dark");
        else {setView("settings");setSettingsTab("customize");}
        break;
      case "refresh": void refresh(); break;
      case "stable": case "interval": case "live": changeReorderMode(id); break;
      case "sort-cpu": setSortKey("cpu"); setDescending(true); navigate("processes"); break;
      case "sort-memory": setSortKey("memory"); setDescending(true); navigate("processes"); break;
      case "sort-io":
        if (!visibleColumns.includes("writtenBytesPerSec")) {
          // Command actions reveal the requested metric without replacing a
          // custom column arrangement with a preset.
          changeVisibleColumns(normalizeProcessColumns([...visibleColumns, "writtenBytesPerSec"]));
        }
        setSortKey("writtenBytesPerSec"); setDescending(true); navigate("processes"); break;
      case "filter-cpu": setQuery("cpu>10%"); navigate("processes"); break;
      case "filter-memory": setQuery("memory>1GiB"); navigate("processes"); break;
      case "clear-filter": setQuery(""); break;
      case "find-window-process": startWindowTarget(); break;
      case "select-process": break;
    }
  };
  const quickOpenProcess = (key: string) => {
    const row = snapshot?.rows.find(candidate => processKey(candidate) === key);
    if (!row) return;
    setSelection(singleProcessSelection(key));
    setQuery("pid:" + row.pid);
    setView("processes");
    changeInspector(true);
  };
   const openContext = useCallback((x:number,y:number,key:string,visibleBranch?:readonly string[],
     recorded?:{row:RecordedProcess;selection:readonly RecordedProcess[]},dashKeys?:readonly string[])=>{
    setWorkspaceMenu(null);
    // Explicit tree commands use one immutable capture of the COMPLETE roster.
    // Filtered or collapsed descendants are never added to ordinary selection.
     const members=!dashKeys&&(treeMode||recorded)&&snapshot?.rows?resolveProcessSubtree(snapshot.rows,key):[];
    const tree:TreeMenuContext|undefined=members.length>1
      ?{members,visibleBranch:visibleBranch??[key],expanded:!collapsed.has(key)}:undefined;
     if(dashKeys){
       // Dash has no visible multi-selection: never inherit a previous table
       // selection, and never target a group's representative alone.
       const keys=[key,...dashKeys.filter(member=>member!==key)];
       const live=new Set(snapshot?.rows.map(processKey));
       if(keys.some(member=>!live.has(member))){
         setContextMenu(null);setNotice("The process selection is no longer running. Open its menu again.");return;
       }
       setSelection(selectAllDisplayedProcesses(keys));
       setContextMenu({x,y,key,dashKeys:keys});
       return;
     }
     if(recorded&&snapshot?.rows){
       // Only the exact original PID+creation instances are handed to existing
       // App-level destructive/bulk confirmation flows. Never select PID reuse.
       const verified=recorded.selection.flatMap(source=>{
         const match=findCurrentIdentity(source,snapshot.rows);
         return match?[processKey(match)]:[];
       });
       setSelection(selectAllDisplayedProcesses(verified.includes(key)?verified:[key]));
     }else setSelection(previous=>previous.keys.has(key)?previous:singleProcessSelection(key));
     setContextMenu({x,y,key,tree,recorded});
    },[treeMode,snapshot?.rows,collapsed]);
  const openDashProcessContext=useCallback((x:number,y:number,key:string,members?:readonly string[])=>{
    openContext(x,y,key,undefined,undefined,members??[key]);
  },[openContext]);
  const traceSelectedProcess=useCallback(()=>{
    if(!selectedRow||!snapshot)return;
    const point=recorderPointForSnapshot(snapshot,history);
    const focus=inspectRecorderProcessAt({
      pid:selectedRow.pid,startedAt:selectedRow.startedAt,
      creationTicks:selectedRow.creationTicks,name:selectedRow.name,source:"process",
    },point.sequence,point.capturedAt,point.recordingSession);
    const requestId=focus.requestId;
    if(!requestId)return;
    const returnContext:ProcessRecorderReturnContext={
      requestId,processKey:processKey(selectedRow),snapshotSequence:snapshot.sequence,
      scrollTop:document.querySelector<HTMLElement>(".process-table-scroll")?.scrollTop??0,
      scrollLeft:document.querySelector<HTMLElement>(".table-horizontal-viewport")?.scrollLeft??0,
    };
    setProcessReturn(returnContext);setProcessScrollRestored(null);
    setProcessInspection({requestId,focus,point,returnContext});
    navigate("recorder");
  },[selectedRow,snapshot,history,navigate]);
  // Inspector parent/child navigation: select exactly one live identity, open
  // its tree ancestry and clear a filter only when it would hide the target.
  const selectAndRevealProcess=useCallback((key:string)=>{
    const row=snapshot?.rows.find(candidate=>processKey(candidate)===key);
    if(!row){setNotice("That process is no longer running.");return;}
    setSelection(singleProcessSelection(key));
    setCollapsed(previous=>revealTargetAncestry(snapshot!.rows,key,previous));
    if(query.trim()&&!compileProcessQuery(query).predicate(row))setQuery("");
    setRevealSelection({key,id:++revealSequence.current,focus:false});
    setContextMenu(null);
  },[snapshot?.rows,query,setQuery]);
  // Dash click-through: every mark opens the tab that owns its numbers.
  const openDashResource=useCallback((resourceId:string)=>{
    setPerformanceResource(resourceId);navigate("performance");
  },[setPerformanceResource,navigate]);
  const openDashHardware=useCallback(()=>navigate("hardware"),[navigate]);
  const revealDashProcess=useCallback((key:string)=>{
    // An activity row can outlive its process: say so here rather than land on
    // an unrelated Processes view.
    if(!snapshot?.rows.some(row=>processKey(row)===key)){setNotice("That process is no longer running.");return;}
    navigate("processes");selectAndRevealProcess(key);
  },[snapshot?.rows,navigate,selectAndRevealProcess]);
  const filterDashProcesses=useCallback((next:string)=>{
    navigate("processes");setQuery(next);
  },[navigate,setQuery]);
  const showDiagnostics=useCallback((key:string)=>{
    // Preserve user-customized columns; only reveal missing diagnostics.
    changeVisibleColumns(normalizeProcessColumns([...visibleColumns,
      ...PROCESS_COLUMN_PRESETS.diagnostics]));
    inspectProcess(key);
  },[visibleColumns,changeVisibleColumns,inspectProcess]);
  const revealExecutable=useCallback(async(key:string)=>{
    if(!nativeRuntime)return;
    const row=snapshot?.rows.find(candidate=>processKey(candidate)===key);
    if(!row)return;
    setContextMenu(null);
    try{
      const creationTicks=await invoke<string>("get_process_identity",
        {pid:row.pid,startedAt:row.startedAt,creationTicks:row.creationTicks});
      await invoke<string>("reveal_process_executable",{pid:row.pid,creationTicks});
    }catch(cause){setNotice("Open file location failed: "+String(cause));}
  },[snapshot?.rows]);
  const applyPriority=useCallback(async(
    key:string,next:ProcessPriorityClass,observed:ProcessPrioritySnapshot,
  )=>{
    if(!nativeRuntime||priorityBusy)return;
    const row=snapshot?.rows.find(candidate=>processKey(candidate)===key);
    if(!row){setPriorityIntent(null);setNotice("Process exited. Refresh to select a new instance.");return;}
    setPriorityBusy(true);setContextMenu(null);
    try{
      await invoke("set_process_priority_exact",{
        pid:row.pid,creationTicks:observed.creationTicks,
        expectedClass:observed.priorityClass,nextClass:next,
      });
      setPriorityIntent(null);
      setNotice(row.name+" priority set to "+priorityLabel(next));
    }catch(cause){
      setPriorityIntent(null);
      setNotice("Priority change failed: "+String(cause));
    }finally{setPriorityBusy(false);}
  },[snapshot?.rows,priorityBusy]);
  const choosePriority=useCallback((
    key:string,next:ProcessPriorityClass,observed:ProcessPrioritySnapshot,
  )=>{
    setContextMenu(null);
    if(next==="high"){setPriorityIntent({key,next,observed});return;}
    void applyPriority(key,next,observed);
  },[applyPriority]);
  const requestTerminate = useCallback((key: string | null) => {
    if (!nativeRuntime || !key || terminationLock.current || targetingWindow || bulkBusy || priorityBusy) return;
    const row = snapshot?.rows.find(item => processKey(item) === key);
    if (!row || row.pid <= 4) return;
    setContextMenu(null);
    setVerification(null);setTerminationError(null);setVerifyAttempt(0);
    setTerminationIntent(row);
  }, [snapshot?.rows,targetingWindow,bulkBusy,priorityBusy]);
  const requestTerminateSelection=useCallback(()=>{
    if(!nativeRuntime||targetingWindow||terminationLock.current||bulkBusy||priorityBusy||!terminableRows.length)return;
    if(selectedRows.length===1){requestTerminate(processKey(selectedRows[0]));return;}
    if(terminableRows.length>MAX_BULK_MUTATIONS){
      setNotice("Limit bulk changes to "+MAX_BULK_MUTATIONS+" processes per operation.");
      return;
    }
    setContextMenu(null);
    setBulkTreeIntent(null);
    setBulkTerminateTargets([...selectedRows]);
  },[targetingWindow,selectedRows,terminableRows,requestTerminate,bulkBusy,priorityBusy]);
  const requestBulkPriority=useCallback((next:ProcessPriorityClass)=>{
    if(!nativeRuntime||!terminableRows.length)return;
    if(terminableRows.length>MAX_BULK_MUTATIONS){
      setNotice("Limit bulk changes to "+MAX_BULK_MUTATIONS+" processes per operation.");
      return;
    }
    setContextMenu(null);
    setBulkTreeIntent(null);
    setBulkPriorityIntent({rows:[...selectedRows],next});
  },[selectedRows,terminableRows]);
  const foldContextTree=(mode:"toggle"|"expand-all"|"collapse-all")=>{
    const tree=contextMenu?.tree;
    if(!tree)return;
    setContextMenu(null);
    if(mode==="toggle"){toggleTree(contextMenu!.key);return;}
    const parentKeys=subtreeParentKeys(tree.members);
    setCollapsed(previous=>{
      const next=new Set(previous);
      for(const key of parentKeys)
        if(mode==="expand-all")next.delete(key);
        else next.add(key);
      return next;
    });
  };
  const selectVisibleContextTree=()=>{
    const tree=contextMenu?.tree;
    if(!tree?.visibleBranch.length)return;
    setSelection(selectAllDisplayedProcesses(tree.visibleBranch));
    setContextMenu(null);
  };
  const copyContextTree=()=>{
    const tree=contextMenu?.tree;
    if(!tree)return;
    const safe=(value:unknown)=>String(value??"").replace(/[\t\r\n]+/g," ");
    const text=["Depth\tExecutable name\tPID\tImage path",
      ...tree.members.map(({row,depth})=>
        [depth,row.name,row.pid,row.executable??""].map(safe).join("\t"))].join("\n");
    setContextMenu(null);
    void copyText(text);
  };
  const requestContextTreeAction=(kind:"terminate"|"priority",priority?:ProcessPriorityClass)=>{
    const tree=contextMenu?.tree;
    if(!nativeRuntime||targetingWindow||!tree||tree.members.length<2||
      tree.members[0].row.pid<=4||bulkBusy)return;
    if(tree.members.length>MAX_BULK_MUTATIONS){
      setNotice("Tree contains "+tree.members.length+" processes; limit is "+
        MAX_BULK_MUTATIONS+" per operation.");
      return;
    }
    const rows=kind==="terminate"
      ?treeTerminationOrder(tree.members):tree.members.map(member=>member.row);
    setBulkTreeIntent({rootName:tree.members[0].row.name,scope:kind});
    if(kind==="terminate")setBulkTerminateTargets(rows);
    else if(priority)setBulkPriorityIntent({rows,next:priority});
    setContextMenu(null);
  };
  const copySelectedProcesses=useCallback((kind:"pid"|"name"|"path"|"summary")=>{
    const field=(value:unknown)=>String(value??"").replace(/[\t\r\n]+/g," ");
    const header=["Name","PID","Executable","CPU (%)","Memory (bytes)","Read (B/s)","Write (B/s)"];
    const text=kind==="pid" ? selectedRows.map(row=>row.pid).join("\n")
      :kind==="name" ? selectedRows.map(row=>row.name).join("\n")
      :kind==="path" ? selectedRows.map(row=>row.executable??"").join("\n")
      :[header.join("\t"),...selectedRows.map(row=>
        [row.name,row.pid,row.executable??"",row.cpu,row.memory,
          row.readBytesPerSec,row.writtenBytesPerSec].map(field).join("\t"))].join("\n");
    setContextMenu(null);
    void copyText(text);
  },[selectedRows]);
  const executeBulk=async(kind:"terminate"|"priority")=>{
    const targets=kind==="terminate"?bulkTerminateTargets:bulkPriorityIntent?.rows;
    if(!nativeRuntime||!targets?.length||bulkMutationLock.current||terminationLock.current)return;
    bulkMutationLock.current=true;
    setBulkProgress(null);
    bulkCancelRequested.current=false;
    setBulkStopPending(false);
    setBulkBusy(true);
    try{
      const report=await runBulkProcessAction(invoke,kind,targets,bulkPriorityIntent?.next,
        ()=>bulkCancelRequested.current,setBulkProgress);
      if(report.failed||report.skipped||report.cancelled)
        setBulkReport({title:bulkTreeIntent
          ?kind==="terminate"?"End process tree":"Set process tree priority"
          :kind==="terminate"?"End processes":"Set process priority",...report});
      else setNotice(kind==="terminate"
        ?"Requested termination for "+report.success+" processes"
        :"Updated priority for "+report.success+" processes");
    }catch(cause){
      setBulkReport({title:bulkTreeIntent?"Process tree operation":kind==="terminate"?"End processes":"Set process priority",
        success:0,skipped:0,failed:targets.length,cancelled:0,errors:[String(cause)]});
    }finally{
      bulkMutationLock.current=false;
      setBulkBusy(false);
      setBulkStopPending(false);
      setBulkTerminateTargets(null);
      setBulkPriorityIntent(null);
      setBulkTreeIntent(null);
      if(kind==="terminate")void refresh().catch(()=>{});
    }
  };
  useEffect(() => {
    if (!terminationIntent || !nativeRuntime) return;
    // Obtain a full-precision Windows FILETIME token independently of
    // JavaScript's 53-bit floating-point integer limit.
    const row=terminationIntent;
    let cancelled = false;
    const expected=exactTerminationToken(row.creationTicks);
    if(row.creationTicks!=null&&!expected){
      setVerification({intent:row,attempt:verifyAttempt,token:null,error:"The snapshot contains an invalid process identity. Refresh the inventory and select it again."});
      return;
    }
    void invoke<string>("get_process_identity", { pid: row.pid, startedAt: row.startedAt, creationTicks: row.creationTicks })
      .then(value => {
        if(cancelled)return;
        const token=exactTerminationToken(value);
        if(!token||expected&&token!==expected)throw new Error("Process identity changed or could not be verified.");
        setVerification({intent:row,attempt:verifyAttempt,token,error:null});
      })
      .catch(error => {
        if (cancelled) return;
        setVerification({intent:row,attempt:verifyAttempt,token:null,error:String(error)});
      });
    return () => { cancelled = true; };
  }, [terminationIntent,verifyAttempt]);
  const closeTermination=useCallback(()=>{
    if(terminationLock.current)return;
    setTerminationIntent(null);setVerification(null);setTerminationError(null);
  },[]);
  const retryTermination=useCallback(()=>{
    if(terminationLock.current)return;
    setVerification(null);setTerminationError(null);setVerifyAttempt(value=>value+1);
  },[]);
  const performTermination=useCallback(async(row:ProcessRow,token:string,quick:boolean)=>{
    if(!nativeRuntime||terminationLock.current||bulkMutationLock.current||bulkBusy||priorityBusy)return;
    terminationLock.current=true;
    setTerminating(true);
    if(!quick)setTerminationError(null);
    try {
      await invoke("terminate_process_exact", { pid: row.pid, creationTicks: token });
      setNotice("Termination requested · "+row.name+" (PID "+row.pid+")");
      if(!quick){setTerminationIntent(null);setVerification(null);}
      // A sampler refresh failure must never misreport a successful native request.
      void refresh().catch(()=>{});
    } catch (cause) {
      if(quick)setNotice("Quick end failed · "+row.name+" (PID "+row.pid+"): "+String(cause));
      else setTerminationError(String(cause));
    } finally {terminationLock.current=false;setTerminating(false);}
  },[refresh,bulkBusy,priorityBusy]);
  const terminate=()=>{
    if(!terminationIntent||!confirming||!confirmToken)return;
    void performTermination(terminationIntent,confirmToken,false);
  };
  const quickTerminateSelection=useCallback((visibleKey:string|null)=>{
    if(!nativeRuntime||targetingWindow||terminationLock.current||confirmKey||bulkBusy||priorityBusy)return;
    const row=quickTerminationTarget(selectedRows,selection.keys.size,selectedKey,visibleKey);
    const identity=quickTerminationIdentity(row);
    if(!row||!identity){
      setNotice("Quick end requires one visible live process with a verified snapshot identity. Use Delete to review the selection.");
      return;
    }
    void performTermination(row,identity.creationTicks,true);
  },[targetingWindow,confirmKey,bulkBusy,priorityBusy,selectedRows,selection.keys.size,selectedKey,performTermination]);
  useEffect(() => {
    const keys = (event: KeyboardEvent) => {
      if(event.defaultPrevented||event.isComposing||event.keyCode===229)return;
      // Menu-focused keys belong to the shared renderer, never process commands.
      if(event.target instanceof Element&&event.target.closest(".task-desktop-menu"))return;
      // Workspace dialogs are not represented by App's process-dialog state.
      // Let the topmost dialog own its shortcuts, including F5 and navigation.
      if(document.querySelector('[aria-modal="true"]')){
        if(event.key==="Escape"){
          if(priorityIntent){event.preventDefault();if(!priorityBusy)setPriorityIntent(null);}
          else if(confirmKey){event.preventDefault();closeTermination();}
          else if(bulkTerminateTargets||bulkPriorityIntent||bulkReport){
            event.preventDefault();
            if(!bulkBusy){setBulkTerminateTargets(null);setBulkPriorityIntent(null);setBulkTreeIntent(null);setBulkReport(null);}
          }else if(commandOpen){event.preventDefault();setCommandOpen(false);}
        }
        return;
      }
      if (nativeRuntime && !runOpen && !confirmKey && !priorityIntent && !commandOpen &&
        (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "w") {
        event.preventDefault(); if (!event.repeat) startWindowTarget(); return;
      }
      // Target mode owns Escape. Do not accidentally dismiss the inspector,
      // filter, drawer, or a dialog as a side effect of cancelling the pick.
      if (targetingWindow && event.key === "Escape") {
        event.preventDefault();
        void invoke("cancel_window_process_pick").catch(() => {});
        return;
      }
      if (!priorityIntent && (event.ctrlKey || event.metaKey) && event.shiftKey && event.key.toLowerCase() === "p") {
        event.preventDefault(); setCommandOpen(open => !open); return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key === "`" && !runOpen && !confirmKey && !priorityIntent) {
        event.preventDefault(); runCommand("drawer"); return;
      }
      if (commandOpen) {
        if (event.key === "Escape") {
          event.preventDefault(); setCommandOpen(false);
        }
        return;
      }
      if (event.key === "Escape") {
        if (runOpen) { event.preventDefault(); return; }
        if (priorityIntent) { event.preventDefault(); if (!priorityBusy) setPriorityIntent(null); return; }
        if (confirmKey) { event.preventDefault(); closeTermination(); return; }
         if (contextMenu) { event.preventDefault(); setContextMenu(null); return; }
         if (bulkBusy || bulkTerminateTargets || bulkPriorityIntent || bulkReport) {
           event.preventDefault();
           if(!bulkBusy){setBulkTerminateTargets(null);setBulkPriorityIntent(null);setBulkTreeIntent(null);setBulkReport(null);}
           return;
         }
        if (queryHelpOpen) { event.preventDefault(); setQueryHelpOpen(false); return; }
         if (event.target === searchRef.current) { event.preventDefault(); searchRef.current?.blur(); return; }
         if (processView && selection.keys.size>1) {event.preventDefault();clearSelection();return;}
         if (drawerOpen) { setDrawerOpen(false); savePreference("task.drawer", "false"); return; }
         if (inspectorOpen && processView) { changeInspector(false); return; }
        return;
      }
      if (event.key === "F5") {
        event.preventDefault(); void refresh(); return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "b" && !confirmKey) {
        event.preventDefault(); changeInspector(!inspectorOpen); return;
      }
       if (runOpen || priorityIntent || bulkTerminateTargets || bulkPriorityIntent || bulkReport || bulkBusy) return;
      // Ctrl+F stays in this workspace. Ctrl+K remains the global process shortcut.
      if (!event.defaultPrevented && !event.isComposing && !confirmKey &&
          (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey && event.key.toLowerCase() === "f") {
        const source = event.target instanceof Element ? event.target : null;
        const scope = source?.closest('[role="dialog"], .inspector-rail') ?? document;
        const current = source?.closest(".wb-search");
        const input = current?.querySelector("input") ??
          Array.from(scope.querySelectorAll<HTMLInputElement>(".wb-search input:enabled"))
            .find(node => node.checkVisibility({ visibilityProperty: true }) && !node.closest("[inert], [aria-hidden=true]"));
        if (input) {
          event.preventDefault();
          input.focus();
          input.select();
        }
        return;
      }
      if (confirmKey || isInput(event.target)) {
        if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k") {
          event.preventDefault(); focusProcessSearch();
        }
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "k" || event.key === "/") {
        event.preventDefault(); focusProcessSearch(); return;
      }
      if (event.ctrlKey && event.key === ",") {
        event.preventDefault(); setView("settings"); return;
      }
       if (event.ctrlKey && ["0", "1", "2", "3", "4", "5", "6", "7", "8", "9"].includes(event.key)) {
             event.preventDefault();
             setView(({ "0": "dash", "1": "processes", "2": "performance", "3": "ports",
                 "4": "hardware", "5": "devices", "6": "startup", "7": "services", "8": "settings", "9":"recorder" } as const)[event.key as "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9"]);
         return;
       }
        if(event.key==="Delete"&&processView&&!targetingWindow){
          const gesture=terminationGesture(event);
          if(!gesture)return;
          if(gesture==="quick"){
            // Strictly grid-focused; never inherit a stale inspector, toolbar,
            // historical view or text-field selection. A held key never repeats.
            const target=event.target instanceof HTMLElement?event.target:null;
            if(!target?.matches('.table-minwidth[aria-label="Running processes"]')||contextMenu||queryHelpOpen||commandOpen||document.hidden||!document.hasFocus())return;
            event.preventDefault();
            const active=target.getAttribute("aria-activedescendant");
            const row=active?document.getElementById(active):null;
            const viewport=target.querySelector(".process-table-scroll");
            const bounds=viewport?.getBoundingClientRect(),rowBounds=row?.getBoundingClientRect();
            const visible=!!bounds&&!!rowBounds&&rowBounds.bottom>bounds.top&&rowBounds.top<bounds.bottom;
            const visibleKey=visible&&row&&target.contains(row)&&row.getAttribute("aria-selected")==="true"&&selectedKey&&active==="process-row-"+selectedKey.replace(":","-")?selectedKey:null;
            quickTerminateSelection(visibleKey);
          }else{
            event.preventDefault();requestTerminateSelection();
          }
        }
    };
    document.addEventListener("keydown", keys);
    return () => document.removeEventListener("keydown", keys);
      }, [runOpen, confirmKey, terminating, priorityIntent, priorityBusy, bulkTerminateTargets, bulkPriorityIntent, bulkBusy, bulkReport,
        contextMenu, queryHelpOpen, commandOpen, drawerOpen, inspectorOpen, selectedKey, selection.keys, targetingWindow, view, processView,
        requestTerminateSelection,quickTerminateSelection,closeTermination, clearSelection, refresh, focusProcessSearch, startWindowTarget]);

  // Shared menus are React portals. On modal overlays and outside the app shell,
  // WebView2 otherwise falls back to its unrelated browser context menu. Let
  // components consume the event first; preserve native Cut/Copy/Paste for text
  // editors, including contenteditable and accessible textbox controls.
  useEffect(() => {
    const suppressBrowserMenu = (event: MouseEvent) => {
      if (event.defaultPrevented) return;
      if (event.target instanceof Element && event.target.closest(
        "input,textarea,select,[contenteditable]:not([contenteditable='false']),[role='textbox']")) return;
      event.preventDefault();
    };
    document.addEventListener("contextmenu", suppressBrowserMenu);
    return () => document.removeEventListener("contextmenu", suppressBrowserMenu);
  }, []);

   return (
    <div ref={shellRef} style={{ "--inspector-width": inspectorWidth + "px" } as React.CSSProperties}
      className={cn("app-shell", processView && inspectorOpen && "has-inspector",
      processView && inspectorOpen && inspectorOverlay && "inspector-overlay",
      processView && selectedRow && "has-selection")}
      onClick={() => { if (contextMenu) setContextMenu(null); }}
      onContextMenu={event => {
        if (event.defaultPrevented || runOpen || confirmKey || commandOpen) return;
        const target = event.target;
        if (target instanceof HTMLElement && target.closest(
          "input,textarea,select,[contenteditable='true'],[role='textbox']")) return;
        event.preventDefault();
        setContextMenu(null);
        setWorkspaceMenu({x:event.clientX,y:event.clientY});
      }}>
      <aside className="app-sidebar" aria-label="Task navigation">
         <div className="product-lockup" title="Task"
           data-tauri-drag-region={nativeRuntime ? "" : undefined}>
           <span className="product-mark" data-tauri-drag-region={nativeRuntime ? "" : undefined}>
             <Activity size={17} strokeWidth={1.8} data-tauri-drag-region={nativeRuntime ? "" : undefined}/>
           </span>
        </div>
        <nav aria-label="Primary navigation" className="sidebar-nav">
          <NavItem active={view === "dash"} label="Dash" icon={LayoutDashboard} onClick={() => navigate("dash")}/>
          <NavItem active={view === "processes"} label="Processes" icon={LayoutList} onClick={() => navigate("processes")}/>
          <NavItem active={view === "performance"} label="Performance" icon={SquareActivity} onClick={() => navigate("performance")}/>
          <NavItem active={view === "recorder"} label="Flight Recorder" icon={History} onClick={() => navigate("recorder")}/>
           <NavItem active={view === "ports"} label="Ports" icon={Globe2} onClick={() => navigate("ports")}/>
            <NavItem active={view === "hardware"} label="Hardware" icon={Thermometer} onClick={() => navigate("hardware")}/>
             <NavItem active={view === "devices"} label="Devices" icon={HardDrive} onClick={() => navigate("devices")}/>
             <NavItem active={view === "startup"} label="Startup apps" icon={Rocket} onClick={() => navigate("startup")}/>
             <NavItem active={view === "services"} label="Services" icon={ServerCog} onClick={() => navigate("services")}/>
        </nav>
        <div className="sidebar-bottom">
          <nav aria-label="Application navigation" className="sidebar-nav">
            <NavItem active={view === "settings"} label="Settings" icon={Settings2} onClick={() => navigate("settings")}/>
          </nav>
        </div>
      </aside>

       <header className={cn("app-toolbar",nativeRuntime && "has-native-caption")}>
          <div className="toolbar-window-drag" data-tauri-drag-region={nativeRuntime ? "" : undefined}>
            <div className="toolbar-title" data-tauri-drag-region={nativeRuntime ? "" : undefined}>
              {view === "dash" ? "Dash" : view === "processes" ? "Processes" : view === "performance" ? "Performance" : view==="recorder"?"Flight Recorder" : view === "ports" ? "Ports" : view === "hardware" ? "Hardware" : view === "devices" ? "Devices" : view === "startup" ? "Startup apps" : view === "services" ? "Services" : "Settings"}
            </div>
          </div>
          <div className="toolbar-actions">
            {processView && <>
              <Button variant="ghost" disabled={!nativeRuntime} aria-label="Run new task"
                title={nativeRuntime ? "Open the Run new task dialog" : "Run new task · requires native Windows monitoring"}
                onClick={() => setRunOpen(true)}>
                <Plus/><span className="toolbar-action-label">Run new task</span>
              </Button>
              <Button variant="ghost" disabled={!canTerminate}
                onClick={requestTerminateSelection}
                aria-label={selectedRows.length>1?"End selected tasks":"End task"}
                title={selectedRows.length>1?"End "+terminableRows.length+" selected tasks (Delete)":"End task (Delete) · Quick end from process grid ("+QUICK_END_SHORTCUT+")"}>
                <Square/><span className="toolbar-action-label">{selectedRows.length>1?"End "+terminableRows.length+" tasks":"End task"}</span>
              </Button>
              <Button variant="ghost"
                disabled={!selectedRow || !nativeRuntime}
                title="Find the selected process sample in Flight Recorder"
                aria-label="Trace selected process in Flight Recorder"
                onClick={traceSelectedProcess}>
                <History/><span className="toolbar-action-label">Trace</span>
              </Button>
              <ToolbarSeparator/>
            </>}
            {view !== "settings" && <>
              {processView && <>
                <Button variant="ghost" size="icon"
                  disabled={!nativeRuntime}
                  className="window-target-button"
                  aria-label={targetingWindow ? "Cancel window targeting" : "Find window's process"}
                  aria-pressed={targetingWindow}
                  title={targetingWindow ? "Click a desktop window to select it · Esc or right-click to cancel"
                    : "Find window's process (Ctrl Shift W) · click to arm, hover to preview, click to select"}
                  onClick={startWindowTarget}>
                  <Crosshair/>
                </Button>
                <Button variant="ghost" onClick={changeTreeMode}
                  aria-label="Process tree" aria-pressed={treeMode}
                  title="Process tree · group processes by parent and child">
                  <GitBranch/><span className="toolbar-action-label">Process tree</span>
                </Button>
                <Button ref={inspectorToggleRef} variant="ghost" size="icon"
                  onClick={() => changeInspector(!inspectorOpen)}
                  data-active={inspectorOpen}
                  aria-label={inspectorOpen ? "Hide inspector" : "Show inspector"}
                  title={(inspectorOpen ? "Hide" : "Show") + " process inspector (Ctrl B)"}>
                  {inspectorOpen ? <PanelRightClose/> : <PanelRightOpen/>}
                </Button>
              </>}
              <Button size="icon" variant="ghost"
                aria-label={drawerOpen ? "Hide diagnostic drawer" : "Show diagnostic drawer"}
                aria-pressed={drawerOpen} title="Activity drawer (Ctrl `)"
                onClick={() => runCommand("drawer")}><PanelBottom/></Button>
              <ToolbarSeparator/>
            </>}
            {view !== "settings" && <Button variant="ghost" onClick={() => void refresh()} title="Refresh (F5)" aria-label="Refresh">
              <RefreshCw/><span className="toolbar-action-label">Refresh</span>
            </Button>}
            <Button variant="ghost" onClick={() => setCommandOpen(true)}
              aria-label="Open command menu" title="Command menu (Ctrl Shift P)">
              <TerminalSquare/><span className="toolbar-action-label">Commands</span>
            </Button>
            <Button variant="ghost" size="icon" onClick={() => {
              if(theme==="light"||theme==="dark")setTheme(theme==="light"?"dark":"light");
              else {setView("settings");setSettingsTab("customize");}
            }} aria-label={theme==="light"?"Switch to dark mode":theme==="dark"?"Switch to light mode":"Customize appearance"}
              title={"Appearance · "+(theme==="light"?"switch to dark mode":theme==="dark"?"switch to light mode":"customize theme")}>
              {theme === "light" ? <Moon/> : theme==="dark" ? <Sun/> : <Palette/>}
            </Button>
          </div>
         <DesktopWindowControls/>
       </header>

      <main className={cn("app-main", "main-" + view)}>
        {processView && (
          <section className="data-panel processes-pane" aria-label="Processes">
            <PaneHeader className="processes-head" title="Processes" count={rows.length.toLocaleString()}>
              {viewResult.held && <Chip icon={<Pause aria-hidden="true"/>}
                title="Position locked; resource readings continue updating">Order held</Chip>}
              {autoReputationActive && <Chip tone={vtAutoStats.stoppedReason ? "warn" : "neutral"}
                title={vtAutoStats.stoppedReason??"Opt-in serialized Sigcheck VirusTotal checks; hash only, never upload"}>
                {"VT · "+vtAutoStats.checked+" checked · "+vtAutoStats.failed+" errors · "+vtAutoStats.pending+" pending"+
                  (vtAutoStats.stoppedReason?" · Paused":"")}
              </Chip>}
              <span className="wb-spacer"/>
              <div className="processes-head-controls">
                <SearchField className="processes-search" processes={processMetricsRows} inputRef={searchRef}
                  label="Search processes" placeholder="Search processes" shortcut="Ctrl K"
                  value={query} onChange={setQuery}
                  count={snapshot && deferredQuery === query && !targetingWindow ? viewResult.rows.length : undefined}
                  invalid={!!viewResult.error && deferredQuery === query}
                  describedBy={viewResult.error ? "process-query-error" : undefined}
                  onKeyDown={event => {
                    if (event.key === "Escape" && targetingWindow) {
                      event.preventDefault();
                      return; // Let the document handler cancel window targeting.
                    }
                    if (event.key === "Escape" && queryHelpOpen) {
                      event.preventDefault();
                      event.stopPropagation();
                      setQueryHelpOpen(false);
                    } else if (event.key === "F1") {
                      event.preventDefault();
                      setQueryHelpOpen(open => !open);
                    } else if (event.key === "ArrowDown" && !event.altKey && !event.shiftKey && !event.ctrlKey) {
                      event.preventDefault();
                      document.querySelector<HTMLElement>('[aria-label="Running processes"][tabindex]')?.focus();
                    }
                  }}>
                  <IconButton size="sm" label="Search help" title="Search syntax and examples (F1)"
                    aria-expanded={queryHelpOpen} aria-controls="query-help"
                    onClick={() => setQueryHelpOpen(value => !value)}><HelpCircle aria-hidden="true"/></IconButton>
                </SearchField>
                <ToolbarSeparator/>
                <ProcessColumnPicker columns={visibleColumns} order={processColumnOrder} onChange={changeVisibleColumns}/>
                <ToolbarSeparator/>
                <CompactSelect ariaLabel="Row ordering mode" value={reorderMode}
                  title="When to re-rank the process list" options={ORDER_OPTIONS} onChange={changeReorderMode}/>
                <IconButton label="Re-rank processes" title="Re-rank process order now"
                  onClick={() => setOrderEpoch(value => value + 1)}><ArrowUpDown aria-hidden="true"/></IconButton>
                <ToolbarSeparator/>
                <CompactSelect className="process-density-select" ariaLabel="Process row density"
                  title="Process row height and text density"
                  value={processDensity} options={PROCESS_DENSITY_OPTIONS} onChange={changeDensity}/>
              </div>
            </PaneHeader>
            {queryHelpOpen && <div className="query-assist" id="query-help" role="group" aria-label="Filter syntax">
              <div className="query-assist-examples">
                {QUERY_EXAMPLES.map(example => <button key={example.text} type="button"
                  title={example.label} onClick={() => { setQuery(example.text); searchRef.current?.focus(); }}>
                  {example.text}
                </button>)}
              </div>
              <span className="query-assist-grammar"
                title="Combine terms with spaces (AND), OR, or a leading hyphen (-) to exclude. Units: MB, MiB, GB, GiB.">
                Space = AND · OR · -exclude · MB/MiB
              </span>
            </div>}
            {viewResult.error && <div id="process-query-error" className="wb-alert query-error" role="alert">
              <CircleAlert aria-hidden="true"/><span title={viewResult.error}>{viewResult.error}</span></div>}
            <ProcessTable
              rows={rows}
              portsByPid={portsByPid}
              onOpenPorts={focusPortsForProcess}
              onOpenPort={openHtmlPort}
               cpuTotal={Number.isFinite(systemCpuValue(snapshot))?systemCpuValue(snapshot):undefined}
               cpuSampleIntervalMs={snapshot?.cpuSampleIntervalMs}
               cpuSampleSource={snapshot?.cpuSampleSource}
               memoryTotal={snapshot?.totalMemory ? snapshot.usedMemory / snapshot.totalMemory * 100 : undefined}
               physicalMemoryBytes={snapshot?.totalMemory}
               usedMemoryBytes={snapshot?.usedMemory}
               history={history}
                scrollRestore={view==="processes"?processReturn:null}
                onScrollRestored={markProcessScrollRestored}
              loading={!snapshot && !error}
              emptyTitle={!snapshot ? "Initializing process monitor" : viewResult.error ? "Invalid search expression"
                : error ? "Monitoring unavailable" : query ? "No processes match" : "No processes to display"}
              emptyDescription={!snapshot ? "Waiting for the first native sample." : viewResult.error
                ? "Edit the expression above or open search help for valid examples."
                : error ? "The sampler is disconnected. Use Refresh to retry."
                : query ? "Try a different name, PID or filter, or clear search." : "New processes appear here automatically."}
               dense={dense} density={processDensity}
               visibleColumns={visibleColumns}
               columnOrder={processColumnOrder}
               onChangeColumns={changeVisibleColumns}
              treeMode={treeMode}
               collapsed={targetingWindow ? TARGETING_EXPANDED : collapsed}
              onToggleTree={toggleTree}
               onInteractionChange={setTableInteracting}
               onViewportRowsChange={autoReputationActive?prioritizeVisibleReputation:undefined}
                selectedKey={targetingWindow ? hoveredKey : selectedKey}
                 selectedKeys={targetingWindow ? undefined : selection.keys}
                 selectionAnchor={selection.anchor}
                targetingKey={targetingWindow ? hoveredKey : null}
               revealSelection={revealSelection}
              sortKey={sortKey}
              descending={descending}
              onSort={sort}
               onSelect={selectProcess}
               onSelectAll={selectAllProcesses}
               onKeepVisibleSelection={keepVisibleSelection}
               onInspect={inspectProcess}
              onContextMenu={openContext}
            />
            <PaneFooter className="data-panel-foot" end={snapshot && snapshot.sequence > 0
              ? <DotList parts={[
                  <span title={snapshot.cpuSampleSource === "nt-kernel" ? "Native NT kernel process sampler"
                    : snapshot.cpuSampleSource === "sysinfo" ? "Portable fallback sampler" : "Process sampler"}>
                    {snapshot.cpuSampleSource === "nt-kernel" ? "NT" : snapshot.cpuSampleSource === "sysinfo" ? "Fallback" : "Sampler"}</span>,
                  <span title="Time to enumerate processes">{"Scan " + snapshot.durationMs + " ms"}</span>,
                  <span title={snapshot.cpuSampleIntervalMs ? "CPU sample interval" : "CPU needs a second sample"}>
                    {snapshot.cpuSampleIntervalMs ? "CPU " + snapshot.cpuSampleIntervalMs + " ms" : "CPU warming"}</span>,
                  <span title="Sample captured at"><FormattedTime unixMs={snapshot.capturedAt}/></span>,
                ]}/>
              : <WarmingLabel>Sampler starting</WarmingLabel>}>
              <span className="wb-footer-run"><DotList parts={[
                snapshot ? rows.length.toLocaleString() + " of " + snapshot.processCount.toLocaleString() + " processes" : <WarmingLabel live>Waiting for first sample</WarmingLabel>,
                selectedRows.length>1 && selectedRows.length.toLocaleString() + " selected",
                selectedRows.length>1 && <button type="button" className="wb-link" onClick={clearSelection}
                  title="Clear selection (Esc)">Clear</button>,
              ]}/></span>
            </PaneFooter>
          </section>
        )}
         {view === "recorder" && <Suspense fallback={<SurfaceLoading title="Opening Flight Recorder">Loading the recorder workspace.</SurfaceLoading>}>
            <FlightRecorderWorkspace snapshot={snapshot}
              performanceInspection={performanceInspection}
              performanceReturnAvailable={!!performanceReturn}
              onPerformanceInspectionComplete={completePerformanceInspection}
              onReturnToPerformance={restorePerformanceView}
               processInspection={processInspection}
               processReturnAvailable={!!processReturn}
               onProcessInspectionComplete={completeProcessInspection}
               onReturnToProcesses={returnToProcesses}
              onOpenLiveContext={(row,x,y,selected)=>{
             const current=findCurrentIdentity(row,snapshot?.rows??[]);
             if(!current){setNotice("This recorded instance is no longer running.");return;}
             openContext(x,y,processKey(current),undefined,{row,selection:selected});
           }} onInspectProcess={row=>{
            const found=snapshot?.rows.find(current=>current.pid===row.pid&&
              (row.creationTicks&&current.creationTicks
                ?row.creationTicks===current.creationTicks
                :!row.creationTicks&&!current.creationTicks&&row.startedAt===current.startedAt));
            if(!found){setNotice("Historical process is not verified as running.");return;}
            const key=processKey(found);
            setSelection(singleProcessSelection(key));setQuery("pid:"+found.pid);
            setInspectorOpen(true);setView("processes");
          }}/>
        </Suspense>}
         {view === "ports" && <Suspense fallback={<SurfaceLoading title="Opening Ports">Loading listener inventory.</SurfaceLoading>}><PortsPanel snapshot={portsSnapshot} error={portsError}
           processes={snapshot?.rows ?? []} focusPid={portsFocusPid}
           onClearFocus={()=>setPortsFocusPid(null)}
          onInspect={row => quickOpenProcess(processKey(row))}
          onCopy={value => { void copyText(value); }}
           onOpen={openLocalPort}/></Suspense>} 
        {performanceVisited && (startupSettled || view === "dash" || view === "performance" || view === "recorder") && <Suspense fallback={null}>
          <PerformanceTelemetryKeeper visible={view==="performance"||view==="recorder"}
            focusedResource={performanceResource} dash={view==="dash"}/>
        </Suspense>}
        {nvidiaVisited && <Suspense fallback={null}>
          <NvidiaTelemetryKeeper foreground={view==="dash"||view==="recorder"||(view==="performance" &&
            (performanceResource.startsWith("gpu:")||performanceResource.startsWith("wddm:")))
            || view==="hardware"
            || (view==="devices" && devicesTab==="gpu")}/>
        </Suspense>}
        {hardwareVisited && <Suspense fallback={null}>
          <HardwareTelemetryKeeper foreground={view==="dash"||view==="hardware"||view==="recorder"
            || (view==="devices" && devicesTab==="gpu")||optionalCpuSensors}/>
        </Suspense>}
        {view === "dash" && <Suspense fallback={<SurfaceLoading title="Opening Dash">Gathering the system overview.</SurfaceLoading>}>
          <DashWorkspace snapshot={snapshot} error={error} nativeRuntime={nativeRuntime}
            onOpenPerformance={openDashResource} onOpenHardware={openDashHardware}
            onRevealProcess={revealDashProcess} onFilterProcesses={filterDashProcesses}
            onProcessContext={openDashProcessContext}/>
        </Suspense>}
         {view === "performance" && (
          <Suspense fallback={<SurfaceLoading title="Opening Performance">Loading the diagnostics workspace.</SurfaceLoading>}>
             <PerformanceWorkspace snapshot={snapshot} history={history}
               onInspectInFlightRecorder={beginPerformanceInspection}
               restore={performanceRestore} onRestoreApplied={completePerformanceRestore}/>
          </Suspense>
        )}
        {view === "hardware" && <Suspense fallback={<SurfaceLoading title="Opening Hardware">Connecting to hardware sensors.</SurfaceLoading>}>
          <HardwarePanel/>
        </Suspense>}
        {view === "devices" && <Suspense fallback={<SurfaceLoading title="Opening Devices">Connecting to disk and network counters.</SurfaceLoading>}>
          <DevicesPanel/>
        </Suspense>}
        {view === "startup" && <Suspense fallback={<SurfaceLoading title="Opening Startup apps">Loading the Windows startup inventory.</SurfaceLoading>}>
          <StartupAppsPanel/>
        </Suspense>}
        {view === "services" && <Suspense fallback={<SurfaceLoading title="Opening Services">Loading the Windows service list.</SurfaceLoading>}>
          <ServicesWorkspace onInspectProcess={pid => {
            const row = snapshot?.rows.find(row => row.pid === pid);
            if (row) quickOpenProcess(processKey(row));
          }}/>
        </Suspense>}
         {view === "settings" && (
           <div className="task-settings-view task-settings-split">
              <SettingsNavigation tab={settingsTab} general={generalSection} integration={integrationSection}
                onGeneral={section=>{setGeneralSection(section);setSettingsTab("general");}}
                onCustomize={()=>setSettingsTab("customize")}
                onIntegration={section=>{setIntegrationSection(section);setSettingsTab("integrations");}}/>
              {settingsTab==="customize" ? <Suspense fallback={<SurfaceLoading title="Opening appearance editor">Loading theme controls.</SurfaceLoading>}>
                <ThemeCustomizer themeId={theme} onSelect={setTheme}/>
              </Suspense> : settingsTab==="integrations" ? <Suspense fallback={<SurfaceLoading title="Opening integrations">Loading agent access settings.</SurfaceLoading>}>
                 <AgentAccessPanel section={integrationSection} onSectionChange={setIntegrationSection}/>
                </Suspense> : <GeneralSettingsWorkspace section={generalSection}>
              <section className="detail-panel" data-settings-section="workspace">
               <div className="settings-panel-head"><h2>Workspace</h2><p>Density and navigation preferences. Themes are in Customize.</p></div>
               <div className="setting-row">
                  <div><strong>Process row density</strong><p>Compact: 18 px · Medium: 30 px · Wide: 36 px. Applies to the live Processes grid.</p></div>
                   <SettingsSelect className="process-density-select" ariaLabel="Process row density in settings"
                    value={processDensity} options={PROCESS_DENSITY_OPTIONS} onChange={changeDensity}/>
               </div>
               <div className="setting-row">
                 <div><strong>Always on top</strong>
                   <p>Keep the Task window above ordinary windows, matching Windows Task Manager's
                   optional window behavior. This preference does not elevate privileges or change monitoring.</p>
                 </div>
                 <CompactSwitch label="Keep Task always on top"
                   checked={alwaysOnTop} disabled={!nativeRuntime} onChange={setAlwaysOnTop}/>
               </div>
               <div className="setting-row setting-clickable" onClick={changeTreeMode}>
                <div><strong>Process ancestry tree</strong><p>Group child processes under their parent, Process Explorer style.</p></div>
                <CompactSwitch label="Process ancestry tree" checked={treeMode} onChange={changeTreeMode}/>
              </div>
             </section>
               <section className="detail-panel" data-settings-section="replacement">
                 <div className="settings-panel-head"><h2>Task Manager Replacement (opt-in)</h2>
                  <p>Use Task as the default for taskmgr.exe routes. Enabling requires a protected per-machine install and Administrator approval. Foreign values are never overwritten; the switch reports the verified state after every attempt.</p>
                </div>
                <div className="setting-row">
                  <div><strong>Replace Task Manager</strong><p>{replacementStatus.details}{replacementBusy ? ' · Applying and verifying…' : ''}</p>{replacementStatus.installError&&<p className="task-replacement-reason">{replacementStatus.installError}</p>}</div>
                  <CompactSwitch label="Use Task as default Task Manager" checked={replacementStatus.enabled} disabled={!nativeRuntime || replacementBusy || oemBusy || !replacementStatus.canToggle} onChange={toggleReplacement} />
                </div>
                <div className="setting-row">
                  <div><strong>Original Windows Task Manager</strong><p>{replacementStatus.oemRoute==="system"?"Launches the verified Windows system executable directly. No Task bridge or installation required.":replacementStatus.oemRoute==="bridge"?"Uses the verified OEM bridge while Task Manager replacement is active.":replacementStatus.oemError||"Checking launch eligibility…"}</p></div>
                  <Button type="button" variant="outline" size="sm" disabled={!nativeRuntime||replacementBusy||oemBusy||!replacementStatus.oemRoute} onClick={openOemTaskManager}>{oemBusy?"Opening…":"Open Task Manager"}</Button>
                </div>
                {replacementFeedback&&<div className={cn("task-replacement-feedback",replacementFeedback.kind==="error"&&"is-error")} role={replacementFeedback.kind==="error"?"alert":"status"}><span>{replacementFeedback.message}</span><IconButton label="Dismiss message" onClick={()=>setReplacementFeedback(null)}><X size={13}/></IconButton></div>}
              </section>
              <section className="detail-panel" data-settings-section="reputation">
                <div className="settings-panel-head"><h2>VirusTotal · Automatic reputation</h2>
                <p>Optional background Sigcheck checks only when the VirusTotal process column is visible. Disabled by default.</p>
              </div>
              <div className="setting-row">
                <div><strong>Accept service terms</strong>
                  <p>Required before any automatic request. I accept the Microsoft Sysinternals license and VirusTotal terms.
                  Hash-only queries disclose executable SHA-256 values to VirusTotal, but never upload file contents.</p>
                </div>
                <CompactSwitch label="Accept VirusTotal and Microsoft Sigcheck terms for automatic lookups"
                  checked={vtAcceptedTerms} disabled={!nativeRuntime}
                  onChange={value=>{setVtAcceptedTerms(value);if(!value)setVtAutoLookup(false);}}/>
              </div>
              <div className="setting-row">
                <div><strong>Automatically check the VirusTotal column</strong>
                  <p>Serial groups of 8 processes · at least 22 seconds between uncached queries ·
                    a safety ceiling of 400 automatic requests per running Task instance and UTC day.
                    Stops scheduling when the column is hidden,
                    the Processes tab is closed, or this setting is disabled. An already-started request may finish.</p>
                </div>
                <CompactSwitch label="Automatically look up VirusTotal reputation with Sigcheck"
                  checked={vtAutoLookup} disabled={!nativeRuntime||!vtAcceptedTerms}
                  onChange={setVtAutoLookup}/>
              </div>
              <div className="setting-row"><div><strong>Current session</strong>
                <p>{vtAutoStats.checked} checked · {vtAutoStats.failed} failed · {vtAutoStats.pending} queued or running.
                  {vtAutoStats.stoppedReason?" "+vtAutoStats.stoppedReason:
                    !vtAutoLookup?" Automatic checks are disabled.":
                    " Enable the VirusTotal column on Processes to start checking."}</p>
                <p>No VirusTotal API key is stored. Sigcheck is acquired from Microsoft only after explicit consent
                  and its Authenticode signature is verified.</p>
                <p>VirusTotal public API access is restricted to noncommercial uses. Review the
                  <a href="https://docs.virustotal.com/reference/public-vs-premium-api"
                    target="_blank" rel="noopener noreferrer">current license and rate limits</a>
                  before using automatic lookups in commercial workflows.</p>
              </div></div>
              <div className="provenance-actions">
                <Button variant="secondary" size="sm" disabled={!vtAutoStats.stoppedReason}
                  onClick={()=>reputationCoordinator.current?.retry()}>
                  <RefreshCw size={12}/> Retry paused checks
                </Button>
                <Button variant="secondary" size="sm" disabled={visibleColumns.includes("virusTotal")}
                  onClick={()=>changeVisibleColumns([...visibleColumns,"virusTotal"])}>
                  <Plus size={12}/> Show VirusTotal column
                </Button>
              </div>
            </section>
             <section className="detail-panel" data-settings-section="monitoring">
               <div className="settings-panel-head"><h2>Monitoring</h2><p>The Rust sampler remains isolated from the frontend.</p></div>
              <div className="setting-row">
                <div><strong>Frontend refresh rate</strong><p>Does not change native collection frequency (currently approximately 900 ms).</p></div>
                 <SettingsSelect ariaLabel="Frontend refresh rate" value={intervalMs}
                  options={INTERVAL_OPTIONS} onChange={ms => { setIntervalMs(ms as 1000 | 2000 | 5000); savePreference("task.interval", String(ms)); }}/>
              </div>
              <div className="setting-row">
                <div><strong>Reduce work while minimized</strong>
                  <p>Optional. Reduce native collection frequency to save power while minimized. History is retained and recovered on restore in both modes. Leave off for full-resolution background monitoring; the WebView remains paused in either mode.</p>
                </div>
                <CompactSwitch label="Reduce native sampling while Task is minimized"
                  checked={minimizedEfficiency} disabled={!nativeRuntime}
                  onChange={setMinimizedEfficiency}/>
              </div>
              <div className="setting-row"><div><strong>Runtime</strong><p>Real system data inside the Tauri app; simulated samples in browser-only preview.</p></div><Badge variant={nativeRuntime ? "success" : "warning"}>{nativeRuntime ? "Native" : "Preview"}</Badge></div>
            </section>
             <section className="detail-panel" data-settings-section="units">
               <div className="settings-panel-head"><h2>Measurement units</h2><p>Presentation only. All sorting, filters, and collection retain raw bytes and degrees Celsius.</p></div>
              <div className="setting-row">
                <div><strong>Memory and disk capacity</strong><p>Binary MiB/GiB or decimal MB/GB, including fixed-size columns.</p></div>
                 <SettingsSelect ariaLabel="Capacity units" value={units.size}
                  options={SIZE_MODES.map(value => ({ value, label: ({
                    iec: "Adaptive · KiB, MiB, GiB", si: "Adaptive · kB, MB, GB",
                    MiB: "MiB", MB: "MB", GiB: "GiB", GB: "GB",
                  } satisfies Record<SizeMode,string>)[value] }))}
                  onChange={size => setUnits({ size })}/>
              </div>
              <div className="setting-row">
                <div><strong>Transfer rates</strong><p>Bytes per second or bits per second; Mbps and MB/s are not interchangeable.</p></div>
                 <SettingsSelect ariaLabel="Transfer rate units" value={units.rate}
                  options={RATE_MODES.map(value => ({ value, label: ({
                    "iec-bytes": "Adaptive · MiB/s", "si-bytes": "Adaptive · MB/s",
                    "si-bits": "Adaptive · Mbps", MiBps: "MiB/s", MBps: "MB/s", Mbps: "Mbps",
                  } satisfies Record<RateMode,string>)[value] }))}
                  onChange={rate => setUnits({ rate })}/>
              </div>
              <div className="setting-row">
                <div><strong>Temperature</strong><p>Original sensor readings remain Celsius; display Fahrenheit or both.</p></div>
                 <SettingsSelect ariaLabel="Temperature units" value={units.temperature}
                  options={TEMPERATURE_MODES.map(value => ({ value, label: ({
                    c: "Celsius · °C", f: "Fahrenheit · °F", both: "Celsius and Fahrenheit",
                  } satisfies Record<TemperatureMode,string>)[value] }))}
                  onChange={temperature => setUnits({ temperature })}/>
              </div>
            </section>
             <section className="detail-panel" data-settings-section="shortcuts">
               <div className="settings-panel-head"><h2>Keyboard shortcuts</h2><p>Power navigation without reaching for the mouse.</p></div>
              <div className="shortcut-grid">
                <span>Find in current workspace</span><kbd>Ctrl F</kbd>
                <span>Focus process search</span><kbd>Ctrl K</kbd>
                <span>Process search syntax</span><kbd>F1</kbd>
                   <span>Dash</span><kbd>Ctrl 0</kbd>
                   <span>Processes / Performance / Ports / Hardware / Devices / Startup / Services / Settings</span><kbd>Ctrl 1–8</kbd>
                <span>DevTools-style command menu</span><kbd>Ctrl Shift P</kbd>
                <span>Toggle activity drawer</span><kbd>Ctrl `</kbd>
                <span>Move through processes</span><kbd>↑ ↓ Home End</kbd>
                <span>Toggle individual selections</span><kbd>Ctrl Click</kbd>
                <span>Select contiguous range</span><kbd>Shift Click</kbd>
                <span>Add range to selection</span><kbd>Ctrl Shift Click</kbd>
                <span>Select all displayed processes</span><kbd>Ctrl A</kbd>
                <span>Inspect selected process</span><kbd>Enter</kbd>
                 <span>Request process termination</span><kbd>Delete</kbd>
                 <span>Quick end one process (live grid only; no confirmation)</span><kbd>Shift Delete</kbd>
                <span>Toggle process inspector</span><kbd>Ctrl B</kbd>
                <span>Refresh process snapshot</span><kbd>F5</kbd>
                <span>Dismiss dialogs</span><kbd>Esc</kbd>
               </div>
             </section>
            </GeneralSettingsWorkspace>}
           </div>
         )}
        {error && <div className="inline-error"><ShieldAlert size={15}/><span>Native sampler unavailable: {error}</span></div>}
        <DiagnosticDrawer open={drawerOpen} snapshot={portsSnapshot}
          onClose={() => { setDrawerOpen(false); savePreference("task.drawer", "false"); }}
          onCopy={value => { void copyText(value); }} onOpenPorts={openPorts}/>
      </main>

      {processView && inspectorOpen && <ProcessInspector
        row={selectedRow} selectedRows={selectedRows} allRows={snapshot?.rows ?? NO_ROWS}
        snapshot={snapshot} ports={portsSnapshot?.entries ?? NO_PORTS}
        targeting={targetingWindow} nativeRuntime={nativeRuntime}
        canTerminate={canTerminate} terminateCount={terminableRows.length}
        width={inspectorWidth} shellRef={shellRef} onCommitWidth={commitInspectorWidth}
        onClose={() => {
          changeInspector(false);
          inspectorToggleRef.current?.focus({preventScroll:true});
        }}
        onCopy={value => { void copyText(value); }}
        onOpenHtmlPort={openHtmlPort}
        onSelectProcess={selectAndRevealProcess}
        onTerminate={requestTerminateSelection}
        onRevealExecutable={() => { if (selectedKey) void revealExecutable(selectedKey); }}
        onTrace={traceSelectedProcess}
        onOpenPorts={() => { if (selectedRow) focusPortsForProcess(selectedRow); }}
        onMoreActions={(x, y) => { if (selectedKey) openContext(x, y, selectedKey); }}
        onClearSelection={clearSelection}/>}
      <footer className="app-statusbar">
        {targetingWindow && <span className="window-target-status" role="status">
          <Crosshair size={12}/> Target mode · {hoveredRow ? hoveredRow.name + " (" + hoveredRow.pid + ")" : "Hover a window"} · Esc cancels
        </span>}
        <span><SamplerState capturedAt={snapshot?.capturedAt} error={error} intervalMs={intervalMs} compact/>{nativeRuntime ? "Native sampler" : "Browser preview · simulated data"}</span>
        <span title="Total CPU time utilisation"><span className="status-label">CPU</span>{percent(systemCpuValue(snapshot))}</span>
        <span title="Physical memory in use"><span className="status-label">Memory</span>{snapshot && snapshot.totalMemory
          ? percent(snapshot.usedMemory / snapshot.totalMemory * 100) + " · " +
            bytes(snapshot.usedMemory) + " / " + bytes(snapshot.totalMemory) : "—"}</span>
        <span className="status-spacer"/>
        <span title="Last sample time">{snapshot ? <FormattedTime unixMs={snapshot.capturedAt}/> : "No sample"}</span>
        <span title="Focus search (Ctrl K)"><Kbd>Ctrl K</Kbd></span>
      </footer>
      {commandOpen && <Suspense fallback={null}><CommandPalette open={commandOpen} onClose={() => setCommandOpen(false)}
        rows={snapshot?.rows ?? []} selected={selectedRow} nativeMode={nativeRuntime}
        onCommand={runCommand} onChooseProcess={quickOpenProcess}/></Suspense>}

      {contextMenu && contextMenuRow && <ProcessContextMenu
         x={contextMenu.x} y={contextMenu.y} row={contextMenuRow} nativeRuntime={nativeRuntime}
         historical={!!contextMenu.recorded}
         historicalStatus={contextMenu.recorded?"running":undefined}
         onTrace={contextMenu.recorded?()=>{
           focusRecorderProcess(contextMenu.recorded!.row);
           setContextMenu(null);
         }:undefined}
         onInspectLive={contextMenu.recorded?()=>quickOpenProcess(contextMenu.key):undefined}
         onCopyRecorded={contextMenu.recorded?()=>{
           const lines=["Name\tPID\tCPU (%)\tMemory (B)\tI/O total (B/s)",
             ...contextMenu.recorded!.selection.map(row=>[
               row.name,row.pid,row.cpu,row.memory,row.ioBytesPerSec].join("\t"))];
           void copyText(lines.join("\n"));setContextMenu(null);
         }:undefined}
         onClose={closeContext}
         onInspect={() => {
           if(contextMenu.recorded)quickOpenProcess(contextMenu.key);
           else {
             if(contextMenu.dashKeys)revealDashProcess(contextMenu.key);
             inspectProcess(contextMenu.key);
           }
         }}
          onShowDiagnostics={() => {
             if(contextMenu.dashKeys)revealDashProcess(contextMenu.key);
             showDiagnostics(contextMenu.key);
            if(contextMenu.recorded){
              // The diagnostics command targets the verified LIVE identity;
              // expose the live inspector instead of modifying an invisible
              // Processes workspace while leaving the recorder in front.
              setQuery("pid:"+contextMenuRow.pid);
              setView("processes");
            }
          }}
          selectedRows={selectedRows}
          tree={contextMenu.tree}
          onTreeFold={foldContextTree}
          onTreeSelectVisible={selectVisibleContextTree}
          onTreeCopy={copyContextTree}
          onTreeTerminate={()=>requestContextTreeAction("terminate")}
          onTreePriority={priority=>requestContextTreeAction("priority",priority)}
          onBulkTerminate={requestTerminateSelection}
         onBulkPriority={requestBulkPriority}
         onBulkCopy={copySelectedProcesses}
        onCopy={value => { void copyText(value); setContextMenu(null); }}
        onTerminate={() => requestTerminate(contextMenu.key)}
        onOpenPorts={() => focusPortsForProcess(contextMenuRow)}
        htmlPorts={htmlPortsForProcess(portsByPid.get(contextMenuRow.pid) ?? [],contextMenuRow)}
        onOpenHtmlPort={openHtmlPort}
        onReveal={() => { void revealExecutable(contextMenu.key); }}
        onSetPriority={(next,observed)=>choosePriority(contextMenu.key,next,observed)}
      />}

      {workspaceMenu && <WorkspaceContextMenu x={workspaceMenu.x} y={workspaceMenu.y}
         active={view} tree={treeMode} dense={dense}
        inspector={inspectorOpen} drawer={drawerOpen}
        onClose={()=>setWorkspaceMenu(null)}
        onNavigate={next=>navigate(next)}
        onAction={(action:WorkspaceAction)=>{
          if(action==="commands") setCommandOpen(true);
          else if(action==="refresh") void refresh();
          else if(action==="tree") changeTreeMode();

          else if(action==="density") changeDensity(nextProcessDensity(processDensity));
          else if(action==="inspector") changeInspector(!inspectorOpen);
          else if(action==="drawer") runCommand("drawer");
        }}/>}

      {priorityIntent&&(
        <div className="dialog-scrim" onMouseDown={event=>{
          if(event.target===event.currentTarget&&!priorityBusy)setPriorityIntent(null);
        }}>
          <section className="confirmation-dialog" role="alertdialog" aria-modal="true"
            aria-labelledby="priority-title" aria-describedby="priority-description"
            onKeyDown={event=>{
              if(event.key!=="Tab")return;
              const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
              const first=buttons[0],last=buttons[buttons.length-1];
              if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
              else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
            }}>
            <div className="confirmation-icon"><ShieldAlert size={21}/></div>
            <h2 id="priority-title">Set High priority?</h2>
            <p id="priority-description">High CPU scheduling priority can delay foreground applications
              and system tasks. Use it only for workloads that need elevated responsiveness.</p>
            <div className="confirm-meta">Windows will recheck the exact process identity and
              current priority before changing it. Realtime priority is intentionally unavailable.</div>
            <div className="dialog-buttons">
              <Button ref={priorityCancelRef} variant="outline" disabled={priorityBusy}
                onClick={()=>setPriorityIntent(null)}>Cancel</Button>
              <Button variant="default" disabled={priorityBusy}
                onClick={()=>{const value=priorityIntent;if(value)
                  void applyPriority(value.key,value.next,value.observed);}}>
                {priorityBusy?"Applying…":"Set High priority"}
              </Button>
            </div>
          </section>
        </div>
      )}
      {bulkTerminateTargets&&<BulkEndProcessDialog rows={bulkTerminateTargets}
        treeName={bulkTreeIntent?.rootName} busy={bulkBusy} stopping={bulkStopPending} progress={bulkProgress}
        onClose={()=>{if(!bulkMutationLock.current){setBulkTerminateTargets(null);setBulkTreeIntent(null);}}}
        onStop={()=>{bulkCancelRequested.current=true;setBulkStopPending(true);}}
        onEnd={()=>void executeBulk("terminate")}/>}
      {!bulkTerminateTargets&&bulkPriorityIntent&&(
        <div className="dialog-scrim" onMouseDown={event=>{
          if(event.target===event.currentTarget&&!bulkBusy){
            setBulkTerminateTargets(null);setBulkPriorityIntent(null);setBulkTreeIntent(null);
          }
        }}>
          <section className="confirmation-dialog" role="alertdialog" aria-modal="true"
            aria-labelledby="bulk-confirm-title" aria-describedby="bulk-confirm-description"
            onKeyDown={event=>{
              if(event.key!=="Tab")return;
              const buttons=Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>("button:not(:disabled)"));
              const first=buttons[0],last=buttons[buttons.length-1];
              if(event.shiftKey&&document.activeElement===first){event.preventDefault();last?.focus();}
              else if(!event.shiftKey&&document.activeElement===last){event.preventDefault();first?.focus();}
            }}>
            <div className="confirmation-icon"><ShieldAlert size={21}/></div>
             <h2 id="bulk-confirm-title">Set {priorityLabel(bulkPriorityIntent.next)} priority for {bulkTreeIntent?"process tree":"selection"}?</h2>
            <p id="bulk-confirm-description">
               Changing process scheduling priority can affect foreground responsiveness and system stability.{" "}
               {(bulkPriorityIntent.rows.filter(row=>row.pid>4).length).toLocaleString()}
              {" processes will be attempted individually. "}
               {bulkPriorityIntent.rows.some(row=>row.pid<=4)&&
                "Protected system PIDs will be skipped. "}
               {bulkTreeIntent&&<>This action includes collapsed and filtered descendants from the captured tree of <strong>{bulkTreeIntent.rootName}</strong>. New processes appearing after capture are not included. </>}
              Every process identity is verified against Windows immediately before mutation.
            </p>
            <div className="confirm-meta">
               {bulkPriorityIntent.rows.slice(0,6)
                .map(row=>row.name+" ("+row.pid+")").join(" · ")}
               {bulkPriorityIntent.rows.length>6
                 ?" · +"+(bulkPriorityIntent.rows.length-6)+" more":""}
            </div>
            <div className="dialog-buttons">
              <Button ref={bulkCancelRef} variant="outline" disabled={bulkStopPending} onClick={()=>{
                if(bulkBusy){bulkCancelRequested.current=true;setBulkStopPending(true);}
                else {setBulkTerminateTargets(null);setBulkPriorityIntent(null);setBulkTreeIntent(null);}
              }}>{bulkStopPending?"Stopping after current…":bulkBusy?"Stop remaining":"Cancel"}</Button>
               <Button variant="default" disabled={bulkBusy}
                 onClick={()=>void executeBulk("priority")}>
                 {bulkBusy?"Applying…":"Apply priority"}
              </Button>
            </div>
          </section>
        </div>
      )}
      {bulkReport&&(
        <div className="dialog-scrim" onMouseDown={event=>{
          if(event.target===event.currentTarget)setBulkReport(null);
        }}>
          <section className="confirmation-dialog" role="dialog" aria-modal="true"
            aria-labelledby="bulk-report-title">
            <h2 id="bulk-report-title">{bulkReport.title} · Results</h2>
            <p>{bulkReport.success} succeeded · {bulkReport.skipped} skipped · {bulkReport.failed} failed · {bulkReport.cancelled} cancelled.</p>
            {bulkReport.errors.length>0&&<div className="confirm-meta" role="status"
              style={{maxHeight:180,overflowY:"auto",whiteSpace:"pre-wrap"}}>
              {bulkReport.errors.join("\n")}
            </div>}
            <div className="dialog-buttons">
              <Button ref={bulkReportCloseRef} variant="outline" onClick={()=>setBulkReport(null)}>Close</Button>
            </div>
          </section>
        </div>
      )}
      {runOpen && <Suspense fallback={null}><RunTaskDialog
        open={runOpen}
        nativeRuntime={nativeRuntime}
        onClose={() => setRunOpen(false)}
        onStarted={(message) => {
          setNotice(message);
          void refresh().catch(() => { /* Launch succeeded even if sampler refresh failed. */ });
        }}
      /></Suspense>}

      {terminationIntent&&<EndProcessDialog row={terminationIntent} live={!!confirming} verified={!!confirmToken}
        verifying={!confirmVerification} busy={terminating} verificationError={confirmVerification?.error??null}
        mutationError={terminationError} onClose={closeTermination} onRetry={retryTermination} onEnd={terminate}/>}
      {notice && <div className="notice" role="status"><CircleHelp size={15}/>{notice}<button onClick={() => setNotice(null)} aria-label="Dismiss"><X size={14}/></button></div>}
    </div>
  );
}
