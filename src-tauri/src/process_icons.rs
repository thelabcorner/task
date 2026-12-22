//! Bounded on-demand Windows Shell executable icons; no sampler work.
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs,
    io::Read,
    path::{Path, PathBuf},
    sync::{Arc, Mutex, OnceLock},
    time::{SystemTime, UNIX_EPOCH},
};
use tauri::async_runtime::spawn_blocking;

const MAX_BATCH: usize = 48;
const MAX_CACHE: usize = 512;
// Count-bounded caches can still retain tens of MiB of oversized data URLs.
// Cap estimated resident native memory independently of the disk cache.
const MAX_CACHE_BYTES: usize = 2 * 1024 * 1024;
const MAX_DISK_BYTES: u64 = 32 * 1024 * 1024;
const MAX_DISK_FILES: usize = 3072;
const MAX_ICON_FILE_BYTES: u64 = 64 * 1024;
const PX: i32 = 32;

#[derive(Clone, Copy, Debug, Deserialize, Eq, PartialEq, Serialize)]
struct FileStamp {
    length: u64,
    modified_ns: u128,
}

fn file_stamp(path: &str) -> Option<FileStamp> {
    let info = fs::metadata(path).ok()?;
    if !info.is_file() {
        return None;
    }
    Some(FileStamp {
        length: info.len(),
        modified_ns: info
            .modified()
            .ok()?
            .duration_since(UNIX_EPOCH)
            .ok()?
            .as_nanos(),
    })
}

#[derive(Deserialize, Serialize)]
struct CachedIconFile {
    version: u8,
    stamp: FileStamp,
    data_url: String,
}

/// Cache filenames are SHA-256(path), so arbitrary executable names cannot
/// escape this directory. Files are disposable; corruption is just a miss.
struct DiskIconCache {
    root: Option<PathBuf>,
    writes: u32,
    directory_ready: bool,
}

