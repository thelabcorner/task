import {memo,useCallback,useEffect,useMemo,useState} from "react";
import {invoke} from "@tauri-apps/api/core";
import {RefreshCw} from "lucide-react";
import {nativeRuntime} from "../hooks/use-monitor";

type Period="1h"|"24h"|"7d";
interface Bucket{
  index:number;firstAt:number;lastAt:number;frames:number;
  cpuMin:number|null;cpuMax:number|null;
  memoryMin:number|null;memoryMax:number|null;ioMax:number|null;
}
const PERIOD_MS:Record<Period,number>={"1h":3_600_000,"24h":86_400_000,"7d":604_800_000};
const COUNT=192,W=960,H=110;
function envelope(rows:readonly Bucket[],metric:"cpu"|"memory"):string{
  let path="";
  for(const bucket of rows){
    const min=metric==="cpu"?bucket.cpuMin:bucket.memoryMin;
    const max=metric==="cpu"?bucket.cpuMax:bucket.memoryMax;
    if(!Number.isFinite(min)||!Number.isFinite(max)||min==null||max==null)continue;
    const x=(Math.min(COUNT-1,Math.max(0,bucket.index))+.5)*W/COUNT;
    const y0=H-7-Math.max(0,Math.min(100,min))*(H-14)/100;
    const y1=H-7-Math.max(0,Math.min(100,max))*(H-14)/100;
    path+="M"+x.toFixed(1)+" "+y0.toFixed(1)+"V"+y1.toFixed(1);
  }
  return path;
}
/** O(screen pixels), not O(native frames). Independently measured block
 * extrema remain sparse; never interpolate unrecorded periods.
 */
export const FlightArchiveOverview=memo(function FlightArchiveOverview({
  enabled,archiveAvailable,onSelect,
}:{
  enabled:boolean;archiveAvailable:boolean;onSelect:(at:number)=>void;
}){
  const [period,setPeriod]=useState<Period>("24h");
  const [version,setVersion]=useState(0);
  const [data,setData]=useState<{start:number;end:number;rows:Bucket[]}|null>(null);
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string|null>(null);
  useEffect(()=>{
    if(!nativeRuntime||!archiveAvailable){setData(null);return;}
    let cancelled=false;
    const end=Date.now(),start=end-PERIOD_MS[period];
    setBusy(true);setError(null);
    void invoke<Bucket[]>("get_archive_overview",{
      startAt:start,endAt:end,buckets:COUNT,
    }).then(rows=>{
      if(!cancelled)setData({start,end,rows:Array.isArray(rows)?rows:[]});
    }).catch(err=>{
      if(!cancelled)setError("Overview unavailable: "+String(err));
    }).finally(()=>{if(!cancelled)setBusy(false);});
    return()=>{cancelled=true;};
  },[period,version,archiveAvailable]);
  const traces=useMemo(()=>({
    cpu:data?envelope(data.rows,"cpu"):"",
    memory:data?envelope(data.rows,"memory"):"",
  }),[data]);
  const pick=useCallback((event:React.MouseEvent<SVGSVGElement>)=>{
    if(!data)return;
    const bounds=event.currentTarget.getBoundingClientRect();
    if(bounds.width<=0)return;
    const t=Math.max(0,Math.min(1,(event.clientX-bounds.left)/bounds.width));
    onSelect(Math.floor(data.start+t*(data.end-data.start)));
  },[data,onSelect]);
  return <section className="fr-overview" aria-label="Historical overview">
    <div className="fr-section-heading"><div className="fr-overview-heading">
      <strong>Historical overview</strong>
      <span>Observed min–max envelopes · gaps are not interpolated</span>
    </div><div className="fr-trace-modes" role="group" aria-label="Historical overview duration">
      {(["1h","24h","7d"] as const).map(value=><button key={value} type="button"
        aria-pressed={period===value} onClick={()=>setPeriod(value)}>{value}</button>)}
      <button type="button" title="Refresh historical overview"
        aria-label="Refresh overview" onClick={()=>setVersion(v=>v+1)}
        disabled={!archiveAvailable||busy}><RefreshCw size={12}/></button>
    </div></div>
    {error&&<p className="fr-empty" role="status">{error}</p>}
    {data?.rows.length?<><svg viewBox="0 0 960 110" preserveAspectRatio="none"
      role="img" aria-label="CPU and memory observed minimum to maximum for compressed history blocks; click to inspect that period"
      onClick={pick} className="fr-overview-chart">
      {[.25,.5,.75].map(y=><line key={y} x1={0} x2={W} y1={H*y} y2={H*y}
        stroke="currentColor" strokeOpacity=".09" strokeWidth="1"/>)}
      <path d={traces.memory} stroke="var(--perf-memory, #8a9cab)"
        fill="none" strokeWidth="2" opacity=".78"/>
      <path d={traces.cpu} stroke="var(--perf-cpu,#5b99d0)"
        fill="none" strokeWidth="2"/>
    </svg><div className="fr-overview-footer">
      <span>{new Date(data.start).toLocaleString()}</span>
      <span>{data.rows.length} measured buckets · {data.rows.reduce((a,b)=>a+b.frames,0).toLocaleString()} retained observations
        {" · "}<span className="fr-overview-legend">CPU / Memory</span></span>
      <span>{new Date(data.end).toLocaleString()}</span>
    </div></>:<p className="fr-overview-empty">
      {!archiveAvailable?"No compressed history has been saved. Enable local history to retain future measurements.":
      busy?"Reading indexed historical extrema…":"No indexed blocks in this range. Recent recovery-journal frames may still be available in exact history."}
    </p>}
    {enabled&&<p className="fr-overview-footnote">Click a historical interval to load its exact recorded frames.
      Source timestamps and process identities remain available in the inspector.</p>}
  </section>;
});