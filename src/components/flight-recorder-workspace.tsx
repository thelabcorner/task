import { SearchField } from "./ui/workbench";
import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from "react";
import {Activity,ArrowRight,Clock3,Download,History,Info,
  RefreshCw,RotateCcw,Database,ChevronLeft,ChevronRight,
  SlidersHorizontal,PanelLeftClose,PanelLeftOpen,CalendarDays,
  MoreHorizontal,ChevronDown,ArrowDown,ArrowUp,Trash2} from "lucide-react";
import {CompactSelect} from "./compact-select";
import {DesktopMenuButton} from "./desktop-menu-button";
import {useFlightRecorder} from "../lib/flight-recorder-store";
import {useRecorderHistory} from "../lib/flight-recorder-archive-store";
import {filterRecorderEvents,validHistoricalTime} from "../lib/flight-recorder-ux";
import {boundedRecorderPane,type RecorderPane} from "../lib/flight-recorder-pane-sizes";
import {recorderCenterWindow,recorderTimeWindow,recorderTimelineAt,
  recorderUsesMonotonic}
  from "../lib/flight-recorder-navigation";
import {detectRecorderEvents,findCurrentIdentity,recorderWallClockDriftMs,type RecorderFrame,
  type RecordedProcess,type RecorderEvent} from "../lib/flight-recorder-model";
import {correlateRecordedFrame,type CorrelatedReading} from "../lib/flight-recorder-correlation";
import {usePerformanceTelemetry} from "../lib/performance-telemetry-store";
import {useHardwareTelemetry} from "../lib/hardware-telemetry-store";
import {useWorkspacePreference} from "../lib/workspace-preferences";
import {nativeRuntime} from "../hooks/use-monitor";
import {bytes,percent,rate,systemCpuValue,type Snapshot} from "../lib/processes";
import {cn} from "../lib/utils";
import {classifyHistoricalProcess,focusRecorderProcess,matchingHistoricalProcess,resolveRecorderInspection,useRecorderProcessFocus} from "../lib/flight-recorder-process-focus";
import {resolvePerformanceRecorderInspection,resolveRecorderHistoryInspection,type PerformanceRecorderInspection} from "../lib/performance-recorder-handoff";
import type {ProcessRecorderInspection} from "../lib/process-recorder-handoff";
import {FlightRecorderTrajectory} from "./flight-recorder-trajectory";
import {FlightRecorderComparison} from "./flight-recorder-comparison";
import {RecorderTimeline} from "./recorder-timeline";
import {RecordedSignalList} from "./recorded-signal-list";
import {RecordedProcessTable} from "./recorded-process-table";
import {RecordedDeviceList} from "./recorded-device-list";
import {RecordedHardwarePanel} from "./recorded-hardware-panel";
import {buildRecordedHardwareIndex,windowRecordedHardwareIndex} from "../lib/recorded-hardware-history";
import {buildRecorderPlot} from "../lib/flight-recorder-plot";
import {CHANNEL_STORAGE_KEY,normalizeRecorderChannels,DEFAULT_CHANNEL_PREFERENCES,
  effectiveHardwareKeys,changeHardwareKey,type RecorderChannelMode} from "../lib/recorder-hardware-channels";
import {recordedProcessIdentity} from "../lib/flight-recorder-presenters";
import {ProcessIcon} from "./process-icon";
import {DetailField} from "./process-detail-field";
import {ScrollView} from "./scroll-view";
import {makeRecorderExport,saveRecorderExport,type ExportScope}
  from "../lib/flight-recorder-export";

let savedSequence:number|null=null;
let savedReference:RecorderFrame|null=null;
let savedSpan:60|180|360=360;
let savedWindowEnd:number|null=null;
let lastCompositionInspectionRequest=0;
function timeLabel(ms:number){return new Date(ms).toLocaleTimeString(undefined,
  {hour:"2-digit",minute:"2-digit",second:"2-digit"});}
function localDateInput(at:number){
  const d=new Date(at);
  return new Date(at-d.getTimezoneOffset()*60_000).toISOString().slice(0,16);
}
const RETENTION_CHOICES=[1,6,12,24,48,72,168,336,720].map(value=>({
  value,label:value<24?value+" h":value%24===0?value/24+" d":value+" h",
}));
const DISK_CAP_CHOICES=[16,64,128,256,512,1024,2048,4096,8192,16384,32768,65536]
  .map(value=>({value:value*1024*1024,label:value<1024?value+" MiB":value/1024+" GiB"}));
const RAM_BUDGET_CHOICES=[32,64,128,256,512]
  .map(value=>({value:value*1024*1024,label:value+" MiB"}));
