import type {ServiceEntry} from "../hooks/use-system-inventory";
import {insertTableColumnByOrder,moveTableColumn,normalizeTableColumnOrder} from "./table-columns.ts";
export type ServiceColumn="name"|"state"|"startMode"|"processId"|"executable"|"description"|"canStop";
export const SERVICE_COLUMN_DEFS=[
  {key:"name",label:"Name",min:190,width:370},
  {key:"state",label:"Status",min:80,width:115},
  {key:"startMode",label:"Startup type",min:100,width:120},
  {key:"processId",label:"PID",min:58,width:82},
  {key:"executable",label:"Image path",min:180,width:280},
  {key:"description",label:"Description",min:160,width:260},
  {key:"canStop",label:"Accepts stop",min:95,width:110},
] as const satisfies ReadonlyArray<{key:ServiceColumn;label:string;min:number;width:number}>;
const keys=new Set<string>(SERVICE_COLUMN_DEFS.map(x=>x.key));
export const DEFAULT_SERVICE_COLUMNS:ServiceColumn[]=["name","state","startMode","processId","executable"];
const allServiceColumns=SERVICE_COLUMN_DEFS.map(column=>column.key as ServiceColumn);
export const DEFAULT_SERVICE_COLUMN_ORDER=normalizeTableColumnOrder(
  null,allServiceColumns,DEFAULT_SERVICE_COLUMNS,
);
export function normalizeServiceColumnOrder(
  raw:unknown,leading:readonly ServiceColumn[]=DEFAULT_SERVICE_COLUMNS,
):ServiceColumn[]{
  return normalizeTableColumnOrder(raw,allServiceColumns,leading);
}
export function serviceColumns(value:unknown):ServiceColumn[]{
  if(!Array.isArray(value)||value.length>40)return [...DEFAULT_SERVICE_COLUMNS];
  const output:ServiceColumn[]=[];const seen=new Set<string>();
  for(const key of value)if(typeof key==="string"&&keys.has(key)&&!seen.has(key)){
    seen.add(key);output.push(key as ServiceColumn);
  }
  if(!seen.has("name"))output.unshift("name");
  return output;
}
export function serviceWidths(value:unknown):Partial<Record<ServiceColumn,number>>{
  if(!value||typeof value!=="object"||Array.isArray(value))return {};
  const src=value as Record<string,unknown>, result:Partial<Record<ServiceColumn,number>>={};
  for(const col of SERVICE_COLUMN_DEFS){
    const width=src[col.key];
    if(typeof width==="number"&&Number.isFinite(width)&&Number.isInteger(width)&&width>=col.min&&width<=700){
      result[col.key]=width;
    }
  }
  return result;
}
export function moveServiceColumn(cols:readonly ServiceColumn[],key:ServiceColumn,index:number):ServiceColumn[]{
  return keys.has(key)?moveTableColumn(cols,key,index):[...cols];
}
export function toggleServiceColumn(
  cols:readonly ServiceColumn[],key:ServiceColumn,
  order:readonly ServiceColumn[]=DEFAULT_SERVICE_COLUMN_ORDER,
):ServiceColumn[]{
  if(key==="name"||!keys.has(key))return [...cols];
  return serviceColumns(cols.includes(key)
    ? cols.filter(x=>x!==key):insertTableColumnByOrder(cols,key,order));
}
export type ServiceSort=ServiceColumn;
export function serviceVisible(
  all:readonly ServiceEntry[],query:string,filter:string,sort:ServiceSort,descending:boolean,
):ServiceEntry[]{
  const needle=query.trim().toLocaleLowerCase();
  const selected=all.filter(row=>{
    const state=row.state.toLowerCase(),mode=row.startMode.toLowerCase();
    if(filter==="running"&&state!=="running")return false;
    if(filter==="stopped"&&state!=="stopped")return false;
    if(filter==="automatic"&&mode!=="auto")return false;
    if(filter==="disabled"&&mode!=="disabled")return false;
    return !needle||[row.name,row.displayName,row.state,row.startMode,row.description??"",
      row.executable??"",String(row.processId??"")].some(t=>t.toLocaleLowerCase().includes(needle));
  });
  const collator=new Intl.Collator(undefined,{numeric:true,sensitivity:"base"});
  const value=(row:ServiceEntry):string=>{
    if(sort==="name")return row.displayName||row.name;
    if(sort==="processId")return String(row.processId??-1).padStart(11,"0");
    if(sort==="canStop")return row.canStop?"1":"0";
    return String(row[sort]??"");
  };
  return selected.sort((a,b)=>(descending?-1:1)*collator.compare(value(a),value(b))||
    collator.compare(a.name,b.name));
}
