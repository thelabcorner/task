import type {RecorderEvent,RecorderFrame} from "./flight-recorder-model";
import type {CorrelatedReading} from "./flight-recorder-correlation";
export type ExportScope="incident"|"window";
export type RecorderExport={
  schema:"task.flight-recorder.v1";
  exportedAt:string;
  scope:ExportScope;
  source:{
    process:"Task native Windows process sampler";
    device:string;
    toleranceMs:3500;
    retention:"Bounded native RAM with optional Pcodec SQLite disk retention; not ETW or causal proof";
  };
  selectedSequence:number;
  selectedAt:string;
  frames:readonly RecorderFrame[];
  signals:readonly RecorderEvent[];
  correlatedReadings:readonly CorrelatedReading[];
};
/** Serialize only observed records in the requested interval.
 * Default incident packet includes ±30s around the selected frame.
 * No command lines, process file paths, network destinations or payloads.
 */
export function makeRecorderExport(
  frames:readonly RecorderFrame[],selected:RecorderFrame,
  events:readonly RecorderEvent[],correlated:readonly CorrelatedReading[],
  scope:ExportScope,exportedAt=new Date(),
):RecorderExport{
  const selectedFrames=scope==="window"?frames:
    frames.filter(f=>Math.abs(
      Number.isFinite(f.capturedMonoMs)&&Number.isFinite(selected.capturedMonoMs)&&
      (f.capturedMonoMs??0)>0&&(selected.capturedMonoMs??0)>0
        ?f.capturedMonoMs!-selected.capturedMonoMs!
        :f.capturedAt-selected.capturedAt)<=30_000);
  const range=new Set(selectedFrames.map(f=>f.sequence));
  return {
    schema:"task.flight-recorder.v1",exportedAt:exportedAt.toISOString(),scope,
    source:{
      process:"Task native Windows process sampler",
      device:"Native timestamped hardware source snapshots, device evidence, and separately sourced UI chart histories where native data is absent",
      toleranceMs:3500,
      retention:"Bounded native RAM with optional Pcodec SQLite disk retention; not ETW or causal proof",
    },
    selectedSequence:selected.sequence,selectedAt:new Date(selected.capturedAt).toISOString(),
    frames:selectedFrames,signals:events.filter(e=>range.has(e.sequence)),
    correlatedReadings:correlated,
  };
}
export function saveRecorderExport(report:RecorderExport):void{
  const name="task-flight-recorder-"+
    report.selectedAt.replaceAll(":","-").replaceAll(".","-")+".json";
  const url=URL.createObjectURL(new Blob([JSON.stringify(report,null,2)],
    {type:"application/json;charset=utf-8"}));
  const link=document.createElement("a");
  link.href=url;link.download=name;document.body.append(link);
  link.click();link.remove();
  window.setTimeout(()=>URL.revokeObjectURL(url),1500);
}
