/** Bound expensive, non-cancellable reads to one running request and one
 * latest pending intent. Superseded queued callers settle with null; the
 * caller's generation guard still owns publication of running results. */
export function createLatestRequest<T>() {
  type Job={run:()=>Promise<T>;resolve:(value:T|null)=>void;reject:(error:unknown)=>void};
  let running=false,queued:Job|undefined;
  const launch=async(job:Job)=>{
    running=true;
    try{job.resolve(await job.run());}catch(error){job.reject(error);}
    finally{
      running=false;
      const next=queued;queued=undefined;
      if(next)void launch(next);
    }
  };
  return {
    submit(run:()=>Promise<T>):Promise<T|null>{
      return new Promise((resolve,reject)=>{
        const job={run,resolve,reject};
        if(running){queued?.resolve(null);queued=job;}
        else void launch(job);
      });
    },
    cancelPending(){queued?.resolve(null);queued=undefined;},
  };
}