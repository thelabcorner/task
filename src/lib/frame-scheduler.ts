/** A one-shot frame queue. Jobs enqueued during a flush run on the next
 * frame, just like native requestAnimationFrame. Cancellation is per job. */
export function createFrameScheduler(request:(callback:(time:number)=>void)=>number,cancel:(id:number)=>void) {
  let native:number|null=null,nextId=1,flushing=false;
  const pending=new Map<number,(time:number)=>void>();
  function ensure(){if(native===null&&!flushing&&pending.size) native=request(flush);}
  function flush(time:number){
    native=null;flushing=true;
    const ids=Array.from(pending.keys());
    try {
      for(const id of ids){
        const job=pending.get(id);
        if(!job) continue;
        pending.delete(id);
        try {job(time);} catch(error){queueMicrotask(()=>{throw error;});}
      }
    } finally {flushing=false;ensure();}
  }
  return {
    request(callback:(time:number)=>void):number {
      const id=nextId++;pending.set(id,callback);ensure();return id;
    },
    cancel(id:number):void {
      pending.delete(id);
      if(!pending.size&&native!==null){cancel(native);native=null;}
    },
  };
}

// Lazy browser delegates keep the pure scheduler importable by Node tests.
export const chartFrames=createFrameScheduler(callback=>requestAnimationFrame(callback),id=>cancelAnimationFrame(id));