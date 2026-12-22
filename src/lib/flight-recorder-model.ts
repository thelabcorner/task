import type {RecordedHardwareSnapshot} from "./recorded-hardware-history";

export interface RecordedProcess {
  pid:number;startedAt:number;creationTicks?:string|null;
  name:string;executable?:string|null;cpu:number;memory:number;ioBytesPerSec:number;
  parentPid?:number|null;cpuReady?:boolean;cycleCpu?:number|null;
  workingSet?:number|null;virtualMemory?:number|null;
  readBytesPerSec?:number|null;writtenBytesPerSec?:number|null;
  readBytesTotal?:number|null;writtenBytesTotal?:number|null;
  threadCount?:number|null;handleCount?:number|null;
  basePriority?:number|null;sessionId?:number|null;pageFaults?:number|null;
  peakWorkingSet?:number|null;peakVirtualMemory?:number|null;
}
export interface RecorderFrame {
  sequence:number;capturedAt:number;
  recordingSession?:string;
  capturedMonoMs?:number;
  cpu:number;cpuUtilityPercent?:number|null;
  systemCpuReady?:boolean|null;systemCpuSource?:string|null;
  systemCpuObservation?:{observedAt:number;observedMonoMs:number;intervalMs:number}|null;
  systemCpuWindowAligned?:boolean|null;
  cpuUtilityObservation?:{observedAt:number;observedMonoMs:number;intervalMs:number}|null;
  memoryKind?:"private"|"resident"|"unavailable";
  usedMemory:number;totalMemory:number;
  processCount:number;threadCount?:number|null;handleCount?:number|null;
  availableMemoryBytes?:number|null;committedBytes?:number|null;
  commitLimitBytes?:number|null;
  durationMs:number;totalIoBytesPerSec:number;
  reducedCadence?:boolean;
  readBytesPerSec?:number;writtenBytesPerSec?:number;
  topCpu:RecordedProcess[];topIo:RecordedProcess[];
  topMemory?:RecordedProcess[];
  /** Presentation correction for legacy recorded leaders containing PID 0.
   * The source archive and captured processCount remain unchanged; an
   * evicted top-K busy contributor cannot be recovered from that record. */
  legacyIdleExcluded?:true;
  /** Independently timestamped native evidence, collected by the optional
   * history worker; unaffected by renderer chart-cache lifetimes. */
   evidence?:RecordedEvidence[];
   /** Original OHM/NVML source generations: exhaustive sensors at native
    * acquisition timestamps, sparse to avoid duplicating process frames. */
   hardwareSnapshots?:RecordedHardwareSnapshot[];
 }
export interface RecordedEvidence {
  id:string;name:string;group:"Disk"|"Network"|"Hardware"|"GPU";
  unit:string;value:number;at:number;source:string;
  monoAtMs?:number;
  sourceSequence?:number;
}
/** Preserve the recorded system sample, but never display the idle
 * pseudo-process as a consumer. Corrected native frames retain identity. */
export function busyRecorderFrame(frame:RecorderFrame):RecorderFrame{
  if(![frame.topCpu,frame.topIo,frame.topMemory??[]].some(
    leaders=>leaders.some(row=>row.pid===0)))return frame;
  return {...frame,legacyIdleExcluded:true,
    topCpu:frame.topCpu.filter(row=>row.pid!==0),
    topIo:frame.topIo.filter(row=>row.pid!==0),
    topMemory:frame.topMemory?.filter(row=>row.pid!==0)};
}
/** The process and each native provider share one per-process Instant epoch.
 * An observed monotonic timestamp is stronger than wall clock for joins;
 * legacy frames without both counters fall back to wall time.
 */
