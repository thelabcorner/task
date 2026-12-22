import {useCallback,useEffect,useRef,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {nativeRuntime} from "../hooks/use-monitor";
import {busyRecorderFrame,type RecorderFrame} from "./flight-recorder-model";
import {prefetchRecordedProcessIcons} from "./process-icons";
import {createLatestRequest} from "./latest-request";

export interface RecorderSettings{
  diskEnabled:boolean;
  retentionHours:number;
  diskCapBytes:number;
  ramBudgetBytes:number;
}
export interface RecorderStatus{
  diskEnabled:boolean;retentionHours:number;diskCapBytes:number;ramBudgetBytes:number;
  ramBytes:number;ramFrames:number;ramBlocks:number;
  diskBytes:number;diskFrames:number;diskBlocks:number;
  oldestAt:number|null;newestAt:number|null;
  droppedForBackpressure:number;pendingFrames:number;lastError:string|null;
}
export interface RecorderGap{
  recordingSession:string;startAt:number;endAt:number;reason:string;missingFrames:number|null;
}
interface RecorderRange{
  frames:RecorderFrame[];gaps:RecorderGap[];
  oldestAt:number|null;newestAt:number|null;truncated:boolean;
}
// Status is intentionally low-frequency. Range decoding is a user navigation
// request and shares the same native RAM+disk index as the live tail.
const STATUS_PERIOD=30_000;
let savedHistoricalCenter:number|null=null;
let savedHistoricalSession:string|null=null;
// Shared across remounts: an abandoned native decode may still be running.
const rangeReader=createLatestRequest<RecorderRange>();

export function useRecorderHistory(){
  const [status,setStatus]=useState<RecorderStatus|null>(null);
  const statusRef=useRef<RecorderStatus|null>(null);
  const [settings,setSettingsState]=useState<RecorderSettings|null>(null);
  const [frames,setFrames]=useState<RecorderFrame[]>([]);
  const [gaps,setGaps]=useState<RecorderGap[]>([]);
  const [error,setError]=useState<string|null>(null);
  const [busy,setBusy]=useState(false);
  const [center,setCenter]=useState<number|null>(()=>savedHistoricalCenter);
  const [recordingSession,setRecordingSession]=useState<string|null>(()=>savedHistoricalSession);
  const [clamped,setClamped]=useState(false);
   const [multiSessionRange,setMultiSessionRange]=useState(false);
   const [truncated,setTruncated]=useState(false);
   const pending=useRef(0);

  const update=useCallback(async()=>{
    if(!nativeRuntime)return;
    try{
      const [nextStatus,nextSettings]=await Promise.all([
        invoke<RecorderStatus>("get_pcodec_recorder_status"),
        invoke<RecorderSettings>("get_pcodec_recorder_settings"),
      ]);
      statusRef.current=nextStatus;setStatus(nextStatus);setSettingsState(nextSettings);
      setError(null);
    }catch(e){setError("Flight Recorder status unavailable: "+String(e));}
  },[]);

  const inspect=useCallback(async(at:number,recordingSession?:string):Promise<RecorderFrame[]|null>=>{
    if(!nativeRuntime||!Number.isSafeInteger(at)||at<0)return [];
    const serial=++pending.current;
    const currentStatus=statusRef.current;
    const oldest=currentStatus?.oldestAt??null,newest=currentStatus?.newestAt??null;
    const target=oldest!==null&&newest!==null?Math.max(oldest,Math.min(newest,at)):at;
    setBusy(true);setError(null);setClamped(target!==at);setTruncated(false);
    try{
       const range=await rangeReader.submit(()=>invoke<RecorderRange>("get_recorder_range",{
         startAt:Math.max(0,target-180_000),endAt:target+180_000,limit:360,
       }));
       if(!range||serial!==pending.current)return null;
      const sessions=[...new Set(range.frames.map(frame=>frame.recordingSession).filter(
        (session):session is string=>typeof session==="string"&&session.length>0))];
      const nearest=range.frames.reduce<RecorderFrame|null>((best,frame)=>
        !best||Math.abs(frame.capturedAt-target)<Math.abs(best.capturedAt-target)?frame:best,null);
      const requestedSession=typeof recordingSession==="string"&&recordingSession.length>0
        ?recordingSession:undefined;
      const chosenSession=requestedSession??nearest?.recordingSession;
      savedHistoricalSession=chosenSession??null;setRecordingSession(savedHistoricalSession);
      const selectedRows=range.frames.filter(frame=>!chosenSession||frame.recordingSession===chosenSession)
        .map(busyRecorderFrame);
      const selectedGaps=(range.gaps??[]).filter(gap=>
        !chosenSession||gap.recordingSession===chosenSession);
      prefetchRecordedProcessIcons(selectedRows.slice(-8));
      setFrames(selectedRows);setGaps(selectedGaps);
      setMultiSessionRange(sessions.length>1);setTruncated(range.truncated);
      savedHistoricalCenter=target;setCenter(target);
       if(!selectedRows.length){
         setError(requestedSession&&!sessions.includes(requestedSession)
           ?"The requested Flight Recorder session is no longer retained."
           :"No retained samples are available near that time.");
       }
       // Keep status refresh out of the range-query busy window. The status timer
       // and this request may overlap without delaying historical navigation.
       void update();
       return selectedRows;
      }catch(e){
        if(serial!==pending.current)return null;
        setError("Timeline range query failed: "+String(e));
        return [];
      }finally{if(serial===pending.current)setBusy(false);}
   },[update]);

  useEffect(()=>{
    if(!nativeRuntime)return;
    void update();
    const timer=window.setInterval(()=>{if(!document.hidden)void update();},STATUS_PERIOD);
     if(savedHistoricalCenter!==null)
       void inspect(savedHistoricalCenter,savedHistoricalSession??undefined);
     return()=>{window.clearInterval(timer);++pending.current;rangeReader.cancelPending();};
  },[update,inspect]);

  const setSettings=useCallback(async(next:RecorderSettings)=>{
    if(!nativeRuntime)return;
    setBusy(true);setError(null);
    try{
      const nextStatus=await invoke<RecorderStatus>("set_pcodec_recorder_settings",{settings:next});
      statusRef.current=nextStatus;setStatus(nextStatus);setSettingsState(next);
    }catch(e){setError("Could not update recorder settings: "+String(e));}
    finally{setBusy(false);}
  },[]);
  const enable=useCallback(async(next:boolean)=>{
    if(!settings)return;
    await setSettings({...settings,diskEnabled:next});
  },[settings,setSettings]);
  const clear=useCallback(async()=>{
    if(!nativeRuntime)return;
    ++pending.current;rangeReader.cancelPending();
    setBusy(true);setError(null);
    try{
      const nextStatus=await invoke<RecorderStatus>("clear_pcodec_recorder_history");
      statusRef.current=nextStatus;setStatus(nextStatus);
       savedHistoricalCenter=null;savedHistoricalSession=null;
       setCenter(null);setRecordingSession(null);setFrames([]);setGaps([]);
       setMultiSessionRange(false);setTruncated(false);
     }catch(e){setError("Could not clear stored Flight Recorder history: "+String(e));}
    finally{setBusy(false);}
  },[]);
  const live=useCallback(()=>{
      ++pending.current;rangeReader.cancelPending();savedHistoricalCenter=null;savedHistoricalSession=null;
     setCenter(null);setRecordingSession(null);
     setFrames([]);setGaps([]);setClamped(false);setMultiSessionRange(false);setTruncated(false);
    setError(null);setBusy(false);
  },[]);
   return {status,settings,frames,gaps,center,recordingSession,clamped,multiSessionRange,truncated,error,busy,
    enable,setSettings,clear,inspect,live,update};
}
