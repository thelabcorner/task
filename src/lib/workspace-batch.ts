export type WorkspaceBatchResult={name:string;error:string|null;status:"succeeded"|"failed"|"cancelled"|"skipped"};
/** Serial Windows commands preserve source-specific checks and avoid concurrent
 * native mutation. Cancellation never claims to interrupt an in-flight call. */
export async function executeWorkspaceBatch<T>(rows:readonly T[],options:{
  name:(row:T)=>string;execute:(row:T)=>Promise<unknown>;skip?:(row:T)=>boolean;
  shouldStop:()=>boolean;onProgress:(processed:number)=>void;
}):Promise<WorkspaceBatchResult[]>{
  const results:WorkspaceBatchResult[]=[];
  let processed=0;
  for(const row of rows){
    const name=options.name(row);
    if(options.shouldStop()){results.push({name,error:null,status:"cancelled"});continue;}
    if(options.skip?.(row))results.push({name,error:null,status:"skipped"});
    else{
      try{await options.execute(row);results.push({name,error:null,status:"succeeded"});}
      catch(error){results.push({name,error:String(error),status:"failed"});}
    }
    options.onProgress(++processed);
  }
  return results;
}
export function batchSummary(results:readonly WorkspaceBatchResult[]){
  const counts={succeeded:0,failed:0,cancelled:0,skipped:0};
  for(const result of results)counts[result.status]++;
  return counts.succeeded+" succeeded · "+counts.failed+" failed"+
    (counts.skipped?" · "+counts.skipped+" unchanged":"")+
    (counts.cancelled?" · "+counts.cancelled+" cancelled":"");
}
