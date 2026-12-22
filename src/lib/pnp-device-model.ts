/** Pure device inventory presentation. Device IDs are case-insensitive on Windows. */
export type PnpDevice={id:string;name:string;class:string;className:string;classGuid?:string;classIcon?:string|null;icon?:string|null;hiddenInManager?:boolean;manufacturer:string;service:string;location:string;hardwareIds:string[];parent:string|null;driverVersion:string|null;driverProvider:string|null;driverInf:string|null;present:boolean;status:number|null;problem:number|null;canEnable:boolean;canDisable:boolean};
export type PnpView="type"|"connection";
export type PnpRow={key:string;group:string;count:number;depth:number;device?:PnpDevice;classIcon?:string|null;classCode?:string;hasChildren:boolean};
export const pnpClassKey=(d:PnpDevice)=>"group:"+(d.classGuid||d.className||"Other devices");
const canonical=(id:string)=>id.toUpperCase();
const compare=(a:PnpDevice,b:PnpDevice)=>a.name.localeCompare(b.name)||a.id.localeCompare(b.id);
// Snapshot rows are immutable. Weak keys prevent retaining retired inventories.
const searchIndex=new WeakMap<PnpDevice,string>();
function searchable(d:PnpDevice){
 let value=searchIndex.get(d);
 if(value===undefined){
  value=[d.name,d.class,d.className,d.id,d.manufacturer,d.service,d.location,d.driverProvider,d.driverVersion,d.driverInf,...d.hardwareIds].join(" ").toLowerCase();
  searchIndex.set(d,value);
 }
 return value;
}
export function filterPnpDevices(devices:readonly PnpDevice[],query:string,hidden:boolean,problems:boolean){
 const terms=query.trim().toLowerCase().split(/\s+/).filter(Boolean);
 return devices.filter(d=>{
   if(!hidden&&(!d.present||d.hiddenInManager))return false;
   if(problems&&(!d.present||d.problem===null||d.problem===0))return false;
   if(!terms.length)return true;
    const text=searchable(d);
   return terms.every(term=>text.includes(term));
 });
}
export function pnpStatus(d:PnpDevice){
 return !d.present?"Not present":d.problem===22?"Disabled":d.problem===null?"Unknown":d.problem!==0?"Problem "+d.problem:"OK";
}
export function pnpRows(devices:readonly PnpDevice[],view:PnpView,collapsed:ReadonlySet<string>,searching=false):PnpRow[]{
 const rows:PnpRow[]=[];
 if(view==="type"){
  const groups=new Map<string,PnpDevice[]>();
  for(const d of devices){const key=pnpClassKey(d);const list=groups.get(key);if(list)list.push(d);else groups.set(key,[d]);}
  for(const [key,items] of [...groups].sort(([a,x],[b,y])=>x[0].className.localeCompare(y[0].className)||a.localeCompare(b))){
   const group=items[0].className||"Other devices";
   rows.push({key,group,count:items.length,depth:0,hasChildren:true,classIcon:items[0].classIcon,classCode:items[0].class});
   if(searching||!collapsed.has(key))for(const device of items.sort(compare))rows.push({key:"device:"+device.id,group,count:0,depth:1,device,hasChildren:false});
  }
  return rows;
 }
 // Missing parents become roots. Cycles are visited once, including components
 // with no natural root. An iterative traversal avoids stack overflow.
 const byId=new Map(devices.map(d=>[canonical(d.id),d]));
 const children=new Map<string,PnpDevice[]>();
 const roots:PnpDevice[]=[];
 for(const d of byId.values()){
  const parent=d.parent?canonical(d.parent):null;
  if(!parent||parent===canonical(d.id)||!byId.has(parent)){roots.push(d);continue;}
  const list=children.get(parent);if(list)list.push(d);else children.set(parent,[d]);
 }
 for(const list of children.values())list.sort(compare);
 const visited=new Set<string>();
 function visit(start:PnpDevice){
  const stack=[{device:start,depth:0,visible:true}];
  while(stack.length){
   const {device,depth,visible}=stack.pop()!;const id=canonical(device.id);
   if(visited.has(id))continue;visited.add(id);
   const key="device:"+device.id,kids=children.get(id)??[];
   if(visible)rows.push({key,group:device.className,count:kids.length,depth,device,hasChildren:kids.length>0});
   const show=visible&&(searching||!collapsed.has(key));
   for(let i=kids.length-1;i>=0;i--)stack.push({device:kids[i],depth:depth+1,visible:show});
  }
 }
 for(const root of roots.sort(compare))visit(root);
 for(const d of [...byId.values()].sort(compare))if(!visited.has(canonical(d.id)))visit(d);
 return rows;
}