export function recorderOffsetMs(frame:RecorderFrame,
  point:Pick<RecordedEvidence,"at"|"monoAtMs">):number{
  if(Number.isFinite(frame.capturedMonoMs)&&
    Number.isFinite(point.monoAtMs)&&
    (frame.capturedMonoMs??0)>0&&(point.monoAtMs??0)>0)
    return point.monoAtMs!-frame.capturedMonoMs!;
  return point.at-frame.capturedAt;
}
export function recorderWallClockDriftMs(frame:RecorderFrame,
  point:Pick<RecordedEvidence,"at"|"monoAtMs">):number|null{
  if(!Number.isFinite(point.at)||!Number.isFinite(frame.capturedAt)||
    !Number.isFinite(point.monoAtMs)||!Number.isFinite(frame.capturedMonoMs)||
    (point.monoAtMs??0)<=0||(frame.capturedMonoMs??0)<=0)return null;
  return (point.at-frame.capturedAt)-
    (point.monoAtMs!-frame.capturedMonoMs!);
}
export type RecorderEvent={
  id:string;sequence:number;capturedAt:number;
  kind:"cpu"|"memory"|"io"|"sampler"|"gap"|"cadence"|"disk"|"gpu"|"thermal"|"growth";
  title:string;description:string;value:number;unit:string;
};
/** Detection is evidence-only: absolute thresholds, no causality claims.
 * Each returned event is tied to an actually captured system frame.
 */