function StorageChoice({label,value,choices,disabled,onSelect}:{
  label:string;value:number;choices:{value:number;label:string}[];
  disabled:boolean;onSelect:(value:number)=>void;
}){
  return <CompactSelect className="fr-storage-choice" triggerClassName="fr-command"
    ariaLabel={label} value={value} options={choices} onChange={onSelect} disabled={disabled}
    triggerContent={<>
      <span>{label}</span><strong>{choices.find(choice=>choice.value===value)?.label??"—"}</strong>
      <ChevronDown size={11}/>
    </>}/>;
}
export function FlightRecorderWorkspace({snapshot,onInspectProcess,onOpenLiveContext,
  performanceInspection,performanceReturnAvailable,onPerformanceInspectionComplete,
  onReturnToPerformance,processInspection,processReturnAvailable,
  onProcessInspectionComplete,onReturnToProcesses}:{
  snapshot:Snapshot|null;onInspectProcess:(row:RecordedProcess)=>void;
  onOpenLiveContext?:(row:RecordedProcess,x:number,y:number,selected:readonly RecordedProcess[])=>void;
  performanceInspection?:PerformanceRecorderInspection|null;
  performanceReturnAvailable?:boolean;
  onPerformanceInspectionComplete?:(requestId:number)=>void;
  onReturnToPerformance?:()=>void;
  processInspection?:ProcessRecorderInspection|null;
  processReturnAvailable?:boolean;
  onProcessInspectionComplete?:(requestId:number)=>void;
  onReturnToProcesses?:()=>void;
}){
  const archive=useRecorderHistory();
  const archivedRange=archive.center!==null;
  const {frames:liveFrames,error,pending,health,refresh}=useFlightRecorder(true);
  const [historicalTime,setHistoricalTime]=useState("");
  const performance=usePerformanceTelemetry();
  const hardware=useHardwareTelemetry();
  const [,setView]=useWorkspacePreference("view");
  const [,setResource]=useWorkspacePreference("performanceResource");
  const [,setHardwareSensor]=useWorkspacePreference("hardwareSensor");
  const [,setHardwareDevice]=useWorkspacePreference("hardwareDevice");
  const [selectedSequence,setSelectedSequence]=useState<number|null>(()=>savedSequence);
  const [reference,setReference]=useState<RecorderFrame|null>(()=>savedReference);
  const [eventKind,setEventKind]=useState<"all"|RecorderEvent["kind"]>("all");
  const [showEvents,setShowEvents]=useState(false);
  const [showProcesses,setShowProcesses]=useState(true);
  const [eventQuery,setEventQuery]=useState("");
  const [signalNewestFirst,setSignalNewestFirst]=useState(true);
  const [selectedSignalId,setSelectedSignalId]=useState<string|null>(null);
  const [showArchiveOptions,setShowArchiveOptions]=useState(false);
  const [showTimeNavigation,setShowTimeNavigation]=useState(false);
  const [showMethod,setShowMethod]=useState(false);
  const [inspectorTab,setInspectorTab]=useState<"summary"|"devices"|"hardware"|"compare">("summary");
  const [channelPrefs,setChannelPrefs]=useState(()=>{
    try{return normalizeRecorderChannels(JSON.parse(localStorage.getItem(CHANNEL_STORAGE_KEY)??"null"));}
    catch{return DEFAULT_CHANNEL_PREFERENCES;}
  });
  useEffect(()=>{
    try{localStorage.setItem(CHANNEL_STORAGE_KEY,JSON.stringify(channelPrefs));}catch{}
  },[channelPrefs]);
  const setChannelMode=useCallback((mode:RecorderChannelMode)=>{
    setChannelPrefs(previous=>previous.mode===mode?previous:{...previous,mode});
  },[]);
  const [recordedProcessKey,setRecordedProcessKey]=useState<string|null>(null);
  const [recordedDeviceKey,setRecordedDeviceKey]=useState<string|null>(null);
  const [stackRatio,setStackRatio]=useState(()=>{
    try{
      const stored=Number(localStorage.getItem("task.recorder.stack-ratio.v1"));
      return stored>=0.28&&stored<=0.76?stored:0.60;
    }catch{return 0.60;}
  });
  const splitPaneRef=useRef<HTMLDivElement>(null);
  const timelineViewportRef=useRef<HTMLDivElement>(null);
  const splitDragRatio=useRef(stackRatio);
  const signalSearch=useRef<HTMLInputElement>(null);
  const pendingSignalFocus=useRef(false);
  const recorderRoot=useRef<HTMLElement>(null);
  const gridRef=useRef<HTMLDivElement>(null);
  const compactLayout=useRef(false);
  const activeResizeCleanup=useRef<(()=>void)|null>(null);
  const focusedProcess=useRecorderProcessFocus();
  const [span,setSpanState]=useState<60|180|360>(()=>savedSpan);
  const setSpan=useCallback((next:60|180|360)=>{
    savedSpan=next;setSpanState(next);
  },[]);
  const [windowEnd,setWindowEndState]=useState<number|null>(()=>savedWindowEnd);
  const setWindowEnd=useCallback((next:number|null)=>{
    savedWindowEnd=next;setWindowEndState(next);
  },[]);
  const [activeProcessTrace,setActiveProcessTrace]=useState<ProcessRecorderInspection|null>(null);
  const [processTraceSequence,setProcessTraceSequence]=useState<number|null>(null);
  const [processTraceWindowEnd,setProcessTraceWindowEnd]=useState<number|null>(null);
  const [processTraceSpan,setProcessTraceSpan]=useState<60|180|360>(360);
  const [processTraceSignalId,setProcessTraceSignalId]=useState<string|null>(null);
  const [processTraceReference,setProcessTraceReference]=useState<RecorderFrame|null>(null);
  const [processInspectionRetry,setProcessInspectionRetry]=useState(0);
  const trajectoryFocus=activeProcessTrace?.focus??focusedProcess;
  const processInspectionStartedAt=useRef<{requestId:number;at:number}|null>(null);
  const archived=archivedRange&&!activeProcessTrace;
  const frames=activeProcessTrace?liveFrames:(archivedRange?archive.frames:liveFrames);
  const activeSequence=activeProcessTrace?processTraceSequence:selectedSequence;
  const activeWindowEnd=activeProcessTrace?processTraceWindowEnd:windowEnd;
  const activeSpan=activeProcessTrace?processTraceSpan:span;
  const activeSignalId=activeProcessTrace?processTraceSignalId:selectedSignalId;
  const activeReference=activeProcessTrace?processTraceReference:reference;
  const [inspectionHandoffStatus,setInspectionHandoffStatus]=useState<string|null>(null);
  const viewEnd=activeWindowEnd??(activeSequence!==null?
    recorderCenterWindow(frames,activeSequence,activeSpan):null);
  const committedWindow=useRef<RecorderFrame[]|undefined>(undefined);
  const visible=useMemo(()=>recorderTimeWindow(frames,activeSpan,viewEnd,committedWindow.current),
    [frames,activeSpan,viewEnd]);
  useLayoutEffect(()=>{committedWindow.current=visible;},[visible]);
  const needsHardware=channelPrefs.mode!=="system"||inspectorTab==="hardware";
  const systemPlot=useMemo(()=>buildRecorderPlot(visible),[visible]);
  const retainedHardwareIndex=useMemo(()=>needsHardware?buildRecordedHardwareIndex(frames):undefined,
    [frames,needsHardware]);
  const hardwareIndex=useMemo(()=>retainedHardwareIndex&&windowRecordedHardwareIndex(retainedHardwareIndex,
    systemPlot,visible[0]?.recordingSession),[retainedHardwareIndex,systemPlot,visible]);
  const hardwareKeys=useMemo(()=>hardwareIndex?effectiveHardwareKeys(hardwareIndex,channelPrefs):
    channelPrefs.keys??[],[hardwareIndex,channelPrefs]);
  const changeChannel=useCallback((key:string,action:"toggle"|"up"|"down")=>{
    setChannelPrefs(previous=>{
      const keys=previous.keys??(hardwareIndex?effectiveHardwareKeys(hardwareIndex,previous):[]);
      const next=changeHardwareKey(keys,key,action);
      return {...previous,keys:next,mode:previous.mode==="system"?"combined":previous.mode};
    });
  },[hardwareIndex]);
  const resetChannels=useCallback(()=>setChannelPrefs(previous=>({...previous,keys:null})),[]);
  // Never silently substitute the newest frame for a pinned historical
  // selection that rolled out of the bounded native ring.
  const nearest=archived&&archive.center!==null&&visible.length?
    visible.reduce((best,f)=>Math.abs(f.capturedAt-archive.center!)<
      Math.abs(best.capturedAt-archive.center!)?f:best,visible[0]):null;
  const selected=activeSequence===null?(nearest??visible.at(-1)??null):
    frames.find(f=>f.sequence===activeSequence)??null;
  const following=activeSequence===null&&!archived;
  const expired=activeSequence!==null&&!selected&&frames.length>0;
  const evidenceFrames=useMemo(()=>visible.filter(f=>(f.evidence?.length??0)>0).length,[visible]);
  const choose=useCallback((sequence:number|null)=>{
    if(activeProcessTrace)setProcessTraceSignalId(null);
    else setSelectedSignalId(null);
    if(sequence===null){
      if(activeProcessTrace)setProcessTraceWindowEnd(null);
      else setWindowEnd(null);
    }else if(frames.length){
      const mono=recorderUsesMonotonic(frames);
      const currentEnd=activeWindowEnd??recorderTimelineAt(frames.at(-1)!,mono);
      const nextEnd=visible.some(frame=>frame.sequence===sequence)?currentEnd:
        recorderCenterWindow(frames,sequence,activeSpan);
      if(activeProcessTrace)setProcessTraceWindowEnd(nextEnd);
      else setWindowEnd(nextEnd);
    }
    if(activeProcessTrace)setProcessTraceSequence(sequence);
    else {savedSequence=sequence;setSelectedSequence(sequence);}
  },[activeProcessTrace,frames,activeSpan,visible,activeWindowEnd]);
  useEffect(()=>{
    const request=processInspection;
    if(!request)return;
    if(activeProcessTrace?.requestId!==request.requestId){
      processInspectionStartedAt.current={requestId:request.requestId,at:Date.now()};
      setActiveProcessTrace(request);
      setProcessTraceSequence(null);setProcessTraceWindowEnd(null);
      setProcessTraceSpan(span);setProcessTraceSignalId(null);setProcessTraceReference(null);
      return;
    }
    const started=processInspectionStartedAt.current;
    if(!started||started.requestId!==request.requestId)
      processInspectionStartedAt.current={requestId:request.requestId,at:Date.now()};
    const startedAt=processInspectionStartedAt.current?.at??Date.now();
    const newest=liveFrames.at(-1);
    if((!newest||newest.capturedAt<request.point.capturedAt)&&Date.now()-startedAt<3500){
      setInspectionHandoffStatus("Waiting for the selected process sample to reach Flight Recorder…");
      const timer=window.setTimeout(()=>setProcessInspectionRetry(value=>value+1),250);
      return()=>window.clearTimeout(timer);
    }
    const match=resolveRecorderHistoryInspection(liveFrames,request.point);
    if(!match){
      setProcessTraceSequence(null);
      setInspectionHandoffStatus(request.point.recordingSession
        ?"No retained sample from this recording session is within 3.5 seconds of the selected process sample."
        :"No live Flight Recorder sample is within 3.5 seconds of the selected process sample. Recorder session metadata was unavailable.");
      onProcessInspectionComplete?.(request.requestId);
      return;
    }
    const frame=match.frame;
    setProcessTraceSequence(frame.sequence);
    setProcessTraceWindowEnd(recorderCenterWindow(liveFrames,frame.sequence,processTraceSpan));
    const captureStatus=match.match==="exact"
      ?"Exact recorder sample · "+timeLabel(frame.capturedAt)
      :request.point.recordingSession
        ?"Nearest same-session sample is "+(match.deltaMs/1000).toFixed(1)+"s from the process sample · "+timeLabel(frame.capturedAt)
        :"Best-effort nearest sample is "+(match.deltaMs/1000).toFixed(1)+"s from the process sample · recorder session metadata unavailable";
    const membership=classifyHistoricalProcess(frame,request.focus);
    setInspectionHandoffStatus(membership.kind==="identity-mismatch"
      ?captureStatus+" · PID "+request.focus.pid+" is a different recorded process instance; its metrics are not attributed to the selected process."
      :membership.kind==="not-recorded"
        ?captureStatus+" · This process was not among the stored top-eight contributors. Missing entries do not mean zero activity or process exit."
        :captureStatus+" · The selected process identity was found in this sample.");
    onProcessInspectionComplete?.(request.requestId);
  },[processInspection?.requestId,activeProcessTrace?.requestId,liveFrames,
    processInspectionRetry,span,processTraceSpan,onProcessInspectionComplete]);
  useEffect(()=>{
    const request=focusedProcess;
    if(archived||request?.source==="process"||!request?.requestId
      ||request.requestId<=lastCompositionInspectionRequest||!frames.length)return;
    // Wait for the requested generation, rather than navigating to a
    // newer unrelated frame while the native history worker catches up.
    if(request.inspectSequence &&
      frames.at(-1)!.sequence < request.inspectSequence)return;
    lastCompositionInspectionRequest=request.requestId;
    const observed=resolveRecorderInspection(frames,request.inspectSequence,request.inspectAt);
    if(!observed){
      setInspectionHandoffStatus(
        "The requested composition timestamp is outside the retained Flight Recorder window.");
      return;
    }
    // Composition retains every sampled process; this older forensic view
    // retains only eight leaders per metric. Do not imply its limited process
    // list proves an unlisted process had no activity.
    setInspectionHandoffStatus(matchingHistoricalProcess(observed,request)?null:
      "Process found in Resource Composition, but not recorded among this Flight Recorder sample's top contributors.");
    choose(observed.sequence);
  },[archived,focusedProcess,frames,choose]);
  useEffect(()=>{
     const request=performanceInspection;
     if(!request)return;
     let active=true;
    setInspectionHandoffStatus("Finding the requested " + request.resourceName + " sample in Flight Recorder…");
     void archive.inspect(request.point.capturedAt,request.point.recordingSession).then(rows=>{
       if(!active)return;
       if(rows===null){
         setInspectionHandoffStatus(null);
         onPerformanceInspectionComplete?.(request.requestId);
         return;
       }
       const match=resolvePerformanceRecorderInspection(rows,request.point);
      if(!match){
        setInspectionHandoffStatus("No retained Flight Recorder sample is within 3.5 seconds of " +
          request.resourceName + " at " + timeLabel(request.point.capturedAt) + ".");
      }else{
        const frame=match.frame;
        savedSequence=frame.sequence;
        setSelectedSignalId(null);setSelectedSequence(frame.sequence);
        setWindowEnd(recorderCenterWindow(rows,frame.sequence,span));
        setInspectionHandoffStatus(match.match==="exact"
          ?"Exact Performance sample matched · " + request.resourceName + " · " + timeLabel(frame.capturedAt)
          :"Nearest retained sample is " + (match.deltaMs/1000).toFixed(1) +
            "s from the Performance point · " + timeLabel(frame.capturedAt));
      }
      onPerformanceInspectionComplete?.(request.requestId);
    });
    return()=>{active=false;};
  },[performanceInspection?.requestId,archive.inspect,span,onPerformanceInspectionComplete]);
  const pinReference=()=>{
    if(!selected)return;
    if(activeProcessTrace)setProcessTraceReference(selected);
    else {savedReference=selected;setReference(selected);}
  };
  const clearReference=()=>{
    if(activeProcessTrace)setProcessTraceReference(null);
    else {savedReference=null;setReference(null);}
  };
  const events=useMemo(()=>detectRecorderEvents(visible),[visible]);
  const selectedSignal=events.find(event=>event.id===activeSignalId&&
    event.sequence===selected?.sequence)??null;
  const selectedEvents=useMemo(()=>{
    const filtered=filterRecorderEvents(events,eventKind,eventQuery,timeLabel);
    return signalNewestFirst?[...filtered].reverse():filtered;
  },[events,eventKind,eventQuery,signalNewestFirst]);
  const correlated=useMemo(()=>selected?correlateRecordedFrame(
    selected,performance.histories,hardware.history):[],
    [selected,performance.histories,hardware.history]);
  const clockDrift=selected?(selected.evidence??[]).reduce((maximum,reading)=>{
    const difference=recorderWallClockDriftMs(selected,reading);
    return difference===null?maximum:Math.max(maximum,Math.abs(difference));
  },0):0;
  const inspect=(item:CorrelatedReading)=>{
    if(item.group==="Hardware"){
      const parent=hardware.history[item.id]?.parent;
      if(parent)setHardwareDevice(parent.startsWith("nvml:")?parent:(item.id.startsWith("lhm:")?"lhm:":"ohm:")+parent);
      setHardwareSensor(item.id);
      setView("hardware");
    }
    else{setResource(item.id);setView("performance");}
  };
  const canInspect=(item:CorrelatedReading)=>{
    if(item.group==="Disk")return performance.disks.snapshot?.disks.some(
      disk=>"disk:"+disk.instance===item.id)??false;
    if(item.group==="Network")return performance.devices.snapshot?.networkAdapters.some(
      adapter=>"net:"+adapter.name===item.id)??false;
    if(item.group==="GPU")return (
      performance.nvidia.snapshot?.status==="ready"&&
        performance.nvidia.snapshot.devices.some(gpu=>"gpu:"+(gpu.uuid??gpu.index)===item.id)
      ||performance.wddm.snapshot?.status==="ready"&&
        performance.wddm.snapshot.adapters.some(gpu=>"gpu:wddm:"+gpu.id===item.id));
    if(item.id.startsWith("nvml:"))
      return performance.nvidia.snapshot?.status==="ready"&&
        performance.nvidia.snapshot.devices.some(gpu=>item.id.startsWith(
          "nvml:"+(gpu.uuid||gpu.name+"#"+gpu.index)+"/"))||false;
    return hardware.snapshot?.status==="ready"&&hardware.snapshot.sensors.some(
      sensor=>(hardware.snapshot?.source==="LibreHardwareMonitor WMI"?"lhm:":"ohm:")+sensor.id===item.id)||false;
  };
  const exportCase=(scope:ExportScope)=>{
    if(!selected||!nativeRuntime)return;
    saveRecorderExport(makeRecorderExport(visible,selected,events,correlated,scope));
  };
  const leaveProcessTrace=()=>{
    if(!activeProcessTrace)return;
    const requestId=activeProcessTrace.requestId;
    setActiveProcessTrace(null);setProcessTraceSequence(null);setProcessTraceWindowEnd(null);
    setProcessTraceSignalId(null);setProcessTraceReference(null);setInspectionHandoffStatus(null);
    onProcessInspectionComplete?.(requestId);
  };
  const goLive=()=>{
    if(activeProcessTrace){
      onProcessInspectionComplete?.(activeProcessTrace.requestId);
      setActiveProcessTrace(null);setProcessTraceSequence(null);setProcessTraceWindowEnd(null);
    }
    archive.live();savedSequence=null;setSelectedSequence(null);setWindowEnd(null);
    void refresh(true);
  };
  const openTimelineAt=useCallback((at?:number)=>{
    const target=at??archive.status?.newestAt;
    if(target!=null&&Number.isSafeInteger(target)&&target>=0){
      if(activeProcessTrace){
        onProcessInspectionComplete?.(activeProcessTrace.requestId);
        setActiveProcessTrace(null);setProcessTraceSequence(null);setProcessTraceWindowEnd(null);
      }
      savedSequence=null;setSelectedSequence(null);setWindowEnd(null);
      setHistoricalTime(localDateInput(target));void archive.inspect(target);
    }
  },[archive.inspect,archive.status?.newestAt,activeProcessTrace,onProcessInspectionComplete]);
  useEffect(()=>{
    const root=recorderRoot.current;
    if(!root||typeof ResizeObserver==="undefined")return;
    const observer=new ResizeObserver(entries=>{
      const width=entries[0]?.contentRect.width??root.clientWidth;
      const compact=width<=890;
      // A tool window should not open underneath an obstructing overlay.
      // Once opened by the user, the explorer stays open until they close it.
      if(compact&&!compactLayout.current)setShowEvents(false);
      compactLayout.current=compact;
    });
    observer.observe(root);
    return()=>observer.disconnect();
  },[]);
  useEffect(()=>{
    const grid=gridRef.current;
    if(!grid)return;
    try{
      const persisted=JSON.parse(localStorage.getItem("task.flightRecorder.panes.v1")||"null");
      if(Number.isFinite(persisted?.signals))
        grid.style.setProperty("--fr-explorer-width",
          Math.max(166,Math.min(348,persisted.signals))+"px");
      if(Number.isFinite(persisted?.inspector))
        grid.style.setProperty("--fr-inspector-width",
          Math.max(258,Math.min(468,persisted.inspector))+"px");
    }catch{/* Private browser profiles may disallow localStorage. */}
  },[]);
  useEffect(()=>()=>activeResizeCleanup.current?.(),[]);
  const resizePane=(pane:RecorderPane,amount:number)=>{
    const grid=gridRef.current;
    if(!grid)return;
    const explorer=grid.querySelector<HTMLElement>(".fr-signal-rail")?.offsetWidth??0;
    const inspector=grid.querySelector<HTMLElement>(".fr-workbench-inspector")?.offsetWidth??0;
    const current=pane==="signals"?explorer:inspector;
    const other=pane==="signals"?inspector:showEvents?explorer:0;
    const next=boundedRecorderPane(pane,current+amount,grid.clientWidth,other);
    grid.style.setProperty(pane==="signals"?"--fr-explorer-width":"--fr-inspector-width",
      next+"px");
    return next;
  };
  const savePaneSize=(pane:RecorderPane,value:number)=>{
    try{
      const key="task.flightRecorder.panes.v1";
      const prior=JSON.parse(localStorage.getItem(key)||"{}") as Record<string,number>;
      localStorage.setItem(key,JSON.stringify({...prior,[pane]:value}));
    }catch{/* Pane remains resized for this session when storage is unavailable. */}
  };
  const beginPaneResize=(pane:RecorderPane,event:React.PointerEvent<HTMLDivElement>)=>{
    if(event.button!==0||!gridRef.current)return;
    event.preventDefault();
    const grid=gridRef.current;
    const bounds=grid.getBoundingClientRect();
    if(bounds.width<=890)return;
    const initial=pane==="signals"?
      grid.querySelector<HTMLElement>(".fr-signal-rail")?.offsetWidth??212:
      grid.querySelector<HTMLElement>(".fr-workbench-inspector")?.offsetWidth??320;
    const x=event.clientX;
    let final=initial;
    const onMove=(move:PointerEvent)=>{
      const delta=(move.clientX-x)*(pane==="signals"?1:-1);
      const other=pane==="signals"?
        grid.querySelector<HTMLElement>(".fr-workbench-inspector")?.offsetWidth??320:
        showEvents?grid.querySelector<HTMLElement>(".fr-signal-rail")?.offsetWidth??212:0;
      final=boundedRecorderPane(pane,initial+delta,grid.clientWidth,other);
      grid.style.setProperty(pane==="signals"?"--fr-explorer-width":"--fr-inspector-width",
        final+"px");
    };
    const oldCursor=document.body.style.cursor,oldSelect=document.body.style.userSelect;
    document.body.style.cursor="col-resize";
    document.body.style.userSelect="none";
    const onEnd=()=>{
      document.removeEventListener("pointermove",onMove);
      document.removeEventListener("pointerup",onEnd);
      document.removeEventListener("pointercancel",onEnd);
      document.body.style.cursor=oldCursor;
      document.body.style.userSelect=oldSelect;
      savePaneSize(pane,final);
      activeResizeCleanup.current=null;
    };
    activeResizeCleanup.current?.();
    activeResizeCleanup.current=onEnd;
    document.addEventListener("pointermove",onMove);
    document.addEventListener("pointerup",onEnd);
    document.addEventListener("pointercancel",onEnd);
  };
  const paneSeparatorKey=(pane:RecorderPane,event:React.KeyboardEvent<HTMLDivElement>)=>{
    if(event.key!=="ArrowLeft"&&event.key!=="ArrowRight")return;
    event.preventDefault();
    const delta=(event.key==="ArrowRight"?1:-1)*(pane==="signals"?1:-1)*
      (event.shiftKey?32:12);
    const result=resizePane(pane,delta);
    if(result!==undefined)savePaneSize(pane,result);
  };
  const updateSplitFromPointer=(clientY:number)=>{
    const container=splitPaneRef.current;
    if(!container)return;
    const bounds=container.getBoundingClientRect();
    const height=Math.max(1,bounds.height-6);
    const minTop=Math.min(185,height*0.46);
    const minBottom=Math.min(175,height*0.46);
    const top=Math.max(minTop,Math.min(height-minBottom,clientY-bounds.top));
    const ratio=Math.max(0.28,Math.min(0.76,top/height));
    splitDragRatio.current=ratio;
    container.style.setProperty("--fr-trace-share",(ratio*100).toFixed(3)+"%");
  };
  const commitSplit=()=>{
    const ratio=splitDragRatio.current;
    setStackRatio(ratio);
    try{localStorage.setItem("task.recorder.stack-ratio.v1",String(ratio));}
    catch{ /* In-memory split still works. */ }
  };
  const splitKeyboard=(event:React.KeyboardEvent<HTMLDivElement>)=>{
    if(!["ArrowUp","ArrowDown","Home","End"].includes(event.key))return;
    event.preventDefault();event.stopPropagation();
    const next=event.key==="Home"?0.28:event.key==="End"?0.76:
      Math.max(0.28,Math.min(0.76,splitDragRatio.current+
        (event.key==="ArrowDown"?1:-1)*(event.shiftKey?0.10:0.04)));
    splitDragRatio.current=next;
    splitPaneRef.current?.style.setProperty("--fr-trace-share",(next*100).toFixed(3)+"%");
    commitSplit();
  };
  const workbenchKeys=(event:React.KeyboardEvent<HTMLElement>)=>{
    if(event.target instanceof Element&&event.target.closest(".task-desktop-menu"))return;
    if((event.ctrlKey||event.metaKey)&&event.key.toLowerCase()==="f"){
      if (event.target instanceof Element && event.target.closest(".wb-search")) return;
      event.preventDefault();
      if(showEvents){
        // setShowEvents(true) is a no-op when the explorer is already open,
        // so the mount-only focus effect would never run again.
        signalSearch.current?.focus();
        signalSearch.current?.select();
      }else{
        pendingSignalFocus.current=true;
        setShowEvents(true);
      }
      return;
    }
    if(event.key!=="Escape")return;
    if(showTimeNavigation){
      event.preventDefault();setShowTimeNavigation(false);event.stopPropagation();
    }
    else if(showArchiveOptions){
      event.preventDefault();setShowArchiveOptions(false);event.stopPropagation();
    }
    else if(showMethod){
      event.preventDefault();setShowMethod(false);event.stopPropagation();
    }
  };
  const tabItems=[
    {key:"summary" as const,label:"Summary"},
    {key:"devices" as const,label:"Devices"},
    {key:"hardware" as const,label:"Hardware"},
    {key:"compare" as const,label:"Compare"},
  ];
  const eventFilters=["all","cpu","memory","io","disk","gpu","thermal",
    "growth","sampler","gap","cadence"] as const;
  const eventFilterLabel=(kind:typeof eventFilters[number])=>
    kind==="all"?"All signals":kind==="io"?"I/O":kind==="gpu"?"GPU":
      kind.charAt(0).toUpperCase()+kind.slice(1);
  const selectedProcess=useMemo(()=>{
    if(!selected||!recordedProcessKey)return null;
    const candidates=[...selected.topCpu,...selected.topMemory??[],...selected.topIo];
    return candidates.find(row=>recordedProcessIdentity(row)===recordedProcessKey)??null;
  },[selected,recordedProcessKey]);
  const verifiedLiveProcess=selectedProcess?findCurrentIdentity(selectedProcess,snapshot?.rows??[]):null;
  useEffect(()=>{
    if(showEvents&&pendingSignalFocus.current){
      pendingSignalFocus.current=false;
      signalSearch.current?.focus();
      signalSearch.current?.select();
    }
  },[showEvents]);
  useEffect(()=>{
    if(showProcesses&&timelineViewportRef.current)
      timelineViewportRef.current.scrollTop=0;
  },[showProcesses]);
  const stepHistorical=(delta:number)=>{
    if(!frames.length)return;
    const index=frames.findIndex(frame=>frame.sequence===selected?.sequence);
    const next=Math.max(0,Math.min(frames.length-1,(index<0?frames.length-1:index)+delta));
    choose(frames[next].sequence);
  };
  const inspectorTime=selected?new Date(selected.capturedAt).toLocaleString():"No sample";
  const inspectorKeys=(event:React.KeyboardEvent<HTMLDivElement>)=>{
    if(event.key!=="ArrowRight"&&event.key!=="ArrowLeft"&&event.key!=="Home"&&event.key!=="End")return;
    const index=tabItems.findIndex(tab=>tab.key===inspectorTab);
    const next=event.key==="Home"?0:event.key==="End"?tabItems.length-1:
      (index+(event.key==="ArrowRight"?1:tabItems.length-1))%tabItems.length;
    setInspectorTab(tabItems[next].key);
    const target=event.currentTarget.querySelectorAll<HTMLButtonElement>("[role=tab]")[next];
    target?.focus();
    event.preventDefault();
  };
  return <section ref={recorderRoot} className="flight-recorder-workspace"
    aria-label="Flight recorder" onKeyDownCapture={workbenchKeys}>
    <header className="fr-workbench-header">
      <div className="fr-workbench-title">
        <History size={16} aria-hidden="true"/>
        <h1>Flight Recorder</h1>
        <span className={cn("fr-source-state",nativeRuntime&&"connected")}>
          <span className="health-dot"/>
          {!nativeRuntime?"Preview":archive.status?.diskEnabled?"Saving locally":"RAM only"}
        </span>
      </div>
      <div className="fr-toolbar" aria-label="Flight Recorder actions">
         {performanceReturnAvailable&&<button type="button" className="fr-command"
           aria-label="Return to Performance" title="Return to the inspected Performance resource and sample"
           onClick={onReturnToPerformance}><ChevronLeft size={13}/> Performance</button>}
         {processReturnAvailable&&<button type="button" className="fr-command"
           aria-label="Return to Processes" title="Return to the selected process and its Processes view"
           onClick={onReturnToProcesses}><ChevronLeft size={13}/> Processes</button>}
         {activeProcessTrace&&<button type="button" className="fr-command"
           aria-label={archivedRange?"Back to retained view":"Back to recorder view"}
           title="Restore the Flight Recorder view that was open before Trace"
           onClick={leaveProcessTrace}><ChevronLeft size={13}/> {archivedRange?"Retained view":"Recorder view"}</button>}
         <button type="button" className={cn("fr-command",following&&"fr-command-active")}
          aria-pressed={following} title="Follow the newest captured frame"
          onClick={goLive}><RotateCcw size={13}/> Live</button>
        <button type="button" className={cn("fr-command",showTimeNavigation&&"fr-command-active")}
          aria-expanded={showTimeNavigation}
          title="Go to a specific historical recording timestamp"
          onClick={()=>setShowTimeNavigation(v=>!v)}>
          <CalendarDays size={13}/> Go to time</button>
        <button type="button" className="fr-command fr-icon-command"
          aria-label="Refresh recorder" title="Refresh recorded frames"
          disabled={pending||archive.busy||!nativeRuntime}
          onClick={()=>archived&&archive.center!==null?
            void archive.inspect(archive.center):void refresh(true)}>
          <RefreshCw size={13}/></button>
        <button type="button" className="fr-command fr-export-command"
          disabled={!selected||!nativeRuntime} onClick={()=>exportCase("incident")}
          title="Export selected timestamp and 30 seconds of recorded context in either direction">
          <Download size={13}/> Export incident</button>
        <DesktopMenuButton className="fr-command fr-icon-command"
          label="More recorder actions" menuLabel="Recorder actions" title="Recording and export options"
          items={()=>[
            {id:"recording-options",label:"Recording options",icon:Database,run:()=>setShowArchiveOptions(v=>!v)},
            {id:"export-window",label:"Export visible window",icon:Download,disabled:!selected||!nativeRuntime,run:()=>exportCase("window")},
            {id:"capture-diagnostics",label:"Capture diagnostics",icon:Info,run:()=>setShowMethod(v=>!v)},
          ]}><MoreHorizontal size={16}/></DesktopMenuButton>
      </div>
    </header>
    {inspectionHandoffStatus&&<div role="status" className="fr-source-state">
      {inspectionHandoffStatus}
    </div>}
    <div className="fr-facts" aria-label="Recorder session status">
      <div><span>View</span><strong>{following?"Following live":
        archived?"Retained time range":"Inspecting history"}</strong></div>
      <div><span>Time</span><strong>{selected?timeLabel(selected.capturedAt):"—"}</strong></div>
      <div><span>Frames</span><strong>{frames.length.toLocaleString()}
        <small>{archived?" in range":"/ 360"}</small></strong></div>
      <div><span>Signals</span><strong>{events.length}</strong></div>
      <div><span>Source coverage</span><strong>{evidenceFrames}
        <small> / {visible.length}</small></strong></div>
      <div><span>RAM / disk</span><strong>{archive.status?
        bytes(archive.status.ramBytes)+" / "+bytes(archive.status.diskBytes):
        nativeRuntime?"—":"Preview"}</strong></div>
    </div>
    {showTimeNavigation&&<nav className="fr-archive-navigator" aria-label="Timeline navigation">
      <strong><Clock3 size={12}/> Jump to time</strong>
      <input type="datetime-local" aria-label="Flight Recorder timestamp"
        value={historicalTime} onChange={e=>setHistoricalTime(e.target.value)}/>
      <button type="button" disabled={validHistoricalTime(historicalTime)===null||archive.busy}
        onClick={()=>{
          const at=validHistoricalTime(historicalTime);
          if(at!==null)openTimelineAt(at);
        }}>Go</button>
      <button type="button" disabled={archive.status?.newestAt==null||archive.busy}
        onClick={()=>openTimelineAt(archive.status?.newestAt??undefined)}>
        <History size={12}/> Newest retained</button>
      <button type="button" disabled={!archived||archive.busy}
        onClick={()=>archive.center!==null&&openTimelineAt(archive.center-180_000)}>
        <ChevronLeft size={12}/> Earlier</button>
      <button type="button" disabled={!archived||archive.busy}
        onClick={()=>archive.center!==null&&openTimelineAt(archive.center+180_000)}>
        Later <ChevronRight size={12}/></button>
      <small>{archived?"Recording continues while this time range is inspected":
        "RAM and optional local history share the same timeline"}</small>
    </nav>}
    {showArchiveOptions&&<div className="fr-storage-bar" aria-label="Flight Recorder storage settings">
      <div className="fr-storage-summary"><Database size={14}/>
        <span><strong>{archive.status?.diskEnabled?"Local disk history on":"Local disk history off"}</strong>
          {" · "+(archive.status?.diskFrames??0).toLocaleString()+" disk frames"}
          {" · "+bytes(archive.status?.diskBytes??0)+" / "+bytes(archive.status?.diskCapBytes??0)}
          {" · RAM "+bytes(archive.status?.ramBytes??0)+" / "+bytes(archive.status?.ramBudgetBytes??0)}</span>
      </div>
      <div className="fr-storage-controls">
        <StorageChoice label="Disk retention" value={archive.settings?.retentionHours??0}
          choices={RETENTION_CHOICES} disabled={!nativeRuntime||archive.busy||!archive.settings}
          onSelect={retentionHours=>archive.settings&&void archive.setSettings({
            ...archive.settings,retentionHours})}/>
        <StorageChoice label="Disk cap" value={archive.settings?.diskCapBytes??0}
          choices={DISK_CAP_CHOICES} disabled={!nativeRuntime||archive.busy||!archive.settings}
          onSelect={diskCapBytes=>archive.settings&&void archive.setSettings({
            ...archive.settings,diskCapBytes})}/>
        <StorageChoice label="RAM budget" value={archive.settings?.ramBudgetBytes??0}
          choices={RAM_BUDGET_CHOICES} disabled={!nativeRuntime||archive.busy||!archive.settings}
          onSelect={ramBudgetBytes=>archive.settings&&void archive.setSettings({
            ...archive.settings,ramBudgetBytes})}/>
        <button type="button" aria-pressed={archive.status?.diskEnabled??false}
          disabled={!nativeRuntime||archive.busy||!archive.status}
          onClick={()=>void archive.enable(!archive.status?.diskEnabled)}>
          {archive.status?.diskEnabled?"Stop saving to disk":"Enable local history"}</button>
        <button type="button" disabled={!nativeRuntime||archive.busy||
          (archive.status?.diskFrames??0)===0}
          onClick={()=>{
            if(window.confirm("Clear all stored Flight Recorder history from this PC? This cannot be undone."))
              void archive.clear();
          }}><Trash2 size={12}/> Clear stored history</button>
      </div>
      <span className="fr-storage-privacy">
        Opt-in. RAM and local disk remain separate bounded budgets. Disabling local history stops new disk writes and keeps stored blocks.
        {archive.status?.oldestAt!=null&&archive.status.newestAt!=null&&
          " Retained coverage: "+new Date(archive.status.oldestAt).toLocaleString()+
          " – "+new Date(archive.status.newestAt).toLocaleString()+"."}
      </span>
    </div>}
    {!activeProcessTrace&&archive.error&&<div className="fr-notice" role="alert">{archive.error}</div>}
    {!activeProcessTrace&&archive.clamped&&<div className="fr-notice" role="status">
       <Info size={13}/> Requested time was outside retained coverage; the range was moved to the nearest retained boundary.</div>}
    {!activeProcessTrace&&archive.truncated&&<div className="fr-notice" role="status">
       <Info size={13}/> This range reached a bounded read limit. Choose another time to load a different window.</div>}
    {!activeProcessTrace&&archive.multiSessionRange&&<div className="fr-notice" role="status">
      <Info size={13}/> Multiple recording sessions overlap this clock range. Showing the session nearest the requested time; session identities and sample sequences remain separate.</div>}
    {!activeProcessTrace&&archive.gaps.length>0&&<div className="fr-notice" role="status">
      <Info size={13}/> {archive.gaps.length} observed sequence gap{archive.gaps.length===1?"":"s"} in this range:
      {" "+archive.gaps.slice(0,3).map(gap=>
        timeLabel(gap.startAt)+"–"+timeLabel(gap.endAt)+
        (gap.missingFrames!==null?" ("+gap.missingFrames+" frames missing)":"")+
        " · "+gap.reason).join("; ")}
      {archive.gaps.length>3?"; and "+(archive.gaps.length-3)+" more":""}</div>}
    {archive.status?.lastError&&<div className="fr-notice" role="alert">
      Disk recording problem: {archive.status.lastError}. Live process monitoring continues.</div>}
    {error&&<div role="alert" className="fr-notice">History collection unavailable: {error}</div>}
    {!nativeRuntime&&<div className="fr-notice" role="status"><Info size={13}/>
      Historical measurements require the native Windows recorder; preview does not fabricate data.</div>}
    {clockDrift>2000&&<div className="fr-notice" role="status">
      <Info size={13}/> Wall-clock and monotonic offsets differ by
      {" "+(clockDrift/1000).toFixed(1)+" seconds"}. Monotonic source timing is authoritative.</div>}
    {expired&&!archived&&<div className="fr-notice" role="status">
       <Info size={13}/> Sample #{activeSequence} was evicted from RAM.
      <button type="button" onClick={()=>choose(null)}>Follow latest</button></div>}
    <div ref={gridRef} className={cn("fr-workbench-grid",!showEvents&&"fr-events-hidden")}>
       {showEvents&&<>
       <aside className="fr-events fr-signal-rail" aria-label="Recording signals">
        <div className="fr-rail-heading"><strong><Activity size={13}/> Signals</strong>
          <span>{selectedEvents.length} / {events.length}</span></div>
        <SearchField className="fr-signal-search" label="Search recorder signals"
        suggestions={offer => events.forEach(e => {
          if (eventKind === "all" || e.kind === eventKind) {
            offer(e.title, "Signal", e.kind);
            offer(e.kind, "Signal type");
          }
        })}
          placeholder="Search signals…" searchType="search" inputRef={signalSearch} clearLabel="Clear signal search" value={eventQuery} onChange={setEventQuery}/>
        <div className="fr-signal-filters">
          {(["all","cpu","memory","io"] as const).map(kind=>
            <button key={kind} type="button" aria-pressed={eventKind===kind}
              onClick={()=>setEventKind(kind)}>
              {kind==="all"?"All":kind==="io"?"I/O":eventFilterLabel(kind)}</button>)}
          <DesktopMenuButton label="More signal filters" menuLabel="Additional signal filters"
            pressed={!["all","cpu","memory","io"].includes(eventKind)}
            initialActionId={eventKind}
            items={()=>eventFilters.slice(4).map(kind=>({
              id:kind,label:eventFilterLabel(kind),radio:true,checked:eventKind===kind,run:()=>setEventKind(kind),
            }))}><SlidersHorizontal size={12}/><ChevronDown size={10}/></DesktopMenuButton>
        </div>
         <div className="fr-signal-columns" aria-label="Signal list columns">
           <span>Signal</span>
           <button type="button" aria-label={"Sort signals by time, "+(signalNewestFirst?"newest first":"oldest first")}
             title="Toggle chronological order" onClick={()=>setSignalNewestFirst(v=>!v)}>
             Time {signalNewestFirst?<ArrowDown size={11}/>:<ArrowUp size={11}/>}
           </button>
         </div>
          <RecordedSignalList events={selectedEvents} selectedSequence={selected?.sequence??null}
            selectedSignalId={activeSignalId}
            onSelect={event=>{
              choose(event.sequence);
              if(activeProcessTrace)setProcessTraceSignalId(event.id);
              else setSelectedSignalId(event.id);
              setInspectorTab("summary");
            }}
           emptyText={events.length?"No signals match these filters.":
             "No threshold signals in this window."}/>
        <div className="fr-rail-footer">
          <span title="Only observed source values are considered">Measured signals</span>
          <button type="button" onClick={()=>{setEventKind("all");setEventQuery("");}}>
            Reset filters</button>
        </div>
      </aside>
      <div className="fr-pane-splitter fr-left-splitter" role="separator"
        aria-label="Resize signal explorer" aria-orientation="vertical"
        tabIndex={0} onPointerDown={event=>beginPaneResize("signals",event)}
        onKeyDown={event=>paneSeparatorKey("signals",event)}/>
       </>}
      <main className={cn("fr-workbench-center",showProcesses&&"fr-workbench-processes-mode")}
        aria-label="Recording timeline and historical processes">
        <div className="fr-workbench-strip">
          <button type="button" className="fr-pane-toggle" aria-label={showEvents?
            "Hide signal explorer":"Show signal explorer"} aria-pressed={showEvents}
            title={showEvents?"Hide signal explorer":"Show signal explorer"}
            onClick={()=>setShowEvents(v=>!v)}>
            {showEvents?<PanelLeftClose size={14}/>:<PanelLeftOpen size={14}/>}</button>
          <div className="fr-window-buttons" role="group" aria-label="Recorder history window">
             {([60,180,360] as const).map(sec=><button type="button" key={sec}
                aria-pressed={activeSpan===sec} onClick={()=>{
                  const nextEnd=!following&&selected?
                    recorderCenterWindow(frames,selected.sequence,sec):null;
                  if(activeProcessTrace){setProcessTraceSpan(sec);setProcessTraceWindowEnd(nextEnd);}
                  else {setSpan(sec);setWindowEnd(nextEnd);}
                }}>
              {sec===60?"1 min":sec===180?"3 min":archived?"6 min":"Full window"}</button>)}
          </div>
           {showProcesses&&<div className="fr-frame-steppers" role="group" aria-label="Navigate recorded process samples">
             <button type="button" aria-label="Previous recorded frame" disabled={!selected||selected.sequence===frames[0]?.sequence}
               onClick={()=>stepHistorical(-1)}><ChevronLeft size={14}/></button>
             <button type="button" aria-label="Next recorded frame" disabled={!selected||selected.sequence===frames.at(-1)?.sequence}
               onClick={()=>stepHistorical(1)}><ChevronRight size={14}/></button>
           </div>}
           <span className="fr-workbench-selection" title={inspectorTime}>
            {selected?new Date(selected.capturedAt).toLocaleString():"Awaiting samples"}
          </span>
        </div>
         <div ref={splitPaneRef}
           className={cn("fr-workbench-body",showProcesses&&"fr-workbench-stacked")}
           style={{"--fr-trace-share":(stackRatio*100)+"%"} as React.CSSProperties}>
          <ScrollView label="Recording timeline" className="fr-workbench-scroller"
           viewportRef={timelineViewportRef} viewportClassName="fr-workbench-scroll">
          <div className="fr-workbench-content">
<RecorderTimeline frames={visible} selected={selected} events={events}
             systemPlot={systemPlot}
             mode={channelPrefs.mode} hardwareIndex={hardwareIndex} hardwareKeys={hardwareKeys}
             onMode={setChannelMode} onChannels={()=>setInspectorTab("hardware")}
             onPick={choose} showProcesses={showProcesses}
             onToggleProcesses={()=>setShowProcesses(value=>!value)}
             onPinReference={()=>{pinReference();setInspectorTab("compare");}}
              hasReference={activeReference!==null}/>
           {trajectoryFocus&&<FlightRecorderTrajectory frames={visible}
             selectedSequence={selected?.sequence??null} onSelect={choose}
             focus={trajectoryFocus}
             onClearFocus={activeProcessTrace?leaveProcessTrace:undefined}/>} 
            </div>
          </ScrollView>
          {showProcesses&&<>
            <div className="fr-horizontal-splitter" role="separator" tabIndex={0}
              aria-orientation="horizontal" aria-label="Resize recording timeline and historical process list"
              aria-valuemin={28} aria-valuemax={76} aria-valuenow={Math.round(stackRatio*100)}
              aria-valuetext={"Timeline "+Math.round(stackRatio*100)+"%, processes "+Math.round((1-stackRatio)*100)+"%"}
              onPointerDown={event=>{
                if(event.button!==0)return;
                event.preventDefault();
                event.currentTarget.setPointerCapture(event.pointerId);
                updateSplitFromPointer(event.clientY);
              }}
              onPointerMove={event=>{
                if(event.currentTarget.hasPointerCapture(event.pointerId))
                  updateSplitFromPointer(event.clientY);
              }}
              onPointerUp={event=>{
                if(!event.currentTarget.hasPointerCapture(event.pointerId))return;
                updateSplitFromPointer(event.clientY);
                event.currentTarget.releasePointerCapture(event.pointerId);
                commitSplit();
              }}
              onPointerCancel={event=>{
                if(event.currentTarget.hasPointerCapture(event.pointerId))
                  event.currentTarget.releasePointerCapture(event.pointerId);
                commitSplit();
              }}
              onKeyDown={splitKeyboard}/>
            <RecordedProcessTable frame={selected} frames={frames} following={following}
              live={snapshot} selectedKey={recordedProcessKey}
               onSelect={setRecordedProcessKey} onInspectLive={onInspectProcess}
               onTrace={focusRecorderProcess} onOpenLiveContext={onOpenLiveContext}/>
          </>}
          </div>
        </main>
      <div className="fr-pane-splitter fr-right-splitter" role="separator"
        aria-label="Resize inspector" aria-orientation="vertical"
        tabIndex={0} onPointerDown={event=>beginPaneResize("inspector",event)}
        onKeyDown={event=>paneSeparatorKey("inspector",event)}/>
      <aside className="fr-workbench-inspector" aria-label="Historical sample inspector">
        <div className="fr-inspector-heading">
          <strong>Inspector</strong>
          <time title={inspectorTime}>{selected?timeLabel(selected.capturedAt):"No sample"}</time>
        </div>
        <div className="fr-inspector-tabs" role="tablist"
          aria-label="Historical inspector panels" onKeyDown={inspectorKeys}>
          {tabItems.map(tab=><button key={tab.key} type="button" role="tab"
            id={"fr-tab-"+tab.key}
            aria-controls={inspectorTab===tab.key?"fr-panel-"+tab.key:undefined}
            aria-selected={inspectorTab===tab.key}
            tabIndex={inspectorTab===tab.key?0:-1}
            onClick={()=>setInspectorTab(tab.key)}>{tab.label}</button>)}
        </div>
        <ScrollView label="Recorder inspector" className="fr-inspector-scroller"
          viewportClassName="fr-inspector-scroll">
          <div role="tabpanel" id={"fr-panel-"+inspectorTab}
            aria-labelledby={"fr-tab-"+inspectorTab} tabIndex={0}>
           {inspectorTab==="summary"&&selectedSignal&&<section className="fr-inspection fr-signal-details">
             <div className="fr-section-heading"><strong>Selected signal</strong>
               <span>{timeLabel(selectedSignal.capturedAt)}</span></div>
             <strong className="fr-signal-details-title">{selectedSignal.title}</strong>
             <p>{selectedSignal.description}</p>
             <DetailField label="Type">{eventFilterLabel(selectedSignal.kind)}</DetailField>
             <DetailField label="Recorded measurement">{selectedSignal.unit==="%"?
               percent(selectedSignal.value):selectedSignal.unit==="B/s"?
                 rate(selectedSignal.value):selectedSignal.unit==="B"?
                   bytes(selectedSignal.value):selectedSignal.value.toLocaleString(undefined,
                     {maximumFractionDigits:1})+" "+selectedSignal.unit}</DetailField>
           </section>}
           {inspectorTab==="summary"&&<section className="fr-inspection">
            <div className="fr-section-heading"><strong>At selected sample</strong>
              <span>{selected?.recordingSession?"Saved session":"Native capture"}</span></div>
            {selected?<><div className="fr-metrics">
              <div><span>CPU time</span><strong>{percent(systemCpuValue(selected))}</strong></div>
              <div><span>Processor utility</span><strong>{!Number.isFinite(selected.cpuUtilityPercent)?
                "Unavailable":percent(selected.cpuUtilityPercent!)}</strong></div>
              {Number.isFinite(selected.cpuUtilityPercent)&&<div><span>Utility observation</span>
                <strong>{selected.cpuUtilityObservation
                  ? new Date(selected.cpuUtilityObservation.observedAt).toLocaleTimeString()+" · "+selected.cpuUtilityObservation.intervalMs+" ms"
                  : "Legacy / unqualified"}</strong></div>}
              <div><span>Physical memory</span><strong>{bytes(selected.usedMemory)}
                <small> / {bytes(selected.totalMemory)}</small></strong></div>
              <div><span>Process I/O</span><strong>{rate(selected.totalIoBytesPerSec)}</strong></div>
              <div><span>Processes</span><strong>{selected.processCount}</strong></div>
              <div><span>Sampler duration</span><strong>{selected.durationMs} ms</strong></div>
            </div><div className="fr-secondary-metrics">
              <span>Available memory <strong>{selected.availableMemoryBytes==null?"—":
                bytes(selected.availableMemoryBytes)}</strong></span>
              <span>Committed <strong>{selected.committedBytes==null?"—":
                bytes(selected.committedBytes)}</strong></span>
              <span>Threads <strong>{selected.threadCount??"—"}</strong></span>
              <span>Handles <strong>{selected.handleCount??"—"}</strong></span>
              <span>Read I/O <strong>{selected.readBytesPerSec==null?"—":
                rate(selected.readBytesPerSec)}</strong></span>
              <span>Write I/O <strong>{selected.writtenBytesPerSec==null?"—":
                rate(selected.writtenBytesPerSec)}</strong></span>
            </div></>:<div className="fr-empty">Choose a recorded frame in the timeline.</div>}
            <div className="fr-inspector-source">
              <Info size={12}/> Values are captured observations. Source timestamps may differ.
            </div>
          </section>}
          {inspectorTab==="summary"&&showProcesses&&<section className="fr-inspector-processes fr-recorded-inspector">
            <div className="fr-section-heading"><strong>Recorded process details</strong></div>
            {selectedProcess?<div className="fr-recorded-process-details">
              <header><ProcessIcon executable={selectedProcess.executable} name={selectedProcess.name}/>
                <span><strong>{selectedProcess.name}</strong>
                  <small>PID {selectedProcess.pid} · {verifiedLiveProcess?"Running · identity verified":"Historical only"}</small></span>
              </header>
              <DetailField label="CPU time">{percent(selectedProcess.cpu)}</DetailField>
              <DetailField label={selected?.memoryKind==="resident"?"Resident memory":
                selected?.memoryKind==="private"?"Private memory":"Recorded memory"}>
                {Number.isFinite(selectedProcess.memory)&&selectedProcess.memory>=0?
                  bytes(selectedProcess.memory):"—"}
              </DetailField>
              <DetailField label="Process I/O">{Number.isFinite(selectedProcess.ioBytesPerSec)?
                rate(selectedProcess.ioBytesPerSec):"—"}</DetailField>
              <DetailField label="Started">{new Date(selectedProcess.startedAt*1000).toLocaleString()}</DetailField>
              <DetailField label="Capture">{selected?timeLabel(selected.capturedAt):"—"}</DetailField>
              <div className="fr-recorded-actions">
                <button type="button" onClick={()=>focusRecorderProcess(selectedProcess)}>
                  <History size={13}/> Trace process
                </button>
                <button type="button" disabled={!verifiedLiveProcess}
                  title={verifiedLiveProcess?"Open verified running process":
                    "This historical process is not verified as the same live process instance"}
                  onClick={()=>onInspectProcess(selectedProcess)}>
                  <ArrowRight size={13}/> Inspect live
                </button>
              </div>
              <p className="fr-inspector-hint">Only observed top-eight process leaders are
                recorded. PID alone never establishes a live identity match.</p>
            </div>:<p className="fr-empty">Select a recorded process row to inspect its measurements.</p>}
          </section>}
          {inspectorTab==="hardware"&&hardwareIndex&&<RecordedHardwarePanel frames={visible} selected={selected}
            plot={systemPlot}
            index={hardwareIndex} channelKeys={hardwareKeys} automatic={channelPrefs.keys===null}
            onChannelChange={changeChannel} onResetChannels={resetChannels}/>}
           {inspectorTab==="devices"&&<RecordedDeviceList matched={correlated}
             frames={visible} recordingSession={selected?.recordingSession}
             selectedKey={recordedDeviceKey} onSelect={setRecordedDeviceKey}
            onInspect={inspect} canInspect={canInspect}/>}
          {inspectorTab==="compare"&&<FlightRecorderComparison
             reference={activeReference} selected={selected}
            onPin={pinReference} onClear={clearReference}/>}
          </div>
        </ScrollView>
      </aside>
    </div>
    <footer className="fr-workbench-footer">
      <span><Activity size={12}/> {archived?"Inspecting retained time":"Capture continues"}
        {" · RAM "+(archive.status?.ramFrames??0).toLocaleString()+" frames"}
        {" · disk "+(archive.status?.diskFrames??0).toLocaleString()+" frames"}
        {" · "+(archive.status?.droppedForBackpressure??0)+" recorder drops"}</span>
      <button type="button" onClick={()=>setShowMethod(v=>!v)}
        aria-expanded={showMethod}><Info size={12}/> Diagnostics</button>
      <button type="button" onClick={()=>setShowArchiveOptions(v=>!v)}
        aria-expanded={showArchiveOptions}><Database size={12}/> Storage</button>
    </footer>
    {showMethod&&<div className="fr-method-drawer" role="region"
      aria-label="Capture and provenance diagnostics">
      <div className="fr-health" aria-label="Native recorder reliability">
        <span className="fr-health-label"><Activity size={12}/> Capture integrity</span>
        <span>Backpressure drops <strong>{health?
          health.droppedForBackpressure.toLocaleString():"—"}</strong></span>
        <span>Buffer rollovers <strong>{health?
          health.overwrittenFrames.toLocaleString():"—"}</strong></span>
        <span>Recorded total <strong>{health?
          health.totalRecorded.toLocaleString():"—"}</strong></span>
        <span>Clock alignment <strong>{clockDrift>2000?"Discrepancy":
          selected?.capturedMonoMs?"Monotonic mode":"Legacy wall time"}</strong></span>
        {health?.workerDisconnected&&<span className="fr-health-warning" role="alert">
          History worker disconnected; live monitoring continues</span>}
      </div>
      <p>Correlation indicates temporal proximity, not causation. Independent device
        sources keep their own timestamps and generation IDs. Missing readings
        are not inferred. Process I/O includes operations unrelated to physical disks.
        Local recording is opt-in and no ETW trace is created.</p>
    </div>}
  </section>;
}

