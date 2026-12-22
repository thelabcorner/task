//! Read-only physical drive identity and letter-to-disk relationships.
//! Runs at a slow cadence on the independent PhysicalDisk worker; never
//! performs a storage IOCTL on the hot process sampler or WebView thread.
//! IOCTL_VOLUME_GET_VOLUME_DISK_EXTENTS is the source of truth, not suffix
//! parsing or the assumption that one volume equals one physical drive.
use serde::Serialize;
use std::collections::{BTreeMap, BTreeSet};

#[derive(Debug, Default, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DiskIdentity {
    pub model: Option<String>,
    pub bus_type: Option<String>,
    pub media_type: Option<String>,
    pub capacity_bytes: Option<u64>,
    pub volume_letters: Vec<String>,
    /// "windows-ioctl", "pdh-instance", or "unavailable".
    pub volume_mapping_source: &'static str,
}
pub type DiskIdentities = BTreeMap<u32, DiskIdentity>;

pub fn pdh_letters(instance: &str) -> Vec<String> {
    let mut parts = instance.split_whitespace();
    if parts.next().and_then(|s| s.parse::<u32>().ok()).is_none() {
        return Vec::new();
    }
    let mut letters = BTreeSet::new();
    for token in parts.take(32) {
        let t = token.trim_matches(|c: char| c == '(' || c == ')' || c == ',' || c == ';');
        let bytes = t.as_bytes();
        if bytes.len() == 2 && bytes[0].is_ascii_alphabetic() && bytes[1] == b':' {
            letters.insert(format!("{}:", (bytes[0] as char).to_ascii_uppercase()));
        }
    }
    letters.into_iter().collect()
}
pub fn identity_for(index: u32, instance: &str, known: &DiskIdentities) -> DiskIdentity {
    let mut entry = known.get(&index).cloned().unwrap_or_default();
    if entry.volume_mapping_source != "windows-ioctl" {
        let fallback = pdh_letters(instance);
        if !fallback.is_empty() {
            entry.volume_letters = fallback;
            entry.volume_mapping_source = "pdh-instance";
        }
    }
    entry
}

