//! Explicit, local device operations. No arbitrary shell, elevation, or background mutations.
use serde::{Deserialize, Serialize};

#[derive(Debug, Serialize, Default)]
#[serde(rename_all="camelCase")]
pub struct WirelessInventory {
    pub wifi: Vec<WifiInterface>,
    pub wifi_error: Option<String>,
    pub bluetooth: Vec<BluetoothDevice>,
    pub bluetooth_radio: bool,
    pub bluetooth_error: Option<String>,
}
#[derive(Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct WifiInterface {
    pub id: String, pub name: String, pub state: String, pub profiles: Vec<String>,
    pub profile_error: Option<String>,
}
#[derive(Debug, Serialize, Clone)]
#[serde(rename_all="camelCase")]
pub struct BluetoothDevice {
    pub id: String, pub name: String, pub connected: bool, pub paired: bool,
    pub remembered:bool, pub class_of_device:u32, pub last_seen:Option<String>,
    pub last_used:Option<String>, pub radio_id:String,
}
#[derive(Debug,Serialize)]
#[serde(rename_all="camelCase")]
pub struct BluetoothRadio {pub id:String,pub name:String,pub manufacturer:u16,pub lmp_subversion:u16,pub discoverable:bool,pub connectable:bool}
#[derive(Debug, Serialize)]
#[serde(rename_all="camelCase")]
pub struct VolumeIdentity { pub mount: String, pub id: String, pub label: String, pub serial: u32 }

#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase", rename_all_fields="camelCase", tag="kind", deny_unknown_fields)]
pub enum DeviceAction {
    OpenSettings { page: SettingsPage },
    OpenVolume { mount: String },
    RenameVolume { mount: String, id: String, serial: u32, expected_label: String, label: String },
    WifiConnect { interface_id: String, profile: String },
    WifiDisconnect { interface_id: String },
    BluetoothForget { id: String },
    FlushDns,
}
#[derive(Debug, Deserialize)]
#[serde(rename_all="camelCase")]
pub enum SettingsPage { Storage, Network, Wifi, Bluetooth, Graphics, Display, Devices }
impl SettingsPage {
    fn uri(&self)-> &'static str {
        match self {
            Self::Storage=>"ms-settings:storagesense", Self::Network=>"ms-settings:network-advancedsettings",
            Self::Wifi=>"ms-settings:network-wifi", Self::Bluetooth=>"ms-settings:bluetooth",
            Self::Graphics=>"ms-settings:display-advancedgraphics", Self::Display=>"ms-settings:display",
            Self::Devices=>"ms-settings:connecteddevices",
        }
    }
}

