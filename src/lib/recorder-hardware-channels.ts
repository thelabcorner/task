import {recorderTrackDomain,type RecorderPlotModel,type RecorderPlotTrack} from "./flight-recorder-plot.ts";
import {hardwareKey, type RecordedHardwareIndex, type RecordedHardwareSeries,type HardwareObservation} from "./recorded-hardware-history.ts";

export type RecorderChannelMode="system"|"hardware"|"combined";
export const MAX_HARDWARE_CHANNELS=12;
export const CHANNEL_STORAGE_KEY="task.recorder.channels.v1";
const KEY_SEPARATOR=hardwareKey("","");
export const hardwareKeyLabel=(key:string)=>key.split(KEY_SEPARATOR).at(-1)??key;
export type RecorderChannelPreferences={mode:RecorderChannelMode;keys:string[]|null};
export const DEFAULT_CHANNEL_PREFERENCES:RecorderChannelPreferences={mode:"system",keys:null};
export function normalizeRecorderChannels(raw:unknown):RecorderChannelPreferences{
  if(!raw||typeof raw!=="object")return DEFAULT_CHANNEL_PREFERENCES;
  const value=raw as Partial<RecorderChannelPreferences>;
  const mode=value.mode==="hardware"||value.mode==="combined"?value.mode:"system";
  const keys=Array.isArray(value.keys)?[...new Set(value.keys.filter(
    (key):key is string=>typeof key==="string"&&key.length<=2048&&key.includes(KEY_SEPARATOR)
  ))].slice(0,MAX_HARDWARE_CHANNELS):null;
  return {mode,keys};
}
export function defaultHardwareKeys(index:RecordedHardwareIndex):string[]{
  const kinds=["Temperature","Power","Clock","Fan","Load","Voltage","Data","Current","Control","Throughput"];
  const ranked=index.sensors.filter(s=>s.points.some(p=>p.value!==null)).slice().sort((a,b)=>{
    const rank=(s:RecordedHardwareSeries)=>{
      const kind=kinds.indexOf(s.kind);
      return (kind<0?100:kind)*10+(/package|board|core #1|gpu core|total/i.test(s.name)?0:1);
    };
    return rank(a)-rank(b)||a.source.localeCompare(b.source)||a.id.localeCompare(b.id);
  });
  // First pass gives different device/measurement families a chance before
  // filling the remaining slots with individual cores or duplicate providers.
  const chosen:RecordedHardwareSeries[]=[];
  const families=new Set<string>();
  for(const s of ranked){
    const family=s.parent+"\u0000"+s.kind;
    if(families.has(family))continue;
    chosen.push(s);families.add(family);
    if(chosen.length===6)break;
  }
  for(const s of ranked){if(chosen.length===6)break;if(!chosen.includes(s))chosen.push(s);}
  return chosen.map(s=>hardwareKey(s.source,s.id));
}
export function effectiveHardwareKeys(index:RecordedHardwareIndex,prefs:RecorderChannelPreferences){
  return prefs.keys??defaultHardwareKeys(index);
}
export function changeHardwareKey(keys:readonly string[],key:string,action:"toggle"|"up"|"down"):string[]{
  const result=[...keys];const i=result.indexOf(key);
  if(action==="toggle"){
    if(i>=0)result.splice(i,1);
    else if(result.length<MAX_HARDWARE_CHANNELS)result.push(key);
  }else{
    const j=i+(action==="up"?-1:1);
    if(i>=0&&j>=0&&j<result.length)[result[i],result[j]]=[result[j],result[i]];
  }
  return result;
}
export function hardwareTrack(series:RecordedHardwareSeries|undefined,key:string,plot:RecorderPlotModel):RecorderPlotTrack{
  const points:RecorderPlotTrack["points"]=[];
  let low=Infinity,high=-Infinity,last=-Infinity,previous:HardwareObservation|undefined;
  const source=series?.source??key.split(KEY_SEPARATOR)[0];
  const gapMs=/nvml/i.test(source)?5000:7500;
  // Wall-clock rollback is not a reason to reorder monotonic observations.
  const observations=plot.mono&&series?series.points.slice().sort((a,b)=>
    (a.monoAtMs??Infinity)-(b.monoAtMs??Infinity)):series?.points??[];
  for(const point of observations){
    const at=plot.mono?point.monoAtMs:point.at;
    if(at===undefined||!Number.isFinite(at)||at<plot.start||at>plot.end)continue;
    if(point.value===null||!Number.isFinite(point.value)){last=-Infinity;previous=undefined;continue;}
    const value=point.value;
    points.push({x:(at-plot.start)/Math.max(1,plot.end-plot.start),value,
      startsSegment:last===-Infinity||at<=last||at-last>gapMs||point.recordingSession!==previous?.recordingSession||
        (!!point.native&&!!previous?.native&&point.sourceSequence!==previous.sourceSequence+1)});
    last=at;previous=point;low=Math.min(low,value);high=Math.max(high,value);
  }
  const [min,max]=recorderTrackDomain(low,high,series?.unit??"");
  return {metric:"hardware",key,label:series?.name??hardwareKeyLabel(key),
    unit:series?.unit??"",detail:series?series.parent+" · "+source:source,
    min,max,points,hardwareSeries:series};
}
export function composeRecorderTracks(plot:RecorderPlotModel,index:RecordedHardwareIndex|undefined,
  mode:RecorderChannelMode,keys:readonly string[]):RecorderPlotModel{
  if(mode==="system")return plot;
  const byKey=new Map(index?.sensors.map(s=>[hardwareKey(s.source,s.id),s]));
  const tracks=keys.slice(0,MAX_HARDWARE_CHANNELS).map(key=>hardwareTrack(byKey.get(key),key,plot));
  return {...plot,tracks:mode==="combined"?[...plot.tracks,...tracks]:tracks};
}
