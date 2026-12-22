import type {ProcessRow} from "./processes.ts";
import type {ProcessPriorityClass,ProcessPrioritySnapshot} from "./process-actions.ts";

/** Keep user-initiated native fanout bounded. Even Ctrl+A over 20k processes
 * cannot accidentally schedule thousands of kernel process mutations. */
export const MAX_BULK_MUTATIONS=256;
export type BulkOperation = "terminate"|"priority";
export type BulkProcessReport = {
  success:number; skipped:number; failed:number; cancelled:number; errors:string[];
};
export type BulkProcessProgress={processed:number;total:number;success:number;skipped:number;failed:number};
export type ProcessInvoke = <T>(command:string,args:Record<string,unknown>)=>Promise<T>;

/** Sequential on purpose: bounded native rights queries and observable failures.
 * Each command independently authenticates the native creation identity.
 * Never reuse a PID-only identity or a priority snapshot from another process. */
export async function runBulkProcessAction(
  invokeNative:ProcessInvoke,operation:BulkOperation,
  targets:readonly ProcessRow[],priority:ProcessPriorityClass|undefined,
  shouldStop?:()=>boolean,
  onProgress?:(progress:BulkProcessProgress)=>void,
):Promise<BulkProcessReport> {
  if(targets.length>MAX_BULK_MUTATIONS)
    throw new Error("Bulk operations are limited to "+MAX_BULK_MUTATIONS+" processes.");
  if(operation==="priority"&&!priority)
    throw new Error("Priority class is required for bulk priority changes.");
  let success=0,skipped=0,failed=0,cancelled=0;
  const errors:string[]=[];
  for(let index=0;index<targets.length;index++){
    if(shouldStop?.()) {cancelled=targets.length-index;break;}
    const row=targets[index];
    if(row.pid<=4){skipped++;onProgress?.({processed:index+1,total:targets.length,success,skipped,failed});continue;}
    try{
      const identity={pid:row.pid,startedAt:row.startedAt,creationTicks:row.creationTicks};
      if(operation==="terminate"){
        const creationTicks=await invokeNative<string>("get_process_identity",identity);
        await invokeNative("terminate_process_exact",{pid:row.pid,creationTicks});
      }else{
        const previous=await invokeNative<ProcessPrioritySnapshot>("get_process_priority",identity);
        if(previous.priorityClass===priority){skipped++;continue;}
        await invokeNative("set_process_priority_exact",{
          pid:row.pid,creationTicks:previous.creationTicks,
          expectedClass:previous.priorityClass,nextClass:priority,
        });
      }
      success++;
    }catch(cause){
      failed++;
      if(errors.length<16)errors.push(row.name+" (PID "+row.pid+"): "+String(cause));
    }finally{onProgress?.({processed:index+1,total:targets.length,success,skipped,failed});}
  }
  return {success,skipped,failed,cancelled,errors};
}
