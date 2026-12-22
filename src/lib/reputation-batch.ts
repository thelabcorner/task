/**
 * Serialized, opt-in Sigcheck orchestration. Neither the sampler nor VT cell
 * renderer makes requests. Only this bounded coordinator owns automatic work.
 *
 * A "batch" is eight prepared process identities, never eight simultaneous
 * remote lookups. We intentionally leave headroom below VT public API limits.
 */
import { processKey, type ProcessRow } from "./processes.ts";
import { getProcessReputation, setProcessReputation, setReputationWorkState } from "./process-reputation-store.ts";

export const VT_BATCH_SIZE = 8;
export const VT_MIN_START_INTERVAL_MS = 22_000;
export const VT_MAX_DAILY_REQUESTS = 400;
export type SigcheckReport = {
  sha256:string;found:boolean;malicious:number;suspicious:number;
  engineTotal:number;cacheHit?:boolean;
};
export type AutoReputationStats = {
  checked:number;failed:number;pending:number;running:boolean;
  stoppedReason:string|null;
};
const EMPTY_STATS:AutoReputationStats={checked:0,failed:0,pending:0,running:false,stoppedReason:null};
export function utcDay(now:number):number { return Math.floor(now/86_400_000); }

export function nextReputationBatch(
  rows:readonly ProcessRow[], seen:ReadonlySet<string>, cursor:number, limit=VT_BATCH_SIZE,
):{batch:ProcessRow[];cursor:number} {
  if(!rows.length || limit<=0)return {batch:[],cursor:0};
  const batch:ProcessRow[]=[];
  let index=cursor%rows.length, visited=0;
  while(visited<rows.length && batch.length<limit){
    const row=rows[index];
    const key=processKey(row);
    if(row.pid>4&&Number.isSafeInteger(row.startedAt)&&row.startedAt>0 &&
      typeof row.creationTicks==="string" && /^\d+$/.test(row.creationTicks) &&
      row.executable && !seen.has(key) && !getProcessReputation(key)) batch.push(row);
    index=(index+1)%rows.length;
    visited++;
  }
  return {batch,cursor:index};
}

export class AutoReputationCoordinator {
  private enabled=false;
  private rows:readonly ProcessRow[]=[];
  private priority:readonly ProcessRow[]=[];
  private cursor=0;
  private queue:ProcessRow[]=[];
  private seen=new Set<string>();
  private timer:ReturnType<typeof setTimeout>|null=null;
  private busy=false;
  private activeIdentity:string|null=null;
  private generation=0;
  private lastStartedAt=-Infinity;
  private day=utcDay(Date.now());
  private requestsToday=0;
  private checked=0;
  private failed=0;
  private stoppedReason:string|null=null;
  private readonly query:(row:ProcessRow)=>Promise<SigcheckReport>;
  private readonly notify:(status:AutoReputationStats)=>void;
  private readonly now:()=>number;
  private readonly schedule:(callback:()=>void,ms:number)=>ReturnType<typeof setTimeout>;
  private readonly unschedule:(handle:ReturnType<typeof setTimeout>)=>void;
  constructor(
    query:(row:ProcessRow)=>Promise<SigcheckReport>,
    notify:(status:AutoReputationStats)=>void=()=>{},
    now:()=>number=()=>Date.now(),
    schedule:(callback:()=>void,ms:number)=>ReturnType<typeof setTimeout>=setTimeout,
    unschedule:(handle:ReturnType<typeof setTimeout>)=>void=clearTimeout,
  ) {
    this.query=query;this.notify=notify;this.now=now;
    // WebView timer APIs require the Window/global receiver. These wrappers
    // preserve that receiver when the coordinator later invokes them as fields.
    this.schedule=(callback,ms)=>schedule.call(globalThis,callback,ms);
    this.unschedule=handle=>unschedule.call(globalThis,handle);
  }

