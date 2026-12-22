//! On-demand Bluetooth inventory and discovery, independent of live telemetry.
use serde::{Deserialize,Serialize};
#[derive(Debug,Serialize,Default,Clone)]
#[serde(rename_all="camelCase")]
pub struct LeDevice{
    pub id:String,pub name:String,pub address:Option<String>,pub address_type:Option<i32>,
    pub endpoint_id:Option<String>,pub paired:Option<bool>,pub connected:Option<bool>,pub connectable:Option<bool>,
    pub rssi:Option<i16>,pub rssi_min:Option<i16>,pub rssi_max:Option<i16>,pub tx_power:Option<i16>,pub advertisements:u32,
    pub service_uuids:Vec<String>,pub manufacturer_ids:Vec<u16>,
}
#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct RadioState{pub name:String,pub state:String}
#[derive(Debug,Serialize,Default)]
#[serde(rename_all="camelCase")]
pub struct Snapshot{
    pub radios:Vec<crate::device_management::BluetoothRadio>,
    pub power_radios:Vec<RadioState>,
    pub classic:Vec<crate::device_management::BluetoothDevice>,
    pub le:Vec<LeDevice>,pub errors:Vec<String>,pub captured_at:u64,pub scanned:bool,
}
#[derive(Debug,Deserialize)]
#[serde(tag="kind",rename_all="camelCase",rename_all_fields="camelCase",deny_unknown_fields)]
pub enum Action{
    ClassicPair{id:String},ClassicForget{id:String},
    LePair{address:String,address_type:i32},LeForget{endpoint_id:String},
    Power{enabled:bool},
}
fn address(value:&str)->Result<u64,String>{
    if value.len()!=12||!value.bytes().all(|b|b.is_ascii_hexdigit()){return Err("Invalid Bluetooth address".into())}
    let n=u64::from_str_radix(value,16).map_err(|_|"Invalid Bluetooth address".to_string())?;
    if n==0{return Err("Invalid zero Bluetooth address".into())}Ok(n)
}
#[cfg(windows)]
mod native{
    use super::*;
    use std::{collections::BTreeMap,sync::{Arc,Mutex},time::{Duration,Instant,SystemTime,UNIX_EPOCH}};
    use windows::{core::{HSTRING,Interface},Devices::{
        Bluetooth::{BluetoothLEDevice,BluetoothAddressType,Advertisement::{BluetoothLEAdvertisementWatcher,BluetoothLEAdvertisementReceivedEventArgs,BluetoothLEScanningMode,BluetoothLEAdvertisementWatcherStatus}},
        Enumeration::{DeviceInformation,DeviceInformationKind,DevicePairingResultStatus,DeviceUnpairingResultStatus},
        Radios::{Radio,RadioKind,RadioState as WinState,RadioAccessStatus}
    },Foundation::{TypedEventHandler,IPropertyValue},Win32::System::WinRT::{RoInitialize,RoUninitialize,RO_INIT_MULTITHREADED}};
    struct Apartment;
    impl Apartment{fn new()->windows::core::Result<Self>{unsafe{RoInitialize(RO_INIT_MULTITHREADED)?};Ok(Self)}}
    impl Drop for Apartment{fn drop(&mut self){unsafe{RoUninitialize()}}}
    fn known()->windows::core::Result<Vec<LeDevice>>{
        let filter=BluetoothLEDevice::GetDeviceSelectorFromPairingState(true)?;
        let properties=windows_collections::IIterable::<HSTRING>::from(vec![
            HSTRING::from("System.Devices.Aep.DeviceAddress"),HSTRING::from("System.Devices.Aep.IsConnected")
        ]);
        let rows=DeviceInformation::FindAllAsyncWithKindAqsFilterAndAdditionalProperties(&filter,&properties,DeviceInformationKind::AssociationEndpoint)?.join()?;
        let mut out=Vec::new();
        for i in 0..rows.Size()?.min(512){
            let d=rows.GetAt(i)?;
            let endpoint=d.Id()?.to_string();
            let name=d.Name()?.to_string();
            let paired=d.Pairing().and_then(|p|p.IsPaired()).ok();
            let prop=|key:&str|d.Properties().and_then(|p|p.Lookup(&HSTRING::from(key))).and_then(|v|v.cast::<IPropertyValue>());
            let address=prop("System.Devices.Aep.DeviceAddress").and_then(|v|v.GetString()).ok()
                .map(|v|v.to_string().replace([':', '-'],"").to_ascii_uppercase()).filter(|v|super::address(v).is_ok());
            let connected=prop("System.Devices.Aep.IsConnected").and_then(|v|v.GetBoolean()).ok();
            out.push(LeDevice{id:format!("endpoint:{endpoint}"),name,address,endpoint_id:Some(endpoint),paired,connected,..Default::default()});
        }
        Ok(out)
    }
    fn radios()->windows::core::Result<Vec<RadioState>>{
        let rows=Radio::GetRadiosAsync()?.join()?;
        let mut out=Vec::new();
        for radio in rows{
            if radio.Kind()?!=RadioKind::Bluetooth{continue}
            let state=match radio.State()?{WinState::On=>"On",WinState::Off=>"Off",WinState::Disabled=>"Disabled",_=>"Unknown"};
            out.push(RadioState{name:radio.Name()?.to_string(),state:state.into()});
        }Ok(out)
    }
    fn scan_le()->Result<Vec<LeDevice>,String>{
        let watcher=BluetoothLEAdvertisementWatcher::new().map_err(|e|e.to_string())?;
        watcher.SetScanningMode(BluetoothLEScanningMode::Active).map_err(|e|e.to_string())?;
        let records=Arc::new(Mutex::new(BTreeMap::<(u64,i32),LeDevice>::new()));
        let data=records.clone();
        let handler=TypedEventHandler::<BluetoothLEAdvertisementWatcher,BluetoothLEAdvertisementReceivedEventArgs>::new(move|_,args|{
            let Ok(args)=args.ok() else{return Ok(())};
            let Ok(addr)=args.BluetoothAddress() else{return Ok(())};
            if addr==0{return Ok(())}
            let ty=args.BluetoothAddressType().map(|v|v.0).unwrap_or(2);
            let Ok(adv)=args.Advertisement() else{return Ok(())};
            let mut rows=data.lock().unwrap_or_else(|e|e.into_inner());
            if rows.len()>=512&&!rows.contains_key(&(addr,ty)){return Ok(())}
            let address=format!("{addr:012X}");
            let row=rows.entry((addr,ty)).or_insert_with(||LeDevice{id:format!("le:{ty}:{address}"),address:Some(address),address_type:Some(ty),..Default::default()});
            if let Ok(name)=adv.LocalName(){if !name.is_empty(){row.name=name.to_string()}}
            if let Ok(rssi)=args.RawSignalStrengthInDBm(){if (-127..=20).contains(&rssi){
                row.rssi=Some(rssi);row.rssi_min=Some(row.rssi_min.map_or(rssi,|v|v.min(rssi)));row.rssi_max=Some(row.rssi_max.map_or(rssi,|v|v.max(rssi)));
            }}
            row.tx_power=args.TransmitPowerLevelInDBm().and_then(|v|v.Value()).ok().or(row.tx_power);
            row.connectable=args.IsConnectable().ok().map(|v|v||row.connectable==Some(true));
            row.advertisements=row.advertisements.saturating_add(1);
            if let Ok(uuids)=adv.ServiceUuids(){for uuid in uuids.into_iter().take(64){let id=format!("{uuid:?}");if row.service_uuids.len()<64&&!row.service_uuids.contains(&id){row.service_uuids.push(id)}}}
            if let Ok(ids)=adv.ManufacturerData(){for item in ids.into_iter().take(32){if let Ok(id)=item.CompanyId(){if row.manufacturer_ids.len()<32&&!row.manufacturer_ids.contains(&id){row.manufacturer_ids.push(id)}}}}
            Ok(())
        });
        let token=watcher.Received(&handler).map_err(|e|e.to_string())?;
        let result=(||->Result<(),String>{
            watcher.Start().map_err(|e|e.to_string())?;
            let until=Instant::now()+Duration::from_secs(5);
            while Instant::now()<until{
                if watcher.Status().map_err(|e|e.to_string())?==BluetoothLEAdvertisementWatcherStatus::Aborted{return Err("Windows aborted BLE discovery; check Bluetooth radio and permissions".into())}
                std::thread::sleep(Duration::from_millis(100));
            }Ok(())
        })();
        let _=watcher.Stop();let _=watcher.RemoveReceived(token);
        result?;
        let mut rows=records.lock().unwrap_or_else(|e|e.into_inner());
        Ok(std::mem::take(&mut *rows).into_values().collect())
    }
    pub fn snapshot(scan:bool)->Result<Snapshot,String>{
        let mut out=Snapshot{scanned:scan,..Default::default()};
        match crate::device_management::bluetooth_snapshot(scan){
            Ok((radios,classic))=>{out.radios=radios;out.classic=classic}
            Err(e)=>out.errors.push(format!("Classic Bluetooth: {e}"))
        }
        match Apartment::new(){
            Ok(_apartment)=>{
                match radios(){Ok(v)=>out.power_radios=v,Err(e)=>out.errors.push(format!("Radio state: {e}"))}
                match known(){Ok(v)=>out.le=v,Err(e)=>out.errors.push(format!("Paired BLE inventory: {e}"))}
                if scan{match scan_le(){Ok(v)=>out.le.extend(v),Err(e)=>out.errors.push(format!("BLE scan: {e}"))}}
            }
            Err(e)=>out.errors.push(format!("Windows Runtime: {e}"))
        }
        out.captured_at=SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64;
        Ok(out)
    }
    pub fn execute(action:Action)->Result<String,String>{
        match action{
            Action::ClassicPair{id}=>crate::device_management::classic_pair(&id),
            Action::ClassicForget{id}=>crate::device_management::execute(crate::device_management::DeviceAction::BluetoothForget{id}),
            action=>{
                let _apartment=Apartment::new().map_err(|e|e.to_string())?;
                let result=match action{
                    Action::LePair{address:addr,address_type}=>{
                        let addr=address(&addr)?;
                        if ![0,1,2].contains(&address_type){return Err("Invalid BLE address type".into())}
                        let device=BluetoothLEDevice::FromBluetoothAddressWithBluetoothAddressTypeAsync(addr,BluetoothAddressType(address_type)).and_then(|op|op.join()).map_err(|e|e.to_string())?;
                        let pairing=device.DeviceInformation().and_then(|d|d.Pairing()).map_err(|e|e.to_string())?;
                        let status=pairing.PairAsync().and_then(|op|op.join()).and_then(|r|r.Status()).map_err(|e|e.to_string())?;
                        if status==DevicePairingResultStatus::Paired||status==DevicePairingResultStatus::AlreadyPaired{Ok("Windows reports the BLE device is paired".into())}else{Err(format!("BLE pairing result: {}",status.0))}
                    }
                    Action::LeForget{endpoint_id}=>{
                        // Match the exact currently paired BLE endpoint; never
                        // allow arbitrary DeviceInformation IDs from the caller.
                        if !known().map_err(|e|e.to_string())?.iter().any(|d|d.endpoint_id.as_deref()==Some(&endpoint_id)){return Err("Paired BLE endpoint no longer present".into())}
                        let props=windows_collections::IIterable::<HSTRING>::from(Vec::<HSTRING>::new());
                        let device=DeviceInformation::CreateFromIdAsyncWithKindAndAdditionalProperties(&HSTRING::from(endpoint_id),&props,DeviceInformationKind::AssociationEndpoint).and_then(|op|op.join()).map_err(|e|e.to_string())?;
                        let status=device.Pairing().and_then(|p|p.UnpairAsync()).and_then(|op|op.join()).and_then(|r|r.Status()).map_err(|e|e.to_string())?;
                        if status==DeviceUnpairingResultStatus::Unpaired||status==DeviceUnpairingResultStatus::AlreadyUnpaired{Ok("Windows reports the BLE device is unpaired".into())}else{Err(format!("BLE unpairing result: {}",status.0))}
                    }
                    Action::Power{enabled}=>{
                        let access=Radio::RequestAccessAsync().and_then(|op|op.join()).map_err(|e|e.to_string())?;
                        if access!=RadioAccessStatus::Allowed{return Err(format!("Windows radio access not granted ({})",access.0))}
                        let radios=Radio::GetRadiosAsync().and_then(|op|op.join()).map_err(|e|e.to_string())?;
                        let mut count=0;
                        for radio in radios{
                            if radio.Kind().ok()!=Some(RadioKind::Bluetooth){continue}
                            let result=radio.SetStateAsync(if enabled{WinState::On}else{WinState::Off}).and_then(|op|op.join()).map_err(|e|e.to_string())?;
                            if result!=RadioAccessStatus::Allowed{return Err(format!("Radio change denied ({}) after {count} radio(s) accepted",result.0))}
                            count+=1;
                        }
                        if count==0{Err("No Windows Bluetooth radios reported".into())}else{Ok(format!("Windows accepted the power request for {count} Bluetooth radio(s)"))}
                    }
                    _=>unreachable!()
                };result
            }
        }
    }
}
#[cfg(windows)]pub use native::{snapshot,execute};
#[cfg(not(windows))]pub fn snapshot(_:bool)->Result<Snapshot,String>{Err("Windows only".into())}
#[cfg(not(windows))]pub fn execute(_:Action)->Result<String,String>{Err("Windows only".into())}
#[cfg(test)]mod tests{
    use super::*;
    #[test]fn address_validation(){assert_eq!(address("AABBCCDDEEFF"),Ok(0xAABBCCDDEEFF));assert!(address("00").is_err());assert!(address("000000000000").is_err());assert!(address("AA:BB:CC:DD:EE:FF").is_err());}
    #[test]fn closed_action_schema(){assert!(serde_json::from_str::<Action>(r#"{"kind":"lePair","address":"AABBCCDDEEFF","addressType":1}"#).is_ok());assert!(serde_json::from_str::<Action>(r#"{"kind":"power","enabled":true,"command":"bad"}"#).is_err());}
}