fn valid_mount(mount:&str)->bool {
    let b=mount.as_bytes();
    b.len()==3 && b[0].is_ascii_alphabetic() && b[1]==b':' && b[2]==b'\\'
}
fn valid_label(label:&str)->bool {
    label.encode_utf16().count()<=32 && !label.chars().any(|c|c.is_control() || "\\/:*?\"<>|".contains(c))
}
#[cfg(windows)]
mod native {
    use super::*;
    use std::{ffi::c_void, ptr::{null,null_mut}};
    use windows_sys::Win32::{
        Foundation::{CloseHandle,GetLastError,HANDLE},
        NetworkManagement::WiFi::*,
        Devices::Bluetooth::*,
        Storage::FileSystem::{GetVolumeNameForVolumeMountPointW,GetVolumeInformationW,SetVolumeLabelW},
        UI::Shell::ShellExecuteW,
        UI::WindowsAndMessaging::SW_SHOWNORMAL,
    };
    fn wide(s:&str)->Vec<u16>{s.encode_utf16().chain([0]).collect()}
    fn decode(s:&[u16])->String{String::from_utf16_lossy(&s[..s.iter().position(|&c|c==0).unwrap_or(s.len())])}
    fn status(code:u32)->Result<(),String>{if code==0{Ok(())}else{Err(format!("Windows error {code}: {}",std::io::Error::from_raw_os_error(code as i32)))}}
    fn last()->String{let code=unsafe{GetLastError()};status(code).err().unwrap_or_else(||"Windows operation failed".into())}
    fn guid(g:&windows_sys::core::GUID)->String{
        format!("{:08x}-{:04x}-{:04x}-{:02x}{:02x}-{:02x}{:02x}{:02x}{:02x}{:02x}{:02x}",g.data1,g.data2,g.data3,g.data4[0],g.data4[1],g.data4[2],g.data4[3],g.data4[4],g.data4[5],g.data4[6],g.data4[7])
    }
    struct Wlan(HANDLE);
    impl Drop for Wlan {fn drop(&mut self){unsafe{WlanCloseHandle(self.0,null());}}}
    struct WlanMem(*mut c_void);
    impl Drop for WlanMem {fn drop(&mut self){if !self.0.is_null(){unsafe{WlanFreeMemory(self.0);}}}}
    impl Wlan {
        fn open()->Result<Self,String>{
            let mut handle=null_mut();let mut version=0;
            status(unsafe{WlanOpenHandle(2,null(),&mut version,&mut handle)})?;
            Ok(Self(handle))
        }
        fn interfaces(&self)->Result<Vec<WLAN_INTERFACE_INFO>,String>{
            let mut p=null_mut();
            status(unsafe{WlanEnumInterfaces(self.0,null(),&mut p)})?;
            let _mem=WlanMem(p.cast());
            if p.is_null(){return Err("WLAN returned no interface buffer".into())}
            // Flexible array member supplied by Windows; reject anomalous counts.
            let n=unsafe{(*p).dwNumberOfItems} as usize;
            if n>128{return Err("WLAN interface limit exceeded".into())}
            Ok(unsafe{std::slice::from_raw_parts(std::ptr::addr_of!((*p).InterfaceInfo).cast::<WLAN_INTERFACE_INFO>(),n)}.to_vec())
        }
        fn profiles(&self,g:&windows_sys::core::GUID)->Result<Vec<String>,String>{
            let mut p=null_mut();status(unsafe{WlanGetProfileList(self.0,g,null(),&mut p)})?;
            let _mem=WlanMem(p.cast());
            if p.is_null(){return Err("WLAN returned no profile buffer".into())}
            let n=unsafe{(*p).dwNumberOfItems} as usize;
            if n>512{return Err("WLAN profile limit exceeded".into())}
            Ok(unsafe{std::slice::from_raw_parts(std::ptr::addr_of!((*p).ProfileInfo).cast::<WLAN_PROFILE_INFO>(),n)}.iter().map(|p|decode(&p.strProfileName)).collect())
        }
        fn target(&self,id:&str)->Result<WLAN_INTERFACE_INFO,String>{
            self.interfaces()?.into_iter().find(|i|guid(&i.InterfaceGuid)==id).ok_or("Wireless interface no longer present".into())
        }
    }
    fn wifi()->Result<Vec<WifiInterface>,String>{
        let wlan=Wlan::open()?;
        Ok(wlan.interfaces()?.into_iter().map(|i|{
            let (profiles,profile_error)=match wlan.profiles(&i.InterfaceGuid){Ok(p)=>(p,None),Err(e)=>(vec![],Some(e))};
            let state=match i.isState {0=>"Not ready",1=>"Connected",2=>"Ad hoc",3=>"Disconnecting",4=>"Disconnected",5=>"Associating",6=>"Discovering",7=>"Authenticating",_=>"Unknown"};
            WifiInterface{id:guid(&i.InterfaceGuid),name:decode(&i.strInterfaceDescription),state:state.into(),profiles,profile_error}
        }).collect())
    }
    struct Handle(HANDLE);
    impl Drop for Handle{fn drop(&mut self){unsafe{CloseHandle(self.0);}}}
    struct RadioFind(HBLUETOOTH_RADIO_FIND);
    impl Drop for RadioFind{fn drop(&mut self){unsafe{BluetoothFindRadioClose(self.0);}}}
    struct DeviceFind(HBLUETOOTH_DEVICE_FIND);
    impl Drop for DeviceFind{fn drop(&mut self){unsafe{BluetoothFindDeviceClose(self.0);}}}
    fn timestamp(t:&windows_sys::Win32::Foundation::SYSTEMTIME)->Option<String>{
        (t.wYear!=0).then(||format!("{:04}-{:02}-{:02}T{:02}:{:02}:{:02}",t.wYear,t.wMonth,t.wDay,t.wHour,t.wMinute,t.wSecond))
    }
    fn radio_info(radio:HANDLE)->Result<BluetoothRadio,String>{
        let mut info=BLUETOOTH_RADIO_INFO{dwSize:std::mem::size_of::<BLUETOOTH_RADIO_INFO>() as u32,..Default::default()};
        status(unsafe{BluetoothGetRadioInfo(radio,&mut info)})?;
        Ok(BluetoothRadio{id:format!("{:012X}",unsafe{info.address.Anonymous.ullLong}&0xFFFFFFFFFFFF),
            name:decode(&info.szName),manufacturer:info.manufacturer,lmp_subversion:info.lmpSubversion,
            discoverable:unsafe{BluetoothIsDiscoverable(radio)}!=0,connectable:unsafe{BluetoothIsConnectable(radio)}!=0})
    }
    pub fn bluetooth_snapshot(scan:bool)->Result<(Vec<BluetoothRadio>,Vec<BluetoothDevice>),String>{
        let params=BLUETOOTH_FIND_RADIO_PARAMS{dwSize:std::mem::size_of::<BLUETOOTH_FIND_RADIO_PARAMS>() as u32};
        let mut radio=null_mut();
        let find=unsafe{BluetoothFindFirstRadio(&params,&mut radio)};
        if find.is_null(){let code=unsafe{GetLastError()};return if code==259||code==1168{Ok((vec![],vec![]))}else{Err(last())}}
        let _find=RadioFind(find);
        let mut result=Vec::new();
        let mut radios=Vec::new();
        for index in 0..32 {
            let _radio=Handle(radio);
            let info_radio=radio_info(radio)?;
            let radio_id=info_radio.id.clone();
            radios.push(info_radio);
            let search=BLUETOOTH_DEVICE_SEARCH_PARAMS{
                dwSize:std::mem::size_of::<BLUETOOTH_DEVICE_SEARCH_PARAMS>() as u32,
                fReturnAuthenticated:1,fReturnRemembered:1,fReturnUnknown:scan as i32,fReturnConnected:1,
                // One bounded inquiry per scan, not per adapter. Other radios
                // still report their cached known devices.
                fIssueInquiry:(scan&&index==0) as i32,cTimeoutMultiplier:if scan&&index==0{4}else{0},hRadio:radio,
            };
            let mut info=BLUETOOTH_DEVICE_INFO{dwSize:std::mem::size_of::<BLUETOOTH_DEVICE_INFO>() as u32,..Default::default()};
            let devices=unsafe{BluetoothFindFirstDevice(&search,&mut info)};
            if !devices.is_null(){
                let _devices=DeviceFind(devices);
                for _ in 0..512 {
                    let id=format!("{:012X}",unsafe{info.Address.Anonymous.ullLong}&0xFFFFFFFFFFFF);
                    let candidate=BluetoothDevice{id,name:decode(&info.szName),connected:info.fConnected!=0,
                        paired:info.fAuthenticated!=0,remembered:info.fRemembered!=0,class_of_device:info.ulClassofDevice,
                        last_seen:timestamp(&info.stLastSeen),last_used:timestamp(&info.stLastUsed),radio_id:radio_id.clone()};
                    if let Some(existing)=result.iter_mut().find(|d:&&mut BluetoothDevice|d.id==candidate.id){
                        if candidate.connected&&!existing.connected{existing.radio_id=candidate.radio_id.clone()}
                        existing.connected|=candidate.connected;existing.paired|=candidate.paired;existing.remembered|=candidate.remembered;
                        if existing.name.is_empty(){existing.name=candidate.name}
                        existing.last_seen=existing.last_seen.clone().max(candidate.last_seen);
                        existing.last_used=existing.last_used.clone().max(candidate.last_used);
                    }else if result.len()<512{result.push(candidate)}
                    if unsafe{BluetoothFindNextDevice(devices,&mut info)}==0{
                        let code=unsafe{GetLastError()};if code!=259&&code!=1168{return Err(last())}break
                    }
                }
            }else{let code=unsafe{GetLastError()};if code!=259&&code!=1168{return Err(last())}}
            if result.len()>=512||index==31{break}
            radio=null_mut();
            if unsafe{BluetoothFindNextRadio(find,&mut radio)}==0{break}
            if radio.is_null(){break}
        }
        Ok((radios,result))
    }
    fn bluetooth()->Result<(bool,Vec<BluetoothDevice>),String>{
        let (radios,devices)=bluetooth_snapshot(false)?;Ok((!radios.is_empty(),devices))
    }
    fn address(id:&str)->Result<BLUETOOTH_ADDRESS,String>{
        if id.len()!=12||!id.bytes().all(|b|b.is_ascii_hexdigit()){return Err("Invalid Bluetooth address".into())}
        let number=u64::from_str_radix(id,16).map_err(|_|"Invalid Bluetooth address")?;
        if number==0{return Err("Invalid zero Bluetooth address".into())}
        Ok(BLUETOOTH_ADDRESS{Anonymous:BLUETOOTH_ADDRESS_0{ullLong:number}})
    }
    pub fn classic_pair(id:&str)->Result<String,String>{
        let address=address(id)?;
        let mut info=BLUETOOTH_DEVICE_INFO{dwSize:std::mem::size_of::<BLUETOOTH_DEVICE_INFO>() as u32,Address:address,..Default::default()};
        // Windows owns the interactive authentication ceremony. Never
        // supply a PIN or auto-accept a pairing request.
        status(unsafe{BluetoothGetDeviceInfo(null_mut(),&mut info)})?;
        if info.fAuthenticated!=0{return Ok("Already paired".into())}
        status(unsafe{BluetoothAuthenticateDeviceEx(null_mut(),null_mut(),&mut info,null(),MITMProtectionNotDefined)})?;
        Ok("Windows completed Bluetooth authentication; refresh to verify pairing".into())
    }
    pub fn inventory()->WirelessInventory {
        let mut out=WirelessInventory::default();
        match wifi(){Ok(rows)=>out.wifi=rows,Err(e)=>out.wifi_error=Some(e)}
        match bluetooth(){Ok((radio,rows))=>{out.bluetooth_radio=radio;out.bluetooth=rows},Err(e)=>out.bluetooth_error=Some(e)}
        out
    }
    pub fn volume(mount:&str)->Result<VolumeIdentity,String>{
        if !valid_mount(mount){return Err("Only local drive-letter roots are supported".into())}
        let root=wide(mount);let mut id=[0u16;128];
        if unsafe{GetVolumeNameForVolumeMountPointW(root.as_ptr(),id.as_mut_ptr(),id.len() as u32)}==0{return Err(last())}
        let mut label=[0u16;256];let mut serial=0;
        if unsafe{GetVolumeInformationW(id.as_ptr(),label.as_mut_ptr(),label.len() as u32,&mut serial,null_mut(),null_mut(),null_mut(),0)}==0{return Err(last())}
        Ok(VolumeIdentity{mount:mount.into(),id:decode(&id),label:decode(&label),serial})
    }
    fn open(target:&str)->Result<String,String>{
        let verb=wide("open");let target=wide(target);
        let ret=unsafe{ShellExecuteW(null_mut(),verb.as_ptr(),target.as_ptr(),null(),null(),SW_SHOWNORMAL)} as isize;
        if ret<=32{Err(format!("Windows shell refused the operation ({ret})"))}else{Ok("Opened in Windows".into())}
    }
    pub fn execute(action:DeviceAction)->Result<String,String>{
        match action {
            DeviceAction::OpenSettings{page}=>open(page.uri()),
            DeviceAction::OpenVolume{mount}=>{volume(&mount)?;open(&mount)},
            DeviceAction::RenameVolume{mount,id,serial,expected_label,label}=>{
                if !valid_label(&label){return Err("Invalid volume label (maximum 32 UTF-16 units; no control or reserved characters)".into())}
                let current=volume(&mount)?;
                if current.id!=id||current.serial!=serial||current.label!=expected_label{return Err("Volume identity or label changed; refresh before retrying".into())}
                let root=wide(&current.id);let label=wide(&label);
                if unsafe{SetVolumeLabelW(root.as_ptr(),label.as_ptr())}==0{return Err(last())}
                Ok("Volume label updated".into())
            }
            DeviceAction::WifiConnect{interface_id,profile}=>{
                let wlan=Wlan::open()?;let target=wlan.target(&interface_id)?;
                if profile.is_empty()||profile.contains('\0')||!wlan.profiles(&target.InterfaceGuid)?.contains(&profile){return Err("Saved profile no longer present".into())}
                let profile=wide(&profile);
                let params=WLAN_CONNECTION_PARAMETERS{wlanConnectionMode:wlan_connection_mode_profile,strProfile:profile.as_ptr(),pDot11Ssid:null_mut(),pDesiredBssidList:null_mut(),dot11BssType:dot11_BSS_type_any,dwFlags:0};
                status(unsafe{WlanConnect(wlan.0,&target.InterfaceGuid,&params,null())})?;
                Ok("Connection requested; refresh to observe the actual state".into())
            }
            DeviceAction::WifiDisconnect{interface_id}=>{
                let wlan=Wlan::open()?;let target=wlan.target(&interface_id)?;
                status(unsafe{WlanDisconnect(wlan.0,&target.InterfaceGuid,null())})?;
                Ok("Disconnection requested; refresh to observe the actual state".into())
            }
            DeviceAction::BluetoothForget{id}=>{
                let (_,devices)=bluetooth()?;
                if !devices.iter().any(|device|device.id==id&&(device.paired||device.remembered)){return Err("Known Bluetooth device no longer present".into())}
                let address=address(&id)?;
                status(unsafe{BluetoothRemoveDevice(&address)})?;
                Ok("Bluetooth pairing removed".into())
            }
            DeviceAction::FlushDns=>{
                use std::os::windows::process::CommandExt;
                use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;
                let mut path=[0u16;32768];
                let n=unsafe{GetSystemDirectoryW(path.as_mut_ptr(),path.len() as u32)} as usize;
                if n==0||n>=path.len(){return Err(last())}
                let executable=std::path::PathBuf::from(String::from_utf16_lossy(&path[..n])).join("ipconfig.exe");
                // Fixed Windows utility and argument, no shell or caller-defined command.
                let result=std::process::Command::new(executable).arg("/flushdns")
                    .creation_flags(0x08000000).stdin(std::process::Stdio::null())
                    .stdout(std::process::Stdio::null()).stderr(std::process::Stdio::null())
                    .status().map_err(|e|e.to_string())?;
                if result.success(){Ok("Windows DNS resolver cache flushed".into())}else{Err(format!("ipconfig failed: {result}"))}
            }
        }
    }
}
#[cfg(windows)] pub use native::{inventory,volume,execute};
#[cfg(windows)] pub use native::{bluetooth_snapshot,classic_pair};
#[cfg(not(windows))] pub fn inventory()->WirelessInventory{WirelessInventory{wifi_error:Some("Windows only".into()),bluetooth_error:Some("Windows only".into()),..Default::default()}}
#[cfg(not(windows))] pub fn volume(_: &str)->Result<VolumeIdentity,String>{Err("Windows only".into())}
#[cfg(not(windows))] pub fn execute(_:DeviceAction)->Result<String,String>{Err("Windows only".into())}

#[cfg(test)]
mod tests {
    use super::*;
    #[test] fn bounds_and_target_validation(){
        assert!(valid_mount("C:\\"));assert!(!valid_mount("\\\\server\\share"));assert!(!valid_mount("C:\\temp"));assert!(!valid_mount("https://example.com"));
        assert!(valid_label("Data"));assert!(!valid_label("bad/label"));assert!(!valid_label(&"x".repeat(33)));
    }
    #[test] fn action_schema_is_closed(){
        assert!(serde_json::from_str::<DeviceAction>(r#"{"kind":"openSettings","page":"graphics"}"#).is_ok());
        assert!(serde_json::from_str::<DeviceAction>(r#"{"kind":"openSettings","page":"powershell"}"#).is_err());
        assert!(serde_json::from_str::<DeviceAction>(r#"{"kind":"openVolume","mount":"C:\\","command":"bad"}"#).is_err());
    }
}
