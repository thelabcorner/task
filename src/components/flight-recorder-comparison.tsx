import {useMemo} from "react";
import {ArrowLeftRight,Bookmark,BookmarkX} from "lucide-react";
import type {RecorderFrame} from "../lib/flight-recorder-model";
import {compareRecorderEvidence,compareRecorderFrames,type FrameDifference}
  from "../lib/flight-recorder-compare";
import {bytes,rate} from "../lib/processes";
import {ScrollView} from "./scroll-view";
type Props={
  reference:RecorderFrame|null;selected:RecorderFrame|null;
  onPin:()=>void;onClear:()=>void;
};
function deltaText({delta,unit}:FrameDifference):string{
  if(delta===null||!Number.isFinite(delta))return "Unavailable";
  const prefix=delta>0?"+":delta<0?"−":"";
  const magnitude=Math.abs(delta);
  if(unit==="B/s")return prefix+rate(magnitude);
  if(unit==="B")return prefix+bytes(magnitude);
  if(unit==="count")return prefix+Math.round(magnitude).toLocaleString();
  return prefix+magnitude.toLocaleString("en-US",
    {maximumFractionDigits:1})+" "+unit;
}
function reading(value:number|null,unit:string):string{
  if(value===null||!Number.isFinite(value))return "—";
  if(unit==="B/s")return rate(value);
  if(unit==="%")return value.toLocaleString("en-US",{maximumFractionDigits:1})+"%";
  return value.toLocaleString("en-US",{maximumFractionDigits:1})+" "+unit;
}
function evidenceDelta(value:number|null,unit:string):string{
  if(value===null)return "Not comparable";
  const abs=Math.abs(value);
  return (value>0?"+":value<0?"−":"")+reading(abs,unit);
}
export function FlightRecorderComparison({reference,selected,onPin,onClear}:Props){
  const values=useMemo(()=>
    reference&&selected?compareRecorderFrames(reference,selected):[],
    [reference,selected]);
  const evidence=useMemo(()=>
    reference&&selected?compareRecorderEvidence(reference,selected,12):[],
    [reference,selected]);
  return <section className="fr-comparison" aria-label="Compare historical samples">
    <div className="fr-section-heading">
      <strong><ArrowLeftRight size={13}/> Reference comparison</strong>
      <div className="fr-comparison-actions">
        <button type="button" disabled={!selected} onClick={onPin}>
          <Bookmark size={12}/>{reference?"Replace reference":"Pin selected sample"}
        </button>
        {reference&&<button type="button" onClick={onClear}>
          <BookmarkX size={12}/> Clear
        </button>}
      </div>
    </div>
    {!reference?<p className="fr-empty">Pin any recorded sample to compare it against another timestamp.
      Comparison does not stop or reset live native recording.</p>:
      <><div className="fr-comparison-context">
        <span>Reference <strong>{new Date(reference.capturedAt).toLocaleTimeString()}</strong></span>
        <span>Selected <strong>{selected?
          new Date(selected.capturedAt).toLocaleTimeString():"Unavailable"}</strong></span>
        <span>Δ time <strong>{selected?
          (selected.capturedAt>=reference.capturedAt?"+":"−")+
          (Math.abs(selected.capturedAt-reference.capturedAt)/1000).toFixed(1)+" s":"—"}</strong></span>
      </div>
      <div className="fr-comparison-grid">
        {values.map(value=><div key={value.key} className="fr-comparison-metric">
          <span>{value.label}</span>
          <strong className={value.delta!==null&&value.delta!==0?"changed":undefined}>
            {deltaText(value)}
          </strong>
        </div>)}
      </div>
      {evidence.length>0&&<div className="fr-evidence-comparison">
        <div className="fr-section-heading">
          <strong>Same-source hardware and device changes</strong>
          <span>Observed before → after · exact source identity</span>
        </div>
        <ScrollView axis="horizontal" label="Historical device comparison columns"
          className="fr-evidence-scroller" viewportClassName="fr-evidence-viewport">
        <div className="fr-evidence-table" role="table"
          aria-label="Historical correlated hardware and device differences">
          <div className="fr-evidence-row fr-evidence-head" role="row">
            <span role="columnheader">Resource / provider</span>
            <span role="columnheader">Reference</span>
            <span role="columnheader">Selected</span>
            <span role="columnheader">Δ</span>
          </div>
          {evidence.map(row=><div className="fr-evidence-row" role="row" key={row.key}>
            <span role="cell" title={row.id+" · "+row.source}>
              <strong>{row.name}</strong><small>{row.group} · {row.source}</small>
            </span>
            <span role="cell" title={row.beforeOffsetMs===null?"Not observed":
              "Observed "+(row.beforeOffsetMs/1000).toFixed(1)+" s from reference"}>
              {reading(row.before,row.unit)}
            </span>
            <span role="cell" title={row.afterOffsetMs===null?"Not observed":
              "Observed "+(row.afterOffsetMs/1000).toFixed(1)+" s from selected"}>
              {reading(row.after,row.unit)}
            </span>
            <span role="cell" className={row.delta!==null&&row.delta!==0?"changed":undefined}>
              {evidenceDelta(row.delta,row.unit)}
            </span>
          </div>)}
        </div>
        </ScrollView>
        <small className="fr-comparison-note">Only matching resource IDs, metric names, units
          and providers are compared. Blank observations are not treated as zero. Timestamp offsets
          are available on hover; changes do not prove causal relationships.</small>
      </div>}
      <small className="fr-comparison-note">Signed difference = selected minus pinned.
        CPU and memory differences are percentage points, not percent changes.
        Process I/O includes non-disk operations; co-occurrence does not prove causality.</small>
      </>}
  </section>;
}
