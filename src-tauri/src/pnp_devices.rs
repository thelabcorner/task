//! SetupAPI inventory and exact-instance Configuration Manager actions.
use serde::{Deserialize,Serialize};

#[derive(Debug,Serialize,Clone)]
#[serde(rename_all="camelCase")]
pub struct PnpDevice {
    pub id:String,pub name:String,pub class:String,pub class_name:String,pub manufacturer:String,
    pub class_guid:String,pub class_icon:Option<String>,pub icon:Option<String>,pub hidden_in_manager:bool,
    pub service:String,pub location:String,pub hardware_ids:Vec<String>,pub parent:Option<String>,
    pub driver_version:Option<String>,pub driver_provider:Option<String>,pub driver_inf:Option<String>,
    pub present:bool,pub status:Option<u32>,pub problem:Option<u32>,pub can_enable:bool,pub can_disable:bool,
    }
#[derive(Debug,Serialize,Clone)]
#[serde(rename_all="camelCase")]
pub struct PnpSnapshot {pub devices:Vec<PnpDevice>,pub icons:std::collections::BTreeMap<String,String>,pub truncated:bool,pub captured_at:u64}
#[derive(Debug,Deserialize)]
#[serde(rename_all="camelCase",rename_all_fields="camelCase",tag="kind",deny_unknown_fields)]
pub enum PnpAction {
    Rescan, SetEnabled {id:String,expected_problem:u32,enabled:bool},
    Properties {id:String},
    UpdateDriver {id:String},
    RollbackDriver {id:String,expected_driver_inf:Option<String>,expected_driver_version:Option<String>},
    UninstallDevice {id:String,expected_driver_inf:Option<String>,expected_driver_version:Option<String>},
}
static INVENTORY: std::sync::Mutex<Option<(std::time::Instant,PnpSnapshot)>> = std::sync::Mutex::new(None);
pub fn cached_collect(force:bool)->Result<PnpSnapshot,String>{
    let mut cache=INVENTORY.lock().unwrap_or_else(|e|e.into_inner());
    if !force {if let Some((at,snapshot))=cache.as_ref(){if at.elapsed()<std::time::Duration::from_secs(20){return Ok(snapshot.clone())}}}
    let snapshot=collect()?;
    *cache=Some((std::time::Instant::now(),snapshot.clone()));
    Ok(snapshot)
}
pub fn invalidate(){
    *INVENTORY.lock().unwrap_or_else(|e|e.into_inner())=None;
}
// Device Manager follows the capabilities reported by the PnP manager, not
// an application-maintained list of device classes.
fn controllable_instance(id:&str)->bool{valid_id(id)&&!id.eq_ignore_ascii_case("HTREE\\ROOT\\0")}
fn valid_id(id:&str)->bool{!id.is_empty()&&id.encode_utf16().count()<512&&!id.chars().any(char::is_control)}
#[cfg(windows)]
mod native {
    use super::*;
    use std::{collections::{BTreeMap,HashMap,HashSet},ptr::{null,null_mut},time::{SystemTime,UNIX_EPOCH}};
    use windows_sys::Win32::{Devices::{DeviceAndDriverInstallation::*,Properties::*},Foundation::{GetLastError,DEVPROPKEY}};
    struct Set(HDEVINFO);
    impl Drop for Set{fn drop(&mut self){unsafe{SetupDiDestroyDeviceInfoList(self.0);}}}
    fn decode(s:&[u16])->String{String::from_utf16_lossy(&s[..s.iter().position(|&c|c==0).unwrap_or(s.len())])}
    fn reg(set:HDEVINFO,data:&SP_DEVINFO_DATA,key:u32)->Vec<String>{
        let mut buf=[0u16;4096];let mut size=0;
        let ok=unsafe{SetupDiGetDeviceRegistryPropertyW(set,data,key,null_mut(),buf.as_mut_ptr().cast(),(buf.len()*2) as u32,&mut size)};
        if ok==0||size as usize>buf.len()*2{return vec![]}
        buf[..size as usize/2].split(|&c|c==0).filter(|v|!v.is_empty()).map(String::from_utf16_lossy).collect()
    }
    fn first(set:HDEVINFO,data:&SP_DEVINFO_DATA,key:u32)->String{reg(set,data,key).into_iter().next().unwrap_or_default()}
    fn prop(set:HDEVINFO,data:&SP_DEVINFO_DATA,key:&DEVPROPKEY)->Option<String>{
        let mut buf=[0u16;1024];let mut size=0;let mut ty=0;
        let ok=unsafe{SetupDiGetDevicePropertyW(set,data,key,&mut ty,buf.as_mut_ptr().cast(),(buf.len()*2) as u32,&mut size,0)};
        if ok==0||ty!=DEVPROP_TYPE_STRING||size as usize>buf.len()*2{return None}
        let value=decode(&buf[..size as usize/2]);if value.is_empty(){None}else{Some(value)}
    }
    fn guid(g:&windows_sys::core::GUID)->String{format!("{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",g.data1,g.data2,g.data3,g.data4[0],g.data4[1],g.data4[2],g.data4[3],g.data4[4],g.data4[5],g.data4[6],g.data4[7])}
    #[derive(Clone)]
    struct ClassInfo { name:String, hidden:bool, icon:Option<String> }
    #[derive(Default)]
    struct Icons { by_data:HashMap<String,String>, data:BTreeMap<String,String> }
    impl Icons {
        fn insert(&mut self, data:Option<String>)->Option<String>{
            let data=data?;
            if let Some(key)=self.by_data.get(&data){return Some(key.clone())}
            if self.data.len()>=1024{return None}
            let key=format!("pnp-{}",self.data.len());
            self.by_data.insert(data.clone(),key.clone());
            self.data.insert(key.clone(),data);
            Some(key)
        }
    }
    fn class_info(g:&windows_sys::core::GUID,class:&str,icons:&mut Icons,cache:&mut IconCache<String>)->ClassInfo{
        let mut buf=[0u16;256];
        let name=if unsafe{SetupDiGetClassDescriptionW(g,buf.as_mut_ptr(),buf.len() as u32,null_mut())}!=0{decode(&buf)}else if class.is_empty(){"Other devices".into()}else{class.into()};
        let(mut ty,mut hidden,mut size)=(0,0u8,0);
        let ok=unsafe{SetupDiGetClassPropertyW(g,&DEVPKEY_DeviceClass_NoDisplayClass,&mut ty,&mut hidden,1,&mut size,DICLASSPROP_INSTALLER)};
        let hidden=ok!=0&&ty==DEVPROP_TYPE_BOOLEAN&&size==1&&hidden!=0;
        let image=cache.get_or_load(guid(g),||{
            let mut handle=null_mut();
            if unsafe{SetupDiLoadClassIcon(g,&mut handle,null_mut())}!=0{crate::process_icons::owned_icon_data_url(handle)}else{None}
        });
        let icon=icons.insert(image);
        ClassInfo{name,hidden,icon}
    }
    fn device_icon(set:HDEVINFO,data:&SP_DEVINFO_DATA)->Option<String>{
        let mut handle=null_mut();
        if unsafe{SetupDiLoadDeviceIcon(set,data,32,32,0,&mut handle)}==0{return None}
        crate::process_icons::owned_icon_data_url(handle)
    }
    // Icons are assets, not telemetry. Successful images have no time-based
    // expiry. Status overlays are rendered separately; unplugging a device
    // must not evict its icon. Cache failed lookups briefly to avoid retry storms.
    type IconKey=(String,String,Option<String>,Option<String>);
    struct IconEntry { image:Option<String>, used:u64, loaded:std::time::Instant }
    struct IconCache<K> { entries:HashMap<K,IconEntry>, clock:u64, capacity:usize, loads:u64 }
    impl<K:std::hash::Hash+Eq+Clone> IconCache<K> {
        fn new(capacity:usize)->Self{Self{entries:HashMap::new(),clock:0,capacity,loads:0}}
        fn get_or_load(&mut self,key:K,load:impl FnOnce()->Option<String>)->Option<String>{
            self.get_or_load_at(key,std::time::Instant::now(),load)
        }
        fn get_or_load_at(&mut self,key:K,now:std::time::Instant,load:impl FnOnce()->Option<String>)->Option<String>{
            self.clock+=1;
            if let Some(entry)=self.entries.get_mut(&key){
                if entry.image.is_some()||now.saturating_duration_since(entry.loaded)<std::time::Duration::from_secs(300){
                    entry.used=self.clock;
                    return entry.image.clone()
                }
            }
            if !self.entries.contains_key(&key)&&self.entries.len()>=self.capacity {
                if let Some(oldest)=self.entries.iter().min_by_key(|(_,e)|e.used).map(|(k,_)|k.clone()){
                    self.entries.remove(&oldest);
                }
            }
            self.loads+=1;
            let image=load();
            self.entries.insert(key,IconEntry{image:image.clone(),used:self.clock,loaded:now});
            image
        }
    }
    struct IconCaches { devices:IconCache<IconKey>, classes:IconCache<String> }
    static ICON_CACHES:std::sync::LazyLock<std::sync::Mutex<IconCaches>>=std::sync::LazyLock::new(||std::sync::Mutex::new(IconCaches{devices:IconCache::new(4096),classes:IconCache::new(512)}));
    fn invalidate_device_icon(target:&str){
        ICON_CACHES.lock().unwrap_or_else(|e|e.into_inner()).devices.entries.retain(|key,_|!key.0.eq_ignore_ascii_case(target));
    }
    #[cfg(test)]
    pub(super) fn icon_load_counts()->(u64,u64){
        let cache=ICON_CACHES.lock().unwrap_or_else(|e|e.into_inner());
        (cache.devices.loads,cache.classes.loads)
    }
    #[cfg(test)]
    #[test]
    fn icon_assets_survive_age_and_cache_misses_are_bounded(){
        let mut cache=IconCache::new(2);
        let start=std::time::Instant::now();
        let later=start+std::time::Duration::from_secs(86400);
        assert_eq!(cache.get_or_load_at("a",start,||Some("icon-a".into())).as_deref(),Some("icon-a"));
        assert_eq!(cache.get_or_load_at("a",later,||panic!("successful icons do not expire")).as_deref(),Some("icon-a"));
        assert_eq!(cache.get_or_load_at("b",later,||None),None);
        assert_eq!(cache.get_or_load_at("b",later,||panic!("negative lookup is cached")),None);
        let retry=later+std::time::Duration::from_secs(301);
        assert_eq!(cache.get_or_load_at("b",retry,||Some("icon-b".into())).as_deref(),Some("icon-b"));
        cache.get_or_load_at("a",retry,||panic!("cache hit"));
        cache.get_or_load_at("c",retry,||Some("icon-c".into()));
        assert!(cache.entries.contains_key("a"));
        assert!(!cache.entries.contains_key("b"));
        assert_eq!(cache.entries.len(),2);
        assert_eq!(cache.loads,4);
    }
    fn id(set:HDEVINFO,data:&SP_DEVINFO_DATA)->Option<String>{
        let mut buf=[0u16;512];
        if unsafe{SetupDiGetDeviceInstanceIdW(set,data,buf.as_mut_ptr(),buf.len() as u32,null_mut())}==0{return None}
        Some(decode(&buf))
    }
    fn open(present:bool)->Result<Set,String>{
        let h=unsafe{SetupDiGetClassDevsW(null(),null(),null_mut(),DIGCF_ALLCLASSES|if present{DIGCF_PRESENT}else{0})};
        if h == -1{Err(std::io::Error::last_os_error().to_string())}else{Ok(Set(h))}
    }
    fn status(dev:u32)->Option<(u32,u32)>{
        let(mut flags,mut problem)=(0,0);
        (unsafe{CM_Get_DevNode_Status(&mut flags,&mut problem,dev,0)}==CR_SUCCESS).then_some((flags,problem))
    }
    fn exact(target:&str)->Result<(Set,SP_DEVINFO_DATA),String>{
        if !valid_id(target){return Err("Invalid device instance identity".into())}
        let h=unsafe{SetupDiCreateDeviceInfoList(null(),null_mut())};
        if h == -1{return Err(std::io::Error::last_os_error().to_string())}
        let set=Set(h);
        let wide:Vec<u16>=target.encode_utf16().chain([0]).collect();
        let mut data=SP_DEVINFO_DATA{cbSize:std::mem::size_of::<SP_DEVINFO_DATA>() as u32,..unsafe{std::mem::zeroed()}};
        if unsafe{SetupDiOpenDeviceInfoW(h,wide.as_ptr(),null_mut(),0,&mut data)}==0{return Err(std::io::Error::last_os_error().to_string())}
        if !id(h,&data).is_some_and(|value|value.eq_ignore_ascii_case(target)){return Err("Device instance identity changed".into())}
        Ok((set,data))
    }
    fn driver_matches(set:&Set,data:&SP_DEVINFO_DATA,inf:&Option<String>,version:&Option<String>)->Result<(),String>{
        if &prop(set.0,data,&DEVPKEY_Device_DriverInfPath)!=inf||&prop(set.0,data,&DEVPKEY_Device_DriverVersion)!=version {
            return Err("Driver changed; refresh before retrying".into())
        }
        Ok(())
    }
    fn driver_result(ok:i32,reboot:i32,operation:&str)->Result<String,String>{
        if ok!=0{return Ok(format!("{operation} completed.{}",if reboot!=0{" Windows requires a restart."}else{""}))}
        let code=unsafe{GetLastError()};
        match code {1223=>Ok("Windows dialog canceled; no success reported.".into()),5=>Err("Access denied. Windows requires administrator privileges for this operation.".into()),259=>Err("Windows reports no backup driver or matching item.".into()),_=>Err(format!("{operation} failed: Windows error {code} ({})",std::io::Error::from_raw_os_error(code as i32)))}
    }
    fn properties(target:&str)->Result<String,String>{
        let (_set,_data)=exact(target)?;
        if target.contains('"')||target.ends_with('\\'){return Err("Unsupported device instance path syntax".into())}
        use std::os::windows::process::CommandExt;
        use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
        let mut path=[0u16;32768];
        let n=unsafe{GetSystemDirectoryW(path.as_mut_ptr(),path.len() as u32)} as usize;
        if n==0||n>=path.len(){return Err(std::io::Error::last_os_error().to_string())}
        let dir=std::path::PathBuf::from(String::from_utf16_lossy(&path[..n]));
        let dll=dir.join("devmgr.dll");
        let result=std::process::Command::new(dir.join("rundll32.exe"))
            .raw_arg(format!("\"{}\",DeviceProperties_RunDLL /DeviceID \"{}\"",dll.display(),target))
            .status().map_err(|e|e.to_string())?;
        if result.success(){Ok("Windows device properties dialog process closed.".into())}else{Err(format!("Windows properties dialog process failed: {result}"))}
    }
    fn enumerate(set:&Set,mut f:impl FnMut(SP_DEVINFO_DATA)->bool)->Result<bool,String>{
        for n in 0..20_000{
            let mut data=SP_DEVINFO_DATA{cbSize:std::mem::size_of::<SP_DEVINFO_DATA>() as u32,..unsafe{std::mem::zeroed()}};
            if unsafe{SetupDiEnumDeviceInfo(set.0,n,&mut data)}==0{
                let code=unsafe{GetLastError()};return if code==259{Ok(false)}else{Err(format!("SetupAPI enumeration failed ({code})"))}
            }
            if !f(data){return Ok(false)}
        }
        Ok(true)
    }
    pub fn collect()->Result<PnpSnapshot,String>{
        let live=open(true)?;let mut present=HashSet::new();
        let truncated_live=enumerate(&live,|data|{if let Some(id)=id(live.0,&data){present.insert(id.to_ascii_uppercase());}true})?;
        let all=open(false)?;let mut devices=Vec::new();let mut classes=HashMap::new();let mut icons=Icons::default();let mut icon_attempts=0usize;
        let mut cache=ICON_CACHES.lock().unwrap_or_else(|e|e.into_inner());
        let truncated=enumerate(&all,|data|{
            let Some(id)=id(all.0,&data) else{return true};
            let is_present=present.contains(&id.to_ascii_uppercase());
            let class=first(all.0,&data,SPDRP_CLASS);
            let class_guid=guid(&data.ClassGuid);
            let info=classes.entry(class_guid.clone()).or_insert_with(||class_info(&data.ClassGuid,&class,&mut icons,&mut cache.classes)).clone();
            let mut name=first(all.0,&data,SPDRP_FRIENDLYNAME);
            if name.is_empty(){name=first(all.0,&data,SPDRP_DEVICEDESC)}
            if name.is_empty(){name=id.clone()}
            let state=if is_present{status(data.DevInst)}else{None};
            let (flags,problem)=state.map(|(a,b)|(Some(a),Some(b))).unwrap_or((None,None));
            let hidden_in_manager=info.hidden||flags.is_some_and(|s|s&DN_NO_SHOW_IN_DM!=0);
            // Resolve device-specific resources for present devices; inactive rows
            // use their native class icon. Bound extraction independently of PnP count.
            let driver_version=prop(all.0,&data,&DEVPKEY_Device_DriverVersion);
            let driver_inf=prop(all.0,&data,&DEVPKEY_Device_DriverInfPath);
            let icon=if is_present&&icon_attempts<2048{
                icon_attempts+=1;
                let key=(id.to_ascii_uppercase(),class_guid.clone(),driver_version.clone(),driver_inf.clone());
                icons.insert(cache.devices.get_or_load(key,||device_icon(all.0,&data)))
            }else{None};
            let can_enable=is_present&&controllable_instance(&id)&&problem==Some(CM_PROB_DISABLED);
            let can_disable=is_present&&controllable_instance(&id)&&problem!=Some(CM_PROB_DISABLED)&&flags.is_some_and(|s|s&DN_DISABLEABLE!=0);
            devices.push(PnpDevice{id,name,class,class_name:info.name,class_guid,class_icon:info.icon,icon,hidden_in_manager,manufacturer:first(all.0,&data,SPDRP_MFG),
                service:first(all.0,&data,SPDRP_SERVICE),location:first(all.0,&data,SPDRP_LOCATION_INFORMATION),
                hardware_ids:reg(all.0,&data,SPDRP_HARDWAREID),parent:prop(all.0,&data,&DEVPKEY_Device_Parent),
                driver_version,
                driver_provider:prop(all.0,&data,&DEVPKEY_Device_DriverProvider),
                driver_inf,
                present:is_present,status:flags,problem,can_enable,can_disable});
            true
        })?;
        Ok(PnpSnapshot{devices,icons:icons.data,truncated:truncated||truncated_live,captured_at:SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64})
    }
    #[cfg(test)]
    pub(super) fn validate_exact_lookup(target:&str)->Result<(),String>{exact(target).map(|_|())}
    fn result(code:u32)->Result<String,String>{
        if code==CR_SUCCESS{Ok("Windows accepted the operation; inspect refreshed device status.".into())}
        else if code==CR_NEED_RESTART{Ok("Windows reports that a restart is required.".into())}
        else{Err(format!("Configuration Manager rejected the operation (CONFIGRET 0x{code:08X})."))}
    }
    pub fn act(action:PnpAction)->Result<String,String>{
        match action{
            PnpAction::Properties{id}=>properties(&id),
            PnpAction::UpdateDriver{id}=>{
                let(set,data)=exact(&id)?;let mut reboot=0;
                let ok=unsafe{DiShowUpdateDevice(null_mut(),set.0,&data,0,&mut reboot)};
                let result=driver_result(ok,reboot,"Driver update");
                if ok!=0{invalidate_device_icon(&id)}
                result
            }
            PnpAction::RollbackDriver{id,expected_driver_inf,expected_driver_version}=>{
                let(set,data)=exact(&id)?;
                driver_matches(&set,&data,&expected_driver_inf,&expected_driver_version)?;
                let mut reboot=0;let ok=unsafe{DiRollbackDriver(set.0,&data,null_mut(),0,&mut reboot)};
                let result=driver_result(ok,reboot,"Driver rollback");
                if ok!=0{invalidate_device_icon(&id)}
                result
            }
            PnpAction::UninstallDevice{id,expected_driver_inf,expected_driver_version}=>{
                if !controllable_instance(&id){return Err("The root device cannot be uninstalled".into())}
                let(set,data)=exact(&id)?;
                driver_matches(&set,&data,&expected_driver_inf,&expected_driver_version)?;
                let mut reboot=0;let ok=unsafe{DiUninstallDevice(null_mut(),set.0,&data,0,&mut reboot)};
                driver_result(ok,reboot,"Device uninstall")
            }
            PnpAction::Rescan=>{let mut root=0;let code=unsafe{CM_Locate_DevNodeW(&mut root,null(),CM_LOCATE_DEVNODE_NORMAL)};
                if code!=CR_SUCCESS{return result(code)} result(unsafe{CM_Reenumerate_DevNode(root,CM_REENUMERATE_NORMAL)})}
            PnpAction::SetEnabled{id:target,expected_problem,enabled}=>{
                let (_set,data)=exact(&target)?;
                if !controllable_instance(&target){return Err("The root device cannot be controlled".into())}
                let mut instance=0;
                let mut wide:Vec<u16>=target.encode_utf16().chain([0]).collect();
                if unsafe{CM_Locate_DevNodeW(&mut instance,wide.as_mut_ptr(),CM_LOCATE_DEVNODE_NORMAL)}!=CR_SUCCESS||instance!=data.DevInst{return Err("Device is no longer present".into())}
                let (flags,problem)=status(data.DevInst).ok_or("Device status unavailable")?;
                if problem!=expected_problem{return Err("Device state changed; refresh and retry".into())}
                if enabled&&problem==CM_PROB_DISABLED{result(unsafe{CM_Enable_DevNode(data.DevInst,0)})}
                else if !enabled&&problem!=CM_PROB_DISABLED&&flags&DN_DISABLEABLE!=0{result(unsafe{CM_Disable_DevNode(data.DevInst,CM_DISABLE_PERSIST)})}
                else{Err("Requested state change is not available".into())}
            }
        }
    }
}
#[cfg(windows)]pub use native::{collect,act};
#[cfg(not(windows))]pub fn collect()->Result<PnpSnapshot,String>{Err("Windows only".into())}
#[cfg(not(windows))]pub fn act(_:PnpAction)->Result<String,String>{Err("Windows only".into())}
#[cfg(test)]mod tests{
    use super::*;
    #[cfg(windows)]
    #[test]
    fn local_inventory_read_only(){
        let snapshot=collect().expect("read local Windows PnP inventory");
        assert!(!snapshot.devices.is_empty());
        assert!(snapshot.devices.iter().any(|d|d.present));
        assert!(!snapshot.icons.is_empty(),"Windows setup icons must be available");
        let mut visible_classes=std::collections::BTreeSet::new();
        let mut native_icons=0usize;
        let mut identities=std::collections::HashSet::new();
        for d in &snapshot.devices{
            assert!(valid_id(&d.id));
            assert!(identities.insert(d.id.to_ascii_uppercase()));
            assert!(!(d.can_enable&&d.can_disable));
            assert!(!d.can_enable||d.present&&d.problem==Some(22));
            assert!(!d.can_disable||d.present&&d.problem!=Some(22)&&d.status.is_some());
            for key in [d.class_icon.as_ref(),d.icon.as_ref()].into_iter().flatten(){
                assert!(snapshot.icons.get(key).is_some_and(|url|url.starts_with("data:image/png;base64,")));
            }
            if d.present&&!d.hidden_in_manager{
                visible_classes.insert((&d.class_guid,&d.class_name));
                if d.icon.is_some()||d.class_icon.is_some(){native_icons+=1}
            }
        }
        assert!(native_icons>0);
        eprintln!("{} visible setup classes, {} visible devices with Windows icons, {} unique icon images",visible_classes.len(),native_icons,snapshot.icons.len());
        eprintln!("Read {} PnP devices; {} present; truncated={}",snapshot.devices.len(),snapshot.devices.iter().filter(|d|d.present).count(),snapshot.truncated);
    }
    #[test]fn scope(){assert!(controllable_instance("PCI\\VEN_1234\\1"));assert!(!controllable_instance("HTREE\\ROOT\\0"));assert!(!valid_id(""));assert!(!valid_id("bad\0id"));}
    #[test]fn wire(){
        assert!(serde_json::from_str::<PnpAction>(r#"{"kind":"setEnabled","id":"device","expectedProblem":22,"enabled":true}"#).is_ok());
        for kind in ["properties","updateDriver"]{
            assert!(serde_json::from_value::<PnpAction>(serde_json::json!({"kind":kind,"id":"device"})).is_ok());
        }
        for kind in ["rollbackDriver","uninstallDevice"]{
            assert!(serde_json::from_value::<PnpAction>(serde_json::json!({"kind":kind,"id":"device","expectedDriverInf":"oem1.inf","expectedDriverVersion":"1.0"})).is_ok());
            assert!(serde_json::from_value::<PnpAction>(serde_json::json!({"kind":kind,"id":"device","force":true})).is_err());
        }
        assert!(serde_json::from_str::<PnpAction>(r#"{"kind":"remove","id":"device"}"#).is_err());
    }
    #[cfg(windows)]
    #[test]fn snapshot_cache_read_only(){
        let cold_start=std::time::Instant::now();
        let first=cached_collect(true).expect("fresh inventory");
        let cold=cold_start.elapsed();
        let start=std::time::Instant::now();
        let second=cached_collect(false).expect("cached inventory");
        let hit=start.elapsed();
        assert_eq!(first.captured_at,second.captured_at);
        assert_eq!(first.devices.len(),second.devices.len());
        let target=first.devices.iter().find(|d|d.present).expect("present device");
        native::validate_exact_lookup(&target.id).expect("resolve exact device instance without mutation");
        let loads_before=native::icon_load_counts();
        invalidate();
        let start=std::time::Instant::now();
        let refreshed=cached_collect(true).expect("refresh reusing cached icons");
        let warm=start.elapsed();
        assert!(!refreshed.icons.is_empty());
        let loads_after=native::icon_load_counts();
        // On an unchanged inventory, even a forced refresh after invalidation
        // must make zero new device or class icon extraction calls.
        let signature=|snapshot:&PnpSnapshot|snapshot.devices.iter().filter(|d|d.present)
            .map(|d|(d.id.clone(),d.class_guid.clone(),d.driver_inf.clone(),d.driver_version.clone()))
            .collect::<std::collections::BTreeSet<_>>();
        if signature(&first)==signature(&refreshed){assert_eq!(loads_before,loads_after);}
        eprintln!("New icon extraction calls: device={}, class={}",loads_after.0-loads_before.0,loads_after.1-loads_before.1);
        eprintln!("Inventory cold={cold:?}, snapshot hit={hit:?}, explicit refresh={warm:?}");
    }
}
