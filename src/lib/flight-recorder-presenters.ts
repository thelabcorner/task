import type {RecorderFrame,RecordedProcess} from "./flight-recorder-model";
import type {ProcessRow,SortKey} from "./processes";

/** One native frame retains only its top-8 per metric, not the complete roster.
 * Merge the three observed leader sets by exact native process identity, never PID alone.
 * Do NOT assign a fictitious read/write split or pretend unrecorded fields exist. */
export function recordedProcessRows(frame:RecorderFrame|null):ProcessRow[]{
  if(!frame)return [];
  const found=new Map<string,ProcessRow>();
  for(const source of [frame.topCpu,frame.topMemory??[],frame.topIo]){
    for(const process of source){
      if(!Number.isSafeInteger(process.pid)||process.pid<=0||
        !Number.isFinite(process.startedAt)||!process.name)continue;
      const identity=recordedProcessIdentity(process);
      if(found.has(identity))continue;
      const finite=(value:number,nonnegative=false)=>
        Number.isFinite(value)&&(!nonnegative||value>=0)?value:NaN;
      found.set(identity,{
        pid:process.pid,
         parentPid:process.parentPid??null,
        name:process.name,startedAt:process.startedAt,
        creationTicks:process.creationTicks,
        executable:process.executable??null, // Optional for older archived frames.
         cpu:finite(process.cpu,true),
         cpuReady:process.cpuReady,
         cycleCpu:process.cycleCpu??null,
         memory:frame.memoryKind==="unavailable"?NaN:finite(process.memory,true),
         recordedIoBytesPerSec:finite(process.ioBytesPerSec,true),
         virtualMemory:process.virtualMemory==null?NaN:finite(process.virtualMemory,true),
         workingSet:process.workingSet??null,
         readBytesPerSec:process.readBytesPerSec==null?NaN:finite(process.readBytesPerSec,true),
         writtenBytesPerSec:process.writtenBytesPerSec==null?NaN:finite(process.writtenBytesPerSec,true),
         readBytesTotal:process.readBytesTotal??undefined,
         writtenBytesTotal:process.writtenBytesTotal??undefined,
         threadCount:process.threadCount,handleCount:process.handleCount,
         basePriority:process.basePriority,sessionId:process.sessionId,
         pageFaults:process.pageFaults,
         peakWorkingSet:process.peakWorkingSet,peakVirtualMemory:process.peakVirtualMemory,
      });
    }
  }
  return [...found.values()];
}

export function recordedProcessIdentity(row:Pick<RecordedProcess,
  "pid"|"startedAt"|"creationTicks">):string{
  return row.pid+":"+(row.creationTicks??row.startedAt);
}

const recordedNumber=(value:unknown,nonnegative=false):number=>
  typeof value==="number"&&Number.isFinite(value)&&(!nonnegative||value>=0)?value:Number.NaN;
function recordedCreationOrder(a:ProcessRow,b:ProcessRow):number{
  const clean=(value:string|null|undefined):string|null=>{
    if(typeof value!=="string"||!value)return null;
    for(let index=0;index<value.length;index++){
      const code=value.charCodeAt(index);
      if(code<48||code>57)return null;
    }
    let start=0;
    while(start<value.length-1&&value.charCodeAt(start)===48)start++;
    return value.slice(start);
  };
  const left=clean(a.creationTicks),right=clean(b.creationTicks);
  if(left!==null&&right!==null){
    if(left.length!==right.length)return left.length<right.length?-1:1;
    return left<right?-1:left>right?1:0;
  }
  return a.startedAt<b.startedAt?-1:a.startedAt>b.startedAt?1:0;
}
function recordedIdentityOrder(a:ProcessRow,b:ProcessRow):number{
  return (a.pid<b.pid?-1:a.pid>b.pid?1:0)||recordedCreationOrder(a,b);
}

/** Processes column sorting over genuinely stored historical values.
 * Unlike live rows, historical process I/O has no fabricated read/write split.
 * Missing measurements always remain below measured values, in both directions. */
export function compareRecordedRows(a:ProcessRow,b:ProcessRow,
  key:SortKey,descending:boolean):number{
  if(key==="name"||key==="executable"){
    const order=(key==="name"?a.name:a.executable??"").localeCompare(
      key==="name"?b.name:b.executable??"");
    return (descending?-order:order)||recordedIdentityOrder(a,b);
  }
  if(key==="startedAt"){
    const order=recordedCreationOrder(a,b);
    return (descending?-order:order)||recordedIdentityOrder(a,b);
  }
  if(key==="uptime"){
    const order=-recordedCreationOrder(a,b);
    return (descending?-order:order)||recordedIdentityOrder(a,b);
  }
  const value=(row:ProcessRow):number=>{
    switch(key){
      case "cpu":return row.cpuReady===false?Number.NaN:recordedNumber(row.cpu,true);
      case "ioBytesPerSec":return recordedNumber(row.recordedIoBytesPerSec,true);
      case "ioBytesTotal":{
        const read=recordedNumber(row.readBytesTotal,true);
        const written=recordedNumber(row.writtenBytesTotal,true);
        return Number.isFinite(read)&&Number.isFinite(written)?read+written:Number.NaN;
      }
      case "memoryPercent":return recordedNumber(row.memory,true);
      case "readBytesPerSec":case "writtenBytesPerSec":
      case "cycleCpu":case "memory":case "virtualMemory":
      case "workingSet":case "readBytesTotal":case "writtenBytesTotal":
      case "threadCount":case "handleCount":
      case "sessionId":case "pageFaults":case "peakWorkingSet":
      case "peakVirtualMemory":return recordedNumber(row[key] as number,true);
      case "pid":case "parentPid":
      case "basePriority":return recordedNumber(row[key] as number);
      default:return Number.NaN;
    }
  };
  const left=value(a),right=value(b);
  const leftReady=Number.isFinite(left);
  const rightReady=Number.isFinite(right);
  if(leftReady!==rightReady)return leftReady?-1:1;
  const delta=leftReady&&rightReady?(left<right?-1:left>right?1:0):0;
  return (descending?-delta:delta)||recordedIdentityOrder(a,b);
}
