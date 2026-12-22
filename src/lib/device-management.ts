/** Typed desktop device-management boundary. Native actions accept only a closed enum. */
import {invoke} from "@tauri-apps/api/core";
export type DeviceCategory="storage"|"network"|"gpu"|"wifi"|"bluetooth";
export type SettingsPage="storage"|"network"|"wifi"|"bluetooth"|"graphics"|"display"|"devices";
export interface WifiInterface {id:string;name:string;state:string;profiles:string[];profileError:string|null}
export interface BluetoothDevice {id:string;name:string;connected:boolean;paired:boolean}
export interface WirelessInventory {wifi:WifiInterface[];wifiError:string|null;bluetooth:BluetoothDevice[];bluetoothRadio:boolean;bluetoothError:string|null}
export interface VolumeIdentity {mount:string;id:string;label:string;serial:number}
export type DeviceAction=
 | {kind:"openSettings";page:SettingsPage}
 | {kind:"openVolume";mount:string}
 | ({kind:"renameVolume";expectedLabel:string;label:string}&Pick<VolumeIdentity,"mount"|"id"|"serial">)
 | {kind:"wifiConnect";interfaceId:string;profile:string}
 | {kind:"wifiDisconnect";interfaceId:string}
 | {kind:"bluetoothForget";id:string}
 | {kind:"flushDns"};
export function wifiSupported(inventory:WirelessInventory|null,interfaceTypes:readonly (string|null|undefined)[]){
 return Boolean(inventory?.wifi.length)||interfaceTypes.some(type=>type==="Wi-Fi");
}
export function getWirelessInventory(){return invoke<WirelessInventory>("get_wireless_inventory")}
export function getVolumeIdentity(mount:string){return invoke<VolumeIdentity>("get_volume_identity",{mount})}
export function executeDeviceAction(action:DeviceAction){return invoke<string>("execute_device_action",{action})}
