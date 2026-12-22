/** Pure Bluetooth presentation model. Never infer pairing from an advertisement. */
export type ClassicDevice={id:string;name:string;connected:boolean;paired:boolean;remembered:boolean;classOfDevice:number;lastSeen:string|null;lastUsed:string|null;radioId:string};
export type LeDevice={id:string;name:string;address:string|null;addressType:number|null;endpointId:string|null;paired:boolean|null;connected:boolean|null;connectable:boolean|null;rssi:number|null;rssiMin:number|null;rssiMax:number|null;txPower:number|null;advertisements:number;serviceUuids:string[];manufacturerIds:number[]};
export type Radio={id:string;name:string;manufacturer:number;lmpSubversion:number;discoverable:boolean;connectable:boolean};
export type BluetoothSnapshot={radios:Radio[];powerRadios:{name:string;state:string}[];classic:ClassicDevice[];le:LeDevice[];errors:string[];capturedAt:number;scanned:boolean};
export type BluetoothAction={kind:"classicPair"|"classicForget";id:string}|{kind:"lePair";address:string;addressType:number}|{kind:"leForget";endpointId:string}|{kind:"power";enabled:boolean};
export type BluetoothRow={key:string;name:string;transport:"Classic"|"LE";state:string;paired:boolean|null;connected:boolean|null;rssi:number|null;address:string|null;classic?:ClassicDevice;le?:LeDevice};
export type BluetoothFilter="all"|"paired"|"connected"|"discovered"|"classic"|"le";
export const displayAddress=(address:string|null|undefined)=>address?.match(/.{2}/g)?.join(":")??"—";
export function classicKind(code:number){
 const major=(code>>>8)&31,minor=(code>>>2)&63;
 switch(major){
 case 1:return "Computer";case 2:return "Phone";case 3:return "Network";
 case 4:return [1,2,4,5,6].includes(minor)?"Headset / audio":"Audio / video";
 case 5:return (minor&48)===16?"Keyboard":(minor&48)===32?"Pointing device":"Peripheral";
 case 6:return "Imaging";case 7:return "Wearable";case 8:return "Toy";case 9:return "Health";
 default:return "Bluetooth device";
 }
}
export function bluetoothRows(snapshot:BluetoothSnapshot|null,discovery:BluetoothSnapshot|null):BluetoothRow[]{
 if(!snapshot&&!discovery)return [];
 const classics=new Map<string,ClassicDevice>();
 const currentClassic=new Set(snapshot?.classic.map(d=>d.id));
 for(const d of discovery?.classic??[])classics.set(d.id,d);
 for(const d of snapshot?.classic??[])classics.set(d.id,d);
 const rows:BluetoothRow[]=[...classics.values()].map(d=>{
   const current=currentClassic.has(d.id);
   const paired=current?d.paired:null;
   const connected=current?d.connected:null;
   return {key:"classic:"+d.id,name:d.name||displayAddress(d.id),transport:"Classic",state:connected?"Connected":paired?"Paired":current&&d.remembered?"Remembered":"Discovered",paired,connected,rssi:null,address:d.id,classic:d};
 });
 const le=new Map<string,LeDevice>();
 // Keep authoritative endpoint state separate from advertisement observations.
 // Only reconcile a uniquely matched public address; never infer identity from a
 // rotating random address or from an equal device name.
 const endpointsByAddress=new Map<string,string[]>();
 for(const d of snapshot?.le??[])if(d.endpointId){
  le.set(d.id,d);
  if(d.address){const keys=endpointsByAddress.get(d.address)??[];keys.push(d.id);endpointsByAddress.set(d.address,keys)}
 }
 const advertisements=new Map<string,LeDevice>();
 for(const d of discovery?.le??[])if(d.advertisements>0)advertisements.set(d.id,d);
 for(const d of snapshot?.le??[])if(d.advertisements>0)advertisements.set(d.id,d);
 for(const ad of advertisements.values()){
  const keys=ad.addressType===0&&ad.address?endpointsByAddress.get(ad.address):undefined;
  if(keys?.length===1){
   const endpoint=le.get(keys[0])!;
   le.set(endpoint.id,{...ad,...endpoint,name:endpoint.name||ad.name,addressType:ad.addressType,connectable:ad.connectable,rssi:ad.rssi,rssiMin:ad.rssiMin,rssiMax:ad.rssiMax,txPower:ad.txPower,advertisements:ad.advertisements,serviceUuids:ad.serviceUuids,manufacturerIds:ad.manufacturerIds});
  }else le.set(ad.id,{...ad,paired:null,connected:null});
 }
 for(const d of le.values())rows.push({key:d.id,name:d.name||(d.address?displayAddress(d.address):"Unnamed BLE endpoint"),transport:"LE",state:d.connected?"Connected":d.paired?"Paired":d.advertisements?"Advertising":"Known endpoint",paired:d.paired,connected:d.connected,rssi:d.rssi,address:d.address,le:d});
 return rows.sort((a,b)=>Number(b.connected===true)-Number(a.connected===true)||Number(b.paired===true)-Number(a.paired===true)||(b.rssi??-999)-(a.rssi??-999)||a.name.localeCompare(b.name)||a.key.localeCompare(b.key));
}
export function filterBluetooth(rows:BluetoothRow[],query:string,filter:BluetoothFilter){
 const terms=query.toLowerCase().trim().split(/\s+/).filter(Boolean);
 return rows.filter(d=>{
  if(filter==="paired"&&d.paired!==true||filter==="connected"&&d.connected!==true||filter==="discovered"&&(d.paired===true||!(d.classic&&!d.classic.remembered||d.le?.advertisements))||filter==="classic"&&d.transport!=="Classic"||filter==="le"&&d.transport!=="LE")return false;
  const text=[d.name,d.transport,d.state,d.address,displayAddress(d.address),d.classic&&classicKind(d.classic.classOfDevice),d.le?.endpointId,...(d.le?.serviceUuids??[])].join(" ").toLowerCase();
  return terms.every(term=>text.includes(term));
 });
}
export function pairingAction(row:BluetoothRow):BluetoothAction|null{
 if(row.paired===true)return null;
 if(row.classic)return {kind:"classicPair",id:row.classic.id};
 if(row.le?.address&&row.le.addressType!==null&&row.le.connectable!==false)return {kind:"lePair",address:row.le.address,addressType:row.le.addressType};
 return null;
}
export function forgetAction(row:BluetoothRow):BluetoothAction|null{
 if(row.classic&&(row.paired===true||row.state==="Remembered"))return {kind:"classicForget",id:row.classic.id};
 if(row.le?.endpointId&&row.paired===true)return {kind:"leForget",endpointId:row.le.endpointId};
 return null;
}