impl DiskIconCache {
    fn new(root: Option<PathBuf>) -> Self {
        Self {
            root,
            writes: 0,
            directory_ready: false,
        }
    }
    fn path(&self, key: &str) -> Option<PathBuf> {
        let digest = Sha256::digest(key.as_bytes());
        Some(self.root.as_ref()?.join(format!("{digest:x}.json")))
    }
    fn read(&self, key: &str, stamp: Option<FileStamp>) -> Option<String> {
        let path = self.path(key)?;
        // Bounded read avoids a separate metadata call and cannot allocate
        // arbitrarily if an icon file was corrupted or replaced.
        let mut bytes = Vec::with_capacity(4096);
        fs::File::open(&path)
            .ok()?
            .take(MAX_ICON_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .ok()?;
        if bytes.len() as u64 > MAX_ICON_FILE_BYTES {
            return None;
        }
        let entry: CachedIconFile = serde_json::from_slice(&bytes).ok()?;
        if entry.version != 1
            || stamp.is_some_and(|current| current != entry.stamp)
            || !entry.data_url.starts_with("data:image/png;base64,")
            || entry.data_url.len() > MAX_ICON_FILE_BYTES as usize
        {
            return None;
        }
        Some(entry.data_url)
    }
    fn write(&mut self, key: &str, stamp: Option<FileStamp>, value: &str) {
        let (Some(path), Some(stamp)) = (self.path(key), stamp) else {
            return;
        };
        if value.len() > MAX_ICON_FILE_BYTES as usize {
            return;
        }
        let directory = path.parent().unwrap_or(Path::new(""));
        if !self.directory_ready {
            if fs::create_dir_all(directory).is_err() {
                return;
            }
            self.directory_ready = true;
        }
        let entry = CachedIconFile {
            version: 1,
            stamp,
            data_url: value.to_owned(),
        };
        let Ok(bytes) = serde_json::to_vec(&entry) else {
            return;
        };
        if bytes.len() as u64 > MAX_ICON_FILE_BYTES {
            return;
        }
        let temporary = path.with_extension("tmp");
        if fs::write(&temporary, &bytes).is_err() {
            // A user may clear the disposable icon directory while Task runs.
            if fs::create_dir_all(directory).is_err() || fs::write(&temporary, &bytes).is_err() {
                self.directory_ready = false;
                return;
            }
        }
        if fs::rename(&temporary, &path).is_err() {
            // Windows cannot rename over existing targets.
            let _ = fs::remove_file(&path);
            if fs::rename(&temporary, &path).is_err() {
                let _ = fs::remove_file(&temporary);
                return;
            }
        }
        self.writes = self.writes.wrapping_add(1);
        if self.writes == 1 || self.writes.is_multiple_of(32) {
            self.prune();
        }
    }
    fn prune(&self) {
        let Some(root) = &self.root else {
            return;
        };
        let Ok(dir) = fs::read_dir(root) else {
            return;
        };
        let mut total = 0u64;
        let mut files = Vec::new();
        for item in dir.flatten() {
            let path = item.path();
            if path.extension().is_none_or(|ext| ext != "json") {
                continue;
            }
            let Ok(meta) = item.metadata() else {
                continue;
            };
            if !meta.is_file() {
                continue;
            }
            total = total.saturating_add(meta.len());
            files.push((
                meta.modified().unwrap_or(SystemTime::UNIX_EPOCH),
                path,
                meta.len(),
            ));
        }
        if total <= MAX_DISK_BYTES && files.len() <= MAX_DISK_FILES {
            return;
        }
        files.sort_unstable_by_key(|entry| entry.0);
        let mut count = files.len();
        for (_, path, bytes) in files {
            if total <= MAX_DISK_BYTES && count <= MAX_DISK_FILES {
                break;
            }
            if fs::remove_file(path).is_ok() {
                count -= 1;
                total = total.saturating_sub(bytes);
            }
        }
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct IconResult {
    pub path: String,
    // Serde's "rc" feature serializes the shared string directly. Cache hits
    // only increment an Arc refcount instead of allocating/copying base64.
    pub data_url: Option<Arc<str>>,
}

type IconEntry = (Option<Arc<str>>, u64, Option<FileStamp>);

#[derive(Default)]
struct IconCache {
    entries: HashMap<String, IconEntry>,
    tick: u64,
    bytes: usize,
}
impl IconCache {
    fn entry_bytes(key: &str, image: Option<&Arc<str>>) -> usize {
        // Approximate payload + hash bucket, String, Arc and entry bookkeeping.
        key.len() + image.map_or(0, |value| value.len()) + 96
    }
    fn get(&mut self, key: &str, stamp: Option<FileStamp>) -> Option<Option<Arc<str>>> {
        if let Some((image, age, cached_stamp)) = self.entries.get_mut(key) {
            if stamp.is_some() && *cached_stamp != stamp {
                if let Some((old, _, _)) = self.entries.remove(key) {
                    self.bytes = self
                        .bytes
                        .saturating_sub(Self::entry_bytes(key, old.as_ref()));
                }
                return None;
            }
            self.tick = self.tick.wrapping_add(1);
            *age = self.tick;
            return Some(image.clone());
        }
        None
    }
    fn set(&mut self, key: String, value: Option<Arc<str>>, stamp: Option<FileStamp>) {
        self.tick = self.tick.wrapping_add(1);
        if let Some((previous, _, _)) = self.entries.remove(&key) {
            self.bytes = self
                .bytes
                .saturating_sub(Self::entry_bytes(&key, previous.as_ref()));
        }
        self.bytes += Self::entry_bytes(&key, value.as_ref());
        self.entries.insert(key, (value, self.tick, stamp));
        while self.entries.len() > MAX_CACHE || self.bytes > MAX_CACHE_BYTES {
            let Some(oldest) = self
                .entries
                .iter()
                .min_by_key(|(_, (_, age, _))| *age)
                .map(|(key, _)| key.clone())
            else {
                break;
            };
            if let Some((image, _, _)) = self.entries.remove(&oldest) {
                self.bytes = self
                    .bytes
                    .saturating_sub(Self::entry_bytes(&oldest, image.as_ref()));
            }
        }
    }
}
static CACHE: OnceLock<Mutex<IconCache>> = OnceLock::new();
static DISK: OnceLock<Mutex<DiskIconCache>> = OnceLock::new();
static PERMIT: tokio::sync::Semaphore = tokio::sync::Semaphore::const_new(1);

fn valid_path(value: &str) -> Option<String> {
    if value.len() < 7
        || value.len() > 2048
        || value.chars().any(char::is_control)
        || value.contains(['"', '<', '>', '|', '?', '*'])
    {
        return None;
    }
    let value = value.replace('/', "\\");
    let b = value.as_bytes();
    if !b[0].is_ascii_alphabetic()
        || b[1] != b':'
        || b[2] != b'\\'
        || value[3..].contains(':')
        || !value.to_ascii_lowercase().ends_with(".exe")
    {
        return None;
    }
    Some(value.to_lowercase())
}

/// IPC never serializes icons for the entire process table. The UI sends
/// bounded viewport batches, and an async permit is acquired before blocking.
pub async fn get_process_icons(
    paths: Vec<String>,
    cache_dir: Option<PathBuf>,
) -> Result<Vec<IconResult>, String> {
    if paths.len() > MAX_BATCH {
        return Err(format!("Icon request exceeds {MAX_BATCH} executable paths"));
    }
    let permit = PERMIT
        .acquire()
        .await
        .map_err(|_| "Icon extractor unavailable".to_string())?;
    let images = spawn_blocking(move || {
        let cache = CACHE.get_or_init(|| Mutex::new(IconCache::default()));
        let disk = DISK.get_or_init(|| Mutex::new(DiskIconCache::new(cache_dir)));
        paths
            .into_iter()
            .map(|path| {
                let data_url = valid_path(&path).and_then(|key| {
                    let stamp = file_stamp(&key);
                    if let Some(hit) = cache
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .get(&key, stamp)
                    {
                        return hit;
                    }
                    if let Some(hit) = disk
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .read(&key, stamp)
                    {
                        let hit: Arc<str> = hit.into();
                        cache.lock().unwrap_or_else(|e| e.into_inner()).set(
                            key,
                            Some(Arc::clone(&hit)),
                            stamp,
                        );
                        return Some(hit);
                    }
                    let result = shell_icon(&key).map(Arc::<str>::from);
                    if let Some(ref value) = result {
                        disk.lock()
                            .unwrap_or_else(|e| e.into_inner())
                            .write(&key, stamp, value);
                    }
                    cache
                        .lock()
                        .unwrap_or_else(|e| e.into_inner())
                        .set(key, result.clone(), stamp);
                    result
                });
                IconResult { path, data_url }
            })
            .collect::<Vec<_>>()
    })
    .await
    .map_err(|error| format!("Icon worker failed: {error}"))?;
    drop(permit);
    Ok(images)
}

#[cfg(windows)]
fn shell_icon(path: &str) -> Option<String> {
    use windows_sys::Win32::Storage::FileSystem::GetDriveTypeW;
    use windows_sys::Win32::UI::Shell::{SHFILEINFOW, SHGFI_ICON, SHGetFileInfoW};

    // Refuse UNC/device paths (validated earlier) and mapped network drives.
    let drive = format!("{}:\\", &path[..1]);
    let drive_w: Vec<u16> = drive.encode_utf16().chain(Some(0)).collect();
    // Win32 GetDriveTypeW: DRIVE_FIXED = 3.
    if unsafe { GetDriveTypeW(drive_w.as_ptr()) } != 3 {
        return None;
    }
    if !std::path::Path::new(path).is_file() {
        return None;
    }

    let wide: Vec<u16> = path.encode_utf16().chain(Some(0)).collect();
    let mut info: SHFILEINFOW = unsafe { std::mem::zeroed() };
    let found = unsafe {
        SHGetFileInfoW(
            wide.as_ptr(),
            0,
            &mut info,
            std::mem::size_of::<SHFILEINFOW>() as u32,
            SHGFI_ICON,
        )
    };
    if found == 0 || info.hIcon.is_null() {
        return None;
    }
    owned_icon_data_url(info.hIcon)
}

/// Rasterize an owned Win32 HICON into a transparent 32px PNG.
/// Always consumes the handle, including all error paths.
#[cfg(windows)]
pub(crate) fn owned_icon_data_url(icon: windows_sys::Win32::UI::WindowsAndMessaging::HICON) -> Option<String> {
    use base64::Engine;
    use std::{ffi::c_void, ptr};
    use windows_sys::Win32::Graphics::Gdi::*;
    use windows_sys::Win32::UI::WindowsAndMessaging::{DI_NORMAL, DestroyIcon, DrawIconEx};
    if icon.is_null() { return None; }
    let screen = unsafe { GetDC(ptr::null_mut()) };
    if screen.is_null() {
        unsafe {
            DestroyIcon(icon);
        }
        return None;
    }
    let mem = unsafe { CreateCompatibleDC(screen) };
    if mem.is_null() {
        unsafe {
            ReleaseDC(ptr::null_mut(), screen);
            DestroyIcon(icon);
        }
        return None;
    }
    let mut bmi: BITMAPINFO = unsafe { std::mem::zeroed() };
    bmi.bmiHeader.biSize = std::mem::size_of::<BITMAPINFOHEADER>() as u32;
    bmi.bmiHeader.biWidth = PX;
    bmi.bmiHeader.biHeight = -PX;
    bmi.bmiHeader.biPlanes = 1;
    bmi.bmiHeader.biBitCount = 32;
    bmi.bmiHeader.biCompression = BI_RGB;
    let mut pixels: *mut c_void = ptr::null_mut();
    let bitmap =
        unsafe { CreateDIBSection(mem, &bmi, DIB_RGB_COLORS, &mut pixels, ptr::null_mut(), 0) };
    if bitmap.is_null() || pixels.is_null() {
        unsafe {
            if !bitmap.is_null() {
                DeleteObject(bitmap);
            }
            DeleteDC(mem);
            ReleaseDC(ptr::null_mut(), screen);
            DestroyIcon(icon);
        }
        return None;
    }
    let old = unsafe { SelectObject(mem, bitmap) };
    let count = (PX * PX * 4) as usize;
    let mut rgba = Vec::new();
    let drawn = unsafe {
        ptr::write_bytes(pixels, 0, count);
        if DrawIconEx(mem, 0, 0, icon, PX, PX, 0, ptr::null_mut(), DI_NORMAL) != 0 {
            rgba.extend_from_slice(std::slice::from_raw_parts(pixels.cast::<u8>(), count));
            true
        } else {
            false
        }
    };
    if drawn {
        if rgba.as_chunks::<4>().0.iter().all(|p| p[3] == 0) {
            // Restore transparency of old AND-mask icons with a second pass
            // over white. Difference of black/white outputs yields alpha.
            unsafe {
                ptr::write_bytes(pixels, 255, count);
                if DrawIconEx(mem, 0, 0, icon, PX, PX, 0, ptr::null_mut(), DI_NORMAL) != 0 {
                    let white = std::slice::from_raw_parts(pixels.cast::<u8>(), count);
                    for (black, white) in rgba
                        .as_chunks_mut::<4>()
                        .0
                        .iter_mut()
                        .zip(white.as_chunks::<4>().0.iter())
                    {
                        let diff = (0..3)
                            .map(|i| i32::from(white[i]) - i32::from(black[i]))
                            .max()
                            .unwrap_or(255)
                            .clamp(0, 255);
                        let a = 255 - diff;
                        if a > 0 {
                            for channel in black.iter_mut().take(3) {
                                *channel = (u32::from(*channel) * 255 / a as u32).min(255) as u8;
                            }
                        }
                        black[3] = a as u8;
                    }
                }
            }
        } else {
            for p in rgba.as_chunks_mut::<4>().0.iter_mut() {
                let a = u32::from(p[3]);
                if a != 0 {
                    for channel in p.iter_mut().take(3) {
                        if u32::from(*channel) <= a {
                            *channel = (u32::from(*channel) * 255 / a).min(255) as u8;
                        }
                    }
                }
            }
        }
        for p in rgba.as_chunks_mut::<4>().0.iter_mut() {
            p.swap(0, 2);
        } // BGRA -> RGBA
    }
    unsafe {
        if !old.is_null() {
            SelectObject(mem, old);
        }
        DeleteObject(bitmap);
        DeleteDC(mem);
        ReleaseDC(ptr::null_mut(), screen);
        DestroyIcon(icon);
    }
    if !drawn {
        return None;
    }
    let mut png_bytes = Vec::new();
    {
        let mut encoder = png::Encoder::new(&mut png_bytes, PX as u32, PX as u32);
        encoder.set_color(png::ColorType::Rgba);
        encoder.set_depth(png::BitDepth::Eight);
        encoder.write_header().ok()?.write_image_data(&rgba).ok()?;
    }
    Some(format!(
        "data:image/png;base64,{}",
        base64::engine::general_purpose::STANDARD.encode(png_bytes)
    ))
}

#[cfg(not(windows))]
fn shell_icon(_path: &str) -> Option<String> {
    None
}

#[cfg(test)]
mod tests {
    use super::{DiskIconCache, FileStamp, IconCache, MAX_CACHE_BYTES, valid_path};
    use std::sync::Arc;
    #[test]
    fn path_validation_never_traverses_network_or_device_paths() {
        assert_eq!(
            valid_path("C:\\Windows\\explorer.exe").as_deref(),
            Some("c:\\windows\\explorer.exe")
        );
        assert!(valid_path("\\\\server\\share\\x.exe").is_none());
        assert!(valid_path("..\\x.exe").is_none());
        assert!(valid_path("C:\\x.exe:stream").is_none());
        assert!(valid_path("C:\\image.png").is_none());
        assert!(valid_path("C:\\bad\0.exe").is_none());
    }
    #[test]
    fn missing_icons_are_negative_cached() {
        let mut cache = IconCache::default();
        cache.set("missing".into(), None, None);
        cache.set("present".into(), Some("png".into()), None);
        assert_eq!(cache.get("missing", None), Some(None));
        assert_eq!(cache.get("present", None), Some(Some("png".into())));
    }
    #[test]
    fn disk_cache_reuses_icons_and_invalidates_changed_executables() {
        let unique = format!(
            "task-icon-test-{}-{}",
            std::process::id(),
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap()
                .as_nanos()
        );
        let dir = std::env::temp_dir().join(unique);
        let stamp = FileStamp {
            length: 120,
            modified_ns: 54321,
        };
        let key = "c:\\apps\\example.exe";
        let payload = "data:image/png;base64,AAAA";
        DiskIconCache::new(Some(dir.clone())).write(key, Some(stamp), payload);
        let disk = DiskIconCache::new(Some(dir.clone())); // Simulates restart.
        assert_eq!(disk.read(key, Some(stamp)).as_deref(), Some(payload));
        assert_eq!(disk.read(key, None).as_deref(), Some(payload)); // Exited/deleted app.
        assert_eq!(
            disk.read(
                key,
                Some(FileStamp {
                    length: 121,
                    ..stamp
                })
            ),
            None
        );
        assert_eq!(disk.read("c:\\apps\\other.exe", Some(stamp)), None);
        let _ = std::fs::remove_dir_all(dir);
    }
    #[test]
    fn warm_memory_cache_invalidates_changed_file_stamp() {
        let mut cache = IconCache::default();
        let stamp = FileStamp {
            length: 80,
            modified_ns: 1,
        };
        cache.set("app".into(), Some("first".into()), Some(stamp));
        assert_eq!(cache.get("app", Some(stamp)), Some(Some("first".into())));
        assert_eq!(
            cache.get(
                "app",
                Some(FileStamp {
                    modified_ns: 2,
                    ..stamp
                })
            ),
            None
        );
    }
    #[test]
    fn native_cache_stays_under_its_byte_budget() {
        let mut cache = IconCache::default();
        let payload: Arc<str> = "x".repeat(50_000).into();
        for i in 0..150 {
            cache.set(
                format!("c:\\apps\\{i}.exe"),
                Some(Arc::clone(&payload)),
                None,
            );
        }
        assert!(cache.bytes <= MAX_CACHE_BYTES);
        assert!(cache.entries.len() < 150);
        assert!(cache.get("c:\\apps\\149.exe", None).is_some());
    }
    #[test]
    fn repeated_native_cache_hits_share_the_png_allocation() {
        let mut cache = IconCache::default();
        cache.set(
            "a".into(),
            Some(Arc::<str>::from("data:image/png;base64,AAAA")),
            None,
        );
        let first = cache.get("a", None).unwrap().unwrap();
        let second = cache.get("a", None).unwrap().unwrap();
        assert!(Arc::ptr_eq(&first, &second));
        assert_eq!(cache.entries.len(), 1);
    }
    #[cfg(windows)]
    #[test]
    fn extracts_an_actual_windows_executable_icon() {
        let windir = std::env::var("WINDIR").unwrap_or_else(|_| "C:\\Windows".to_string());
        let explorer = format!("{windir}\\explorer.exe");
        assert!(std::path::Path::new(&explorer).is_file());
        let result = super::shell_icon(&explorer);
        assert!(
            result
                .as_deref()
                .is_some_and(|url| url.starts_with("data:image/png;base64,")),
            "Shell icon extraction did not return a PNG for Explorer: {result:?}"
        );
    }
}
