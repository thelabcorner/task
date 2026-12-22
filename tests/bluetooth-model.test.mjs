import test from "node:test";
import assert from "node:assert/strict";
import {bluetoothRows,filterBluetooth,classicKind,pairingAction,forgetAction,displayAddress} from "../src/lib/bluetooth-model.ts";
const base={radios:[],powerRadios:[],classic:[],le:[],errors:[],capturedAt:1,scanned:false};
const classic=(extra={})=>({id:"AABBCCDDEEFF",name:"Keyboard",connected:false,paired:false,remembered:false,classOfDevice:0x540,lastSeen:null,lastUsed:null,radioId:"001122334455",...extra});
const le=(extra={})=>({id:"le:0:AABBCCDDEEFF",name:"Sensor",address:"AABBCCDDEEFF",addressType:0,endpointId:null,paired:null,connected:null,connectable:true,rssi:-52,rssiMin:-62,rssiMax:-48,txPower:null,advertisements:4,serviceUuids:["180f"],manufacturerIds:[76],...extra});
test("current Classic state supersedes historical discovery without losing discovery-only devices",()=>{
 const rows=bluetoothRows({...base,classic:[classic({paired:true,connected:true})]}, {...base,classic:[classic(),classic({id:"112233445566",name:"Other"})]});
 assert.equal(rows.length,2);assert.equal(rows[0].state,"Connected");
 assert.equal(rows[1].paired,null);assert.equal(rows[1].connected,null);
 assert.equal(classicKind(0x540),"Keyboard");
 assert.equal(displayAddress(rows[0].address),"AA:BB:CC:DD:EE:FF");
});
test("BLE public address reconciliation uses current endpoint authority and keeps advertisement measurements",()=>{
 const endpoint=le({id:"endpoint:test",endpointId:"test",name:"Paired sensor",addressType:null,paired:true,connected:true,rssi:null,rssiMin:null,rssiMax:null,advertisements:0,serviceUuids:[],manufacturerIds:[]});
 const rows=bluetoothRows({...base,le:[endpoint]}, {...base,le:[le()]});
 assert.equal(rows.length,1);assert.equal(rows[0].state,"Connected");assert.equal(rows[0].rssi,-52);
 assert.equal(rows[0].le.rssiMin,-62);assert.deepEqual(rows[0].le.serviceUuids,["180f"]);
 assert.equal(pairingAction(rows[0]),null);assert.deepEqual(forgetAction(rows[0]),{kind:"leForget",endpointId:"test"});
});
test("random addresses and ambiguous endpoints never inherit pairing or connection",()=>{
 const endpoint=le({id:"endpoint:test",endpointId:"test",paired:true,advertisements:0});
 let rows=bluetoothRows({...base,le:[endpoint]}, {...base,le:[le({id:"le:1:AABBCCDDEEFF",addressType:1,paired:true,connected:true})]});
 assert.equal(rows.length,2);assert.equal(rows.find(d=>d.key.startsWith("le:")).paired,null);
 rows=bluetoothRows({...base,le:[endpoint,{...endpoint,id:"endpoint:other",endpointId:"other"}]}, {...base,le:[le()]});
 assert.equal(rows.length,3);assert.equal(rows.find(d=>d.key.startsWith("le:")).paired,null);
});
test("search, filters and capability-aware pairing actions",()=>{
 const rows=bluetoothRows({...base,classic:[classic({paired:true,remembered:true})],le:[le()]},null);
 assert.equal(filterBluetooth(rows,"180f","le").length,1);
 assert.equal(filterBluetooth(rows,"aa:bb","paired").length,1);
 const ad=rows.find(d=>d.transport==="LE");
 assert.deepEqual(pairingAction(ad),{kind:"lePair",address:"AABBCCDDEEFF",addressType:0});
 assert.equal(forgetAction(ad),null);
 assert.equal(pairingAction({...ad,le:{...ad.le,connectable:false}}),null);
 assert.equal(filterBluetooth(rows,"","discovered").length,1);
});
