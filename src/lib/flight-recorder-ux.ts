import type {RecorderEvent} from "./flight-recorder-model.ts";

/** Local-only signal search. Stable sort order is the recorder's measured
 * chronology; searching never mutates, reranks, or synthesizes events. */
export function filterRecorderEvents(
  events:readonly RecorderEvent[],
  kind:"all"|RecorderEvent["kind"],
  query:string,
  timeLabel:(at:number)=>string,
):RecorderEvent[]{
  const needle=query.trim().toLocaleLowerCase();
  return events.filter(event=>
    (kind==="all"||event.kind===kind)&&
    (!needle||[event.title,event.description,event.kind,timeLabel(event.capturedAt)]
      .some(text=>text.toLocaleLowerCase().includes(needle))));
}
/** Browser datetime-local is a wall-time input. Reject invalid timestamp
 * values before formatting them or invoking the bounded native archive query. */
export function validHistoricalTime(value:string):number|null{
  if(!value||!/^\d{4}-\d\d-\d\dT\d\d:\d\d/.test(value))return null;
  const at=new Date(value).getTime();
  return Number.isSafeInteger(at)&&at>=0?at:null;
}