#[cfg(windows)]
mod native {
    use super::{DiskIdentities, DiskIdentity};
    use std::collections::{BTreeMap, BTreeSet};
    use std::ffi::c_void;
    use std::ptr;
    type Handle = *mut c_void;
    const INVALID_HANDLE_VALUE: Handle = -1_isize as Handle;
    const SHARE_READ: u32 = 1;
    const SHARE_WRITE: u32 = 2;
    const SHARE_DELETE: u32 = 4;
    const OPEN_EXISTING: u32 = 3;
    const VOLUME_EXTENTS: u32 = 0x00560000;
    const STORAGE_PROPERTY: u32 = 0x002d1400;
    const DISK_LENGTH: u32 = 0x0007405c;
    const MAX_DISKS: u32 = 4096;
    const MAX_EXTENTS: usize = 64;
    #[link(name = "kernel32")]
    unsafe extern "system" {
        fn CreateFileW(
            path: *const u16,
            access: u32,
            share: u32,
            security: *const c_void,
            creation: u32,
            flags: u32,
            template: Handle,
        ) -> Handle;
        fn DeviceIoControl(
            handle: Handle,
            control: u32,
            input: *const c_void,
            input_size: u32,
            output: *mut c_void,
            output_size: u32,
            returned: *mut u32,
            overlapped: *mut c_void,
        ) -> i32;
        fn CloseHandle(handle: Handle) -> i32;
        fn GetLogicalDrives() -> u32;
        fn GetDriveTypeW(path: *const u16) -> u32;
    }
    struct ReadHandle(Handle);
    impl ReadHandle {
        fn open(path: &str) -> Option<Self> {
            let wide = path.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
            // Zero desired access is enough for these read-only metadata
            // queries, and avoids unnecessarily requiring administrator access.
            let handle = unsafe {
                CreateFileW(
                    wide.as_ptr(),
                    0,
                    SHARE_READ | SHARE_WRITE | SHARE_DELETE,
                    ptr::null(),
                    OPEN_EXISTING,
                    0,
                    ptr::null_mut(),
                )
            };
            (handle != INVALID_HANDLE_VALUE && !handle.is_null()).then_some(Self(handle))
        }
        fn query(&self, code: u32, input: &[u8], output: &mut [u64]) -> Option<usize> {
            let output_size = u32::try_from(output.len().checked_mul(8)?).ok()?;
            let mut returned = 0u32;
            let success = unsafe {
                DeviceIoControl(
                    self.0,
                    code,
                    if input.is_empty() {
                        ptr::null()
                    } else {
                        input.as_ptr().cast()
                    },
                    input.len().try_into().ok()?,
                    output.as_mut_ptr().cast(),
                    output_size,
                    &mut returned,
                    ptr::null_mut(),
                )
            };
            (success != 0 && (returned as usize) <= output_size as usize)
                .then_some(returned as usize)
        }
    }
    impl Drop for ReadHandle {
        fn drop(&mut self) {
            unsafe {
                CloseHandle(self.0);
            }
        }
    }
    fn u32_at(buffer: &[u8], offset: usize) -> Option<u32> {
        Some(u32::from_ne_bytes(
            buffer.get(offset..offset + 4)?.try_into().ok()?,
        ))
    }
    fn device_string(buffer: &[u8], offset: u32) -> Option<String> {
        let index = usize::try_from(offset).ok()?;
        if index < 36 || index >= buffer.len() {
            return None;
        }
        let rest = &buffer[index..];
        let end = rest.iter().position(|value| *value == 0)?;
        let value = String::from_utf8_lossy(&rest[..end.min(192)]);
        let value = value
            .chars()
            .filter(|c| !c.is_control())
            .collect::<String>();
        let value = value.trim();
        (!value.is_empty()).then(|| value.to_owned())
    }
    fn bus_label(value: u32) -> Option<&'static str> {
        Some(match value {
            1 => "SCSI",
            2 => "ATAPI",
            3 => "ATA",
            4 => "IEEE 1394",
            6 => "Fibre Channel",
            7 => "USB",
            8 => "RAID",
            9 => "iSCSI",
            10 => "SAS",
            11 => "SATA",
            12 => "SD",
            13 => "MMC",
            14 => "Virtual",
            15 => "File-backed virtual",
            16 => "Storage Spaces",
            17 => "NVMe",
            18 => "SCM",
            19 => "UFS",
            _ => return None,
        })
    }
    fn disk_details(index: u32) -> DiskIdentity {
        let mut identity = DiskIdentity::default();
        let Some(handle) = ReadHandle::open(&format!(r"\\.\PhysicalDrive{index}")) else {
            return identity;
        };
        let mut descriptor = vec![0_u64; 512]; // 4 KiB aligned, bounded.
        let query = 0_u64.to_ne_bytes(); // StorageDeviceProperty + PropertyStandardQuery
        if let Some(size) = handle.query(STORAGE_PROPERTY, &query, &mut descriptor) {
            let bytes =
                unsafe { std::slice::from_raw_parts(descriptor.as_ptr().cast::<u8>(), size) };
            if size >= 36 {
                let vendor = u32_at(bytes, 12).and_then(|i| device_string(bytes, i));
                let product = u32_at(bytes, 16).and_then(|i| device_string(bytes, i));
                identity.model = match (vendor, product) {
                    (Some(a), Some(b)) if b.starts_with(&a) => Some(b),
                    (Some(a), Some(b)) => Some(format!("{a} {b}")),
                    (Some(a), None) | (None, Some(a)) => Some(a),
                    _ => None,
                };
                identity.bus_type = u32_at(bytes, 28).and_then(bus_label).map(str::to_owned);
            }
        }
        let mut length = [0_u64; 1];
        if handle.query(DISK_LENGTH, &[], &mut length).is_some() {
            let bytes = length[0];
            if bytes > 0 && bytes < (1_u64 << 62) {
                identity.capacity_bytes = Some(bytes);
            }
        }
        // StorageDeviceSeekPenaltyProperty=7, StandardQuery=0.
        // No heuristic "all USB drives are HDD"; unknown remains unknown.
        let penalty = 7_u64.to_ne_bytes();
        let mut output = [0_u64; 4];
        if let Some(n) = handle.query(STORAGE_PROPERTY, &penalty, &mut output)
            && n >= 9
        {
            let flag = output[1].to_ne_bytes()[0];
            identity.media_type = match flag {
                0 => Some("SSD".into()),
                1 => Some("HDD".into()),
                _ => None,
            };
        }
        identity
    }
    fn volume_disks(letter: char) -> Option<Vec<u32>> {
        let handle = ReadHandle::open(&format!(r"\\.\{letter}:"))?;
        let mut buffer = vec![0_u64; 1 + 3 * MAX_EXTENTS];
        let size = handle.query(VOLUME_EXTENTS, &[], &mut buffer)?;
        // VOLUME_DISK_EXTENTS: u32 NumberOfDiskExtents at +0, first
        // DISK_EXTENT at +8, 24 bytes/extent on Windows x64.
        let bytes = unsafe { std::slice::from_raw_parts(buffer.as_ptr().cast::<u8>(), size) };
        let count = u32_at(bytes, 0)? as usize;
        if count == 0 || count > MAX_EXTENTS || size < 8 + count * 24 {
            return None;
        }
        let mut disks = BTreeSet::new();
        for i in 0..count {
            let disk = u32_at(bytes, 8 + i * 24)?;
            if disk >= MAX_DISKS {
                return None;
            }
            disks.insert(disk);
        }
        Some(disks.into_iter().collect())
    }
    fn enrich_with_windows_inventory(results: &mut DiskIdentities) {
        // Win32_DiskDrive is used ONLY as a slow-path inventory fallback for
        // model and capacity. The physical index is joined exactly; WMI
        // associations are never used to guess which volume owns disk I/O.
        #[derive(serde::Deserialize)]
        struct DiskRecord {
            #[serde(rename = "Index")]
            index: u32,
            #[serde(rename = "Model")]
            model: Option<String>,
            #[serde(rename = "Size")]
            size: Option<u64>,
            #[serde(rename = "PNPDeviceID")]
            pnp_device_id: Option<String>,
        }
        let connection = match wmi::WMIConnection::new() {
            Ok(connection) => connection,
            Err(_error) => {
                #[cfg(test)]
                eprintln!("Win32_DiskDrive connection unavailable: {_error}");
                return;
            }
        };
        let disks: Vec<DiskRecord> = match connection
            .raw_query("SELECT Index, Model, Size, PNPDeviceID FROM Win32_DiskDrive")
        {
            Ok(disks) => disks,
            Err(_error) => {
                #[cfg(test)]
                eprintln!("Win32_DiskDrive query unavailable: {_error}");
                return;
            }
        };
        for disk in disks.into_iter().take(64) {
            let Some(target) = results.get_mut(&disk.index) else {
                continue;
            };
            if target.bus_type.is_none()
                && let Some(id) = disk.pnp_device_id.as_deref()
            {
                let upper = id.to_ascii_uppercase();
                // Only explicit, provider-supplied transport identities.
                target.bus_type = if upper.contains("NVME") {
                    Some("NVMe".into())
                } else if upper.starts_with("USBSTOR\\") || upper.starts_with("USB\\") {
                    Some("USB".into())
                } else if upper.contains("SATA") {
                    Some("SATA".into())
                } else {
                    None
                };
            }
            if target.model.is_none() {
                target.model = disk.model.and_then(|name| {
                    let name = name.trim();
                    (!name.is_empty() && name.len() <= 192).then(|| name.to_owned())
                });
            }
            if target.capacity_bytes.is_none() {
                target.capacity_bytes = disk
                    .size
                    .filter(|bytes| *bytes > 0 && *bytes < (1_u64 << 62));
            }
            if target.media_type.is_none()
                && target
                    .model
                    .as_deref()
                    .is_some_and(|value| value.to_ascii_uppercase().contains("SSD"))
            {
                target.media_type = Some("SSD".into());
            }
        }
        // Microsoft storage provider exposes genuine media and bus types.
        // Different providers use different DeviceIds: join by unique model
        // AND size, never assume its DeviceId equals a PhysicalDrive number.
        #[derive(serde::Deserialize)]
        struct StorageDisk {
            #[serde(rename = "FriendlyName")]
            friendly_name: Option<String>,
            #[serde(rename = "Model")]
            model: Option<String>,
            #[serde(rename = "Size")]
            size: Option<u64>,
            #[serde(rename = "MediaType")]
            media_type: Option<u16>,
            #[serde(rename = "BusType")]
            bus_type: Option<u16>,
        }
        let Ok(storage) =
            wmi::WMIConnection::with_namespace_path(r"ROOT\Microsoft\Windows\Storage")
        else {
            return;
        };
        let Ok(entries): Result<Vec<StorageDisk>, _> = storage.raw_query(
            "SELECT FriendlyName, Model, Size, MediaType, BusType FROM MSFT_PhysicalDisk",
        ) else {
            return;
        };
        let records = entries.into_iter().take(64).collect::<Vec<_>>();
        let normalized = |value: &str| {
            value
                .chars()
                .filter(|ch| ch.is_ascii_alphanumeric())
                .flat_map(char::to_uppercase)
                .collect::<String>()
        };
        for target in results.values_mut() {
            let Some(model) = target.model.as_deref() else {
                continue;
            };
            let Some(size) = target.capacity_bytes else {
                continue;
            };
            let key = normalized(model);
            if key.len() < 6 {
                continue;
            }
            let matches = records
                .iter()
                .filter(|item| {
                    let Some(their_size) = item.size else {
                        return false;
                    };
                    if their_size.abs_diff(size) > size / 100 {
                        return false;
                    }
                    [item.friendly_name.as_deref(), item.model.as_deref()]
                        .iter()
                        .flatten()
                        .any(|name| {
                            let name = normalized(name);
                            name.len() >= 6
                                && (key == name || key.contains(&name) || name.contains(&key))
                        })
                })
                .collect::<Vec<_>>();
            if matches.len() != 1 {
                continue;
            }
            let found = matches[0];
            if let Some(media) = found.media_type {
                let label = match media {
                    3 => Some("HDD"),
                    4 => Some("SSD"),
                    5 => Some("SCM"),
                    _ => None,
                };
                if let Some(label) = label {
                    target.media_type = Some(label.into());
                }
            }
            if let Some(bus) = found.bus_type.and_then(|value| bus_label(value.into())) {
                target.bus_type = Some(bus.into());
            }
        }
    }
    pub fn enumerate(indices: &[u32]) -> DiskIdentities {
        // Query ONLY physical disk instances actually supplied by PDH.
        let mut results = BTreeMap::new();
        for index in indices.iter().copied().filter(|i| *i < MAX_DISKS).take(64) {
            results.entry(index).or_insert_with(|| disk_details(index));
        }
        let mask = unsafe { GetLogicalDrives() };
        for i in 0..26 {
            if mask & (1 << i) == 0 {
                continue;
            }
            let letter = (b'A' + i as u8) as char;
            let path = format!("{letter}:\\");
            let wide = path.encode_utf16().chain(Some(0)).collect::<Vec<_>>();
            let drive_type = unsafe { GetDriveTypeW(wide.as_ptr()) };
            if drive_type != 2 && drive_type != 3 {
                continue;
            } // removable or fixed
            let Some(disks) = volume_disks(letter) else {
                continue;
            };
            for disk in disks {
                if let Some(entry) = results.get_mut(&disk) {
                    entry.volume_letters.push(format!("{letter}:"));
                    entry.volume_mapping_source = "windows-ioctl";
                }
            }
        }
        for entry in results.values_mut() {
            entry.volume_letters.sort();
            entry.volume_letters.dedup();
        }
        if results
            .values()
            .any(|item| item.model.is_none() || item.capacity_bytes.is_none())
        {
            enrich_with_windows_inventory(&mut results);
        }
        results
    }
}
#[cfg(windows)]
pub use native::enumerate;
#[cfg(not(windows))]
pub fn enumerate(_indices: &[u32]) -> DiskIdentities {
    DiskIdentities::new()
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn pdh_drive_letters_are_validated_and_deduplicated() {
        assert_eq!(pdh_letters("0 C: D: C:"), vec!["C:", "D:"]);
        assert_eq!(pdh_letters("1 (e:) w: garbage"), vec!["E:", "W:"]);
        assert!(pdh_letters("_Total").is_empty());
        assert!(pdh_letters("Disk0 C:").is_empty());
        assert!(pdh_letters("2 C:\\").is_empty());
    }
    #[test]
    fn ioctls_override_incomplete_pdh_suffix() {
        let mut metadata = DiskIdentities::new();
        metadata.insert(
            1,
            DiskIdentity {
                model: Some("Example NVMe".into()),
                bus_type: Some("NVMe".into()),
                media_type: Some("SSD".into()),
                capacity_bytes: Some(1_000_000_000),
                volume_letters: vec!["C:".into(), "F:".into()],
                volume_mapping_source: "windows-ioctl",
            },
        );
        let id = identity_for(1, "1 C:", &metadata);
        assert_eq!(id.volume_letters, vec!["C:", "F:"]);
        assert_eq!(id.model.as_deref(), Some("Example NVMe"));
        assert_eq!(
            identity_for(2, "2 W:", &metadata).volume_letters,
            vec!["W:"]
        );
    }
    #[cfg(windows)]
    #[test]
    fn windows_read_only_live_disk_identity_probe() {
        let mapped = enumerate(&[0, 1, 2, 3, 4, 5]);
        eprintln!(
            "Windows storage identity (read-only): {}",
            serde_json::to_string(&mapped).expect("serialize metadata")
        );
        assert!(mapped.values().all(|disk| disk.volume_letters.len() <= 26));
        assert!(mapped.values().all(|disk| {
            disk.volume_letters
                .iter()
                .all(|letter| letter.len() == 2 && letter.ends_with(':'))
        }));
    }
}