export function detectRecorderEvents(frames:readonly RecorderFrame[]):RecorderEvent[]{
  const found:RecorderEvent[]=[];
  const priorEvidence=new Map<string,{at:number;value:number}>();
  const memoryBaselines=new Map<string,{at:number;bytes:number}>();
  for(let i=0;i<frames.length;i++){
    const f=frames[i],prev=frames[i-1];
    const emit=(kind:RecorderEvent["kind"],title:string,description:string,value:number,unit:string)=>
      found.push({id:f.sequence+":"+kind,sequence:f.sequence,capturedAt:f.capturedAt,
        kind,title,description,value,unit});
    // A window beginning above threshold is not evidence of when the
    // threshold was crossed. Emit transitions only with two observed frames.
    if(prev&&f.systemCpuReady!==false&&prev.systemCpuReady!==false&&f.cpu>=85 && prev.cpu<85){
      emit("cpu","High CPU time","Whole-system CPU time crossed 85%.",f.cpu,"%");
    }
    const mem=f.totalMemory>0?f.usedMemory/f.totalMemory*100:NaN;
    const previousMem=prev&&prev.totalMemory>0?prev.usedMemory/prev.totalMemory*100:NaN;
    if(prev&&Number.isFinite(mem)&&mem>=90&&Number.isFinite(previousMem)&&previousMem<90){
      emit("memory","High physical memory","Physical memory occupancy crossed 90%.",mem,"%");
    }
    if(prev&&f.totalIoBytesPerSec>=100*1024*1024 &&
      prev.totalIoBytesPerSec<100*1024*1024){
      emit("io","High process I/O","Combined process I/O reached 100 MiB/s. This is not physical disk throughput.",
        f.totalIoBytesPerSec,"B/s");
    }
    if(prev&&f.durationMs>=250&&prev.durationMs<250){
      emit("sampler","Slow native sample","Process sampler duration exceeded 250 ms.",f.durationMs,"ms");
    }
    const tick=(f.capturedMonoMs??0)>0?f.capturedMonoMs!:f.capturedAt;
    for(const process of f.topMemory??[]){
      if(process.pid===0||!Number.isFinite(process.memory)||process.memory<0)continue;
      const id=process.pid+":"+(process.creationTicks
        ?"creation:"+process.creationTicks:"start:"+process.startedAt);
      const baseline=memoryBaselines.get(id);
      const elapsed=baseline?tick-baseline.at:0;
      if(!baseline||elapsed<=0||elapsed>60000||
        process.memory<baseline.bytes){
        memoryBaselines.set(id,{at:tick,bytes:process.memory});
        continue;
      }
      const increase=process.memory-baseline.bytes;
      if(increase>=256*1024*1024){
        const resident=f.memoryKind==="resident";
        found.push({id:f.sequence+":growth:"+id,sequence:f.sequence,
          capturedAt:f.capturedAt,kind:"growth",
          title:resident?"Resident working-set increase":"Private working-set increase",
          description:process.name+" (PID "+process.pid+") grew by "+
            (increase/(1024*1024)).toFixed(0)+
            " MiB in its "+(resident?"resident":"private")+
            " working set across observed top-memory samples. Not proof of a memory leak.",
          value:increase,unit:"B"});
        memoryBaselines.set(id,{at:tick,bytes:process.memory});
      }
    }
    const interval=prev&&Number.isFinite(prev.capturedMonoMs)&&
      Number.isFinite(f.capturedMonoMs)&&(prev.capturedMonoMs??0)>0&&
      (f.capturedMonoMs??0)>0
      ?f.capturedMonoMs!-prev.capturedMonoMs!
      :prev?f.capturedAt-prev.capturedAt:0;
    if(prev&&interval>6000){
      const reduced=prev.reducedCadence===true||f.reducedCadence===true;
      emit(reduced?"cadence":"gap",reduced?"Reduced recording cadence":"Collection gap",
        (reduced?"Expected low-power history interval while Task was minimized: ":
          "No native history frame for ")+
        (interval/1000).toFixed(1)+" seconds.",
        interval,"ms");
    }
    for(const item of f.evidence??[]){
      const threshold=item.group==="Disk"&&item.unit==="%"&&
        item.name.includes("· Active")?95:
        item.group==="GPU"&&item.unit==="%"?95:
        item.group==="Hardware"&&item.unit==="°C"&&
        /(?:^|[\\/])(?:amd|intel)?cpu(?:[\\/]|$)/i.test(item.name)?90:null;
      if(threshold===null||!Number.isFinite(item.value)||
        !Number.isFinite(item.at)||Math.abs(recorderOffsetMs(f,item))>3500)continue;
      const identity=item.group+":"+item.id+":"+item.name;
      const previous=priorEvidence.get(identity);
      const observedTime=Number.isFinite(item.monoAtMs)&&
        (item.monoAtMs??0)>0?item.monoAtMs!:item.at;
      if(previous&&observedTime<=previous.at)continue;
      priorEvidence.set(identity,{at:observedTime,value:item.value});
      if(!previous||observedTime-previous.at>10_000||
        previous.value>=threshold||item.value<threshold)continue;
      const kind=item.group==="Disk"?"disk":item.group==="GPU"?"gpu":"thermal";
      const title=kind==="disk"?"High physical disk active time":
        kind==="gpu"?"High GPU utilization":"High CPU sensor temperature";
      const description=item.name+" crossed "+threshold+
        (item.unit==="%"?"%":" °C")+". This is a threshold observation, not proof of a fault.";
      found.push({id:f.sequence+":"+kind+":"+item.id,sequence:f.sequence,
        capturedAt:item.at,kind,title,description,value:item.value,unit:item.unit});
    }
  }
  // History is ordered by native generation; a manual wall-clock correction
  // must never reshuffle previously observed incident chronology.
  return found.sort((a,b)=>b.sequence-a.sequence||b.capturedAt-a.capturedAt).slice(0,150);
}
/** Never confuse current process at a recycled PID with the historical one. */
export function findCurrentIdentity<T extends {pid:number;startedAt:number;creationTicks?:string|null}>(
  row:RecordedProcess,current:readonly T[]
):T|null{
  if(row.pid===0)return null;
  return current.find(item=>item.pid===row.pid &&
    (row.creationTicks&&item.creationTicks
      ?row.creationTicks===item.creationTicks
      :(!row.creationTicks&&!item.creationTicks&&row.startedAt===item.startedAt)))??null;
}
export function mergeRecorderFrames(
  old:readonly RecorderFrame[],fresh:readonly RecorderFrame[],limit=360
):readonly RecorderFrame[]{
  if(!fresh.length)return old;
  const last=old.at(-1)?.sequence??0;
  const valid=fresh.filter((f,i)=>f.sequence>last&&Number.isFinite(f.capturedAt)&&
    (i===0||f.sequence>fresh[i-1].sequence));
  if(!valid.length)return old;
  // Valid additions are beyond the immutable retained tail. Copy only the
  // retained suffix and normalize only additions that survive the cap.
  if(!Number.isInteger(limit)||limit<=0)return [...old.filter(frame=>frame.sequence<valid[0].sequence),...valid.map(busyRecorderFrame)].slice(-limit);
  const additions=valid.slice(-limit).map(busyRecorderFrame);
  const keep=Math.max(0,limit-additions.length);
  return keep?[...old.slice(-keep),...additions]:additions;
}