  get stats():AutoReputationStats{
    return {...EMPTY_STATS,checked:this.checked,failed:this.failed,
      pending:this.queue.length+(this.busy?1:0),running:this.enabled,stoppedReason:this.stoppedReason};
  }
  private emit(){this.notify(this.stats);}
  update(enabled:boolean,rows:readonly ProcessRow[]){
    if(!enabled){this.stop();return;}
    if(!this.enabled){this.enabled=true;this.stoppedReason=null;this.cursor=0;this.generation++;}
    this.rows=rows;
    this.drive();
  }
  /** User-triggered recovery after a provider failure. Native budgets and
   * rate limits are never reset by this operation. */
  retry(){
    this.stoppedReason=null;this.seen.clear();this.cursor=0;
    if(this.enabled)this.drive();
    this.emit();
  }
  /** A virtual viewport supplies at most a few dozen rows. No React state,
   * new timers, or full-roster scans on every scroll frame. */
  prioritize(rows:readonly ProcessRow[]){
    this.priority=rows;
    if(this.enabled&&!this.busy&&this.timer===null)this.drive();
  }
  stop(){
    if(!this.enabled&&!this.queue.length)return;
    this.enabled=false;this.generation++;
    this.priority=[];
    if(this.timer!==null){this.unschedule(this.timer);this.timer=null;}
    for(const row of this.queue)setReputationWorkState(processKey(row),null);
    if(this.activeIdentity)setReputationWorkState(this.activeIdentity,null);
    this.queue=[];
    // An already running Sigcheck lookup cannot be recalled; its completion
    // is ignored after cancellation and no further requests are dispatched.
    this.emit();
  }
  private drive(){
    if(!this.enabled||this.busy||this.timer!==null||this.stoppedReason)return;
    if(utcDay(this.now())!==this.day){this.day=utcDay(this.now());this.requestsToday=0;this.seen.clear();}
    if(this.requestsToday>=VT_MAX_DAILY_REQUESTS){
      this.stoppedReason="Automatic daily safety budget reached (400 queries).";
      this.emit();return;
    }
    if(!this.queue.length){
      const next=nextReputationBatch(this.rows,this.seen,this.cursor);
      this.queue=next.batch;this.cursor=next.cursor;
      for(const row of this.queue)setReputationWorkState(processKey(row),{status:"queued"});
      if(!this.queue.length){this.emit();return;}
    }
    const delay=Math.max(0,this.lastStartedAt+VT_MIN_START_INTERVAL_MS-this.now());
    if(delay>0){this.timer=this.schedule(()=>{this.timer=null;this.drive();},delay);this.emit();return;}
    // Move at most one visible, unexamined process to the head of the next
    // serial batch. Never reorder already in-flight lookups.
    const preferred=this.priority.find(row=>{
      const key=processKey(row);
      return row.pid>4&&!!row.executable&&typeof row.creationTicks==="string"&&
        /^\d+$/.test(row.creationTicks)&&!this.seen.has(key)&&!getProcessReputation(key);
    });
    if(preferred){
      const preferredKey=processKey(preferred);
      const index=this.queue.findIndex(row=>processKey(row)===preferredKey);
      if(index>=0)this.queue.splice(index,1);
      this.queue.unshift(preferred);
      setReputationWorkState(preferredKey,{status:"queued"});
    }
    const row=this.queue.shift()!;
    const identity=processKey(row);
    if(getProcessReputation(identity)){setReputationWorkState(identity,null);this.drive();return;}
    this.seen.add(identity);
    this.requestsToday++;
    const previousStartedAt=this.lastStartedAt;
    this.lastStartedAt=this.now();
    this.busy=true;
    this.activeIdentity=identity;
    const generation=this.generation;
    setReputationWorkState(identity,{status:"checking"});
    this.emit();
    void this.query(row).then(report=>{
      if(!this.enabled||generation!==this.generation)return;
      if(report.cacheHit){
        // The native pinned-file hash matched a previously queried image.
        // No remote lookup occurred: retain the last true provider start
        // time and keep the native daily budget untouched.
        this.lastStartedAt=previousStartedAt;
        this.requestsToday=Math.max(0,this.requestsToday-1);
      }
      setProcessReputation(identity,{
        sha256:report.sha256,found:report.found,
        detections:report.malicious+report.suspicious,
        engines:report.engineTotal,provider:"sigcheck",
      });
      this.checked++;
    }).catch(cause=>{
      if(!this.enabled||generation!==this.generation)return;
      const message=String(cause);
      if(/another sigcheck reputation lookup|automatic sigcheck cooldown/i.test(message)){
        // Another explicit inspector operation or native limiter won the
        // race. It is not a failed antivirus verdict or spent request.
        this.seen.delete(identity);
        this.requestsToday=Math.max(0,this.requestsToday-1);
        this.queue.unshift(row);
        setReputationWorkState(identity,{status:"queued"});
        this.lastStartedAt=this.now();
        return;
      }
      setReputationWorkState(identity,{status:"failed",message});
      this.failed++;
      if(/429|rate limit|cooldown|error 31|license|terms|network|timed out/i.test(message)){
        this.stoppedReason="Provider paused: "+message;
      } else if(this.failed>=5&&this.checked===0){
        this.stoppedReason="Automatic checks paused after repeated failures. Check Sigcheck configuration.";
      }
    }).finally(()=>{
      this.busy=false;
      this.activeIdentity=null;
      if(!this.enabled)return;
      if(generation!==this.generation){this.drive();return;}
      if(this.stoppedReason){
        for(const pending of this.queue)setReputationWorkState(processKey(pending),null);
        this.queue=[];
      }
      this.emit();
      this.drive();
    });
  }
}
