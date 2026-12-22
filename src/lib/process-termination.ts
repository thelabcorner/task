import type {ProcessRow} from "./processes.ts";
export const QUICK_END_SHORTCUT="Shift+Delete";
const MAX_U64="18446744073709551615";
export function exactTerminationToken(value:unknown):string|null{
  if(typeof value!=="string"||!/^\d{1,20}$/.test(value))return null;
  const canonical=value.replace(/^0+/,"");
  return canonical&&(canonical.length<20||canonical<=MAX_U64)?canonical:null;
}
export type TerminationIdentity={pid:number;creationTicks:string};
export function quickTerminationIdentity(row:Pick<ProcessRow,"pid"|"creationTicks">|null|undefined):TerminationIdentity|null{
  if(!row||!Number.isInteger(row.pid)||row.pid<=4||row.pid>0xffffffff)return null;
  const creationTicks=exactTerminationToken(row.creationTicks);
  return creationTicks?{pid:row.pid,creationTicks}:null;
}
export function terminationGesture(event:{key:string;shiftKey:boolean;ctrlKey:boolean;metaKey:boolean;altKey:boolean;repeat:boolean;isComposing?:boolean}):"confirm"|"quick"|null{
  if(event.key!=="Delete"||event.ctrlKey||event.metaKey||event.altKey||event.repeat||event.isComposing)return null;
  return event.shiftKey?"quick":"confirm";
}
export function quickTerminationTarget(rows:readonly ProcessRow[],selectedCount:number,activeKey:string|null,visibleKey:string|null):ProcessRow|null{
  if(selectedCount!==1||rows.length!==1||!activeKey||activeKey!==visibleKey)return null;
  const row=rows[0];
  const key=row.pid+":"+(row.creationTicks??row.startedAt);
  return key===activeKey&&quickTerminationIdentity(row)?row:null;
}
