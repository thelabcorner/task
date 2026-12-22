//! Windows Explorer's pinned buttons use shell links, not necessarily WM_SETICON.
//! Only update existing, user-owned links verified as this exact Task executable.
//! Never modify shared Start-menu links, pin/unpin items, or reset Explorer.
use std::{fs, path::{Path, PathBuf}, os::windows::ffi::{OsStrExt, OsStringExt}};
use sha2::{Digest, Sha256};
use windows::{
    core::{GUID, Interface, PCWSTR},
    Win32::{
        Foundation::PROPERTYKEY,
        System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, CLSCTX_INPROC_SERVER,
            COINIT_APARTMENTTHREADED, IPersistFile, STGM_READ,
            StructuredStorage::{PropVariantClear, PropVariantToString}},
        UI::Shell::{IShellLinkW, ShellLink, SHChangeNotify, SHCNE_UPDATEITEM,
            SHCNF_PATHW, SHCNF_FLUSHNOWAIT, SLGP_RAWPATH, PropertiesSystem::IPropertyStore},
    },
};

const APP_ID: &str = "dev.thelabcorner.task";
const APP_ID_KEY: PROPERTYKEY = PROPERTYKEY {
    fmtid: GUID::from_u128(0x9f4c2855_9f79_4b39_a8d0_e1d42de1d5f3), pid: 5,
};
const MAX_LINKS: usize = 512;
// Do not delete icon files which a copied shortcut may still reference.
// Once this budget is reached, use the stable cache file with targeted notification.
const MAX_VARIANTS: usize = 64;

fn wide(path: &Path) -> Vec<u16> {
    path.as_os_str().encode_wide().chain(Some(0)).collect()
}
fn path_from_wide(buf: &[u16]) -> PathBuf {
    PathBuf::from(std::ffi::OsString::from_wide(&buf[..buf.iter().position(|&c| c == 0).unwrap_or(buf.len())]))
}
fn same_path(a: &Path, b: &Path) -> bool {
    // Never canonicalize arbitrary link targets: they may be offline network
    // shares. Fail closed on aliases and nonidentical paths.
    let a = a.as_os_str().to_string_lossy();
    let b = b.as_os_str().to_string_lossy();
    a.strip_prefix(r"\\?\").unwrap_or(&a)
        .eq_ignore_ascii_case(b.strip_prefix(r"\\?\").unwrap_or(&b))
}
fn managed_icon(path: &Path, dir: &Path) -> bool {
    path.parent().is_some_and(|p| same_path(p, dir)) &&
        path.file_name().and_then(|n| n.to_str()).is_some_and(|n|
            n == "task-theme.ico" || (n.starts_with("task-theme-") && n.ends_with(".ico") &&
            n.len() == 79 && n[11..75].bytes().all(|b| b.is_ascii_hexdigit())))
}
fn icon_path(dir: &Path, ico: &[u8]) -> Result<PathBuf, String> {
    let name = format!("task-theme-{:x}.ico", Sha256::digest(ico));
    let path = dir.join(name);
    if super::read_cache(&path).is_ok_and(|old| old == ico) { return Ok(path); }
    let count = fs::read_dir(dir).map_err(|e| e.to_string())?
        .filter_map(Result::ok).filter(|e| managed_icon(&e.path(), dir)
            && e.file_name() != "task-theme.ico").take(MAX_VARIANTS).count();
    if count >= MAX_VARIANTS { return Ok(dir.join("task-theme.ico")); }
    // Atomic publication: shell never observes a partial ICO.
    super::write_icon_file(&path, ico)?;
    Ok(path)
}

struct Apartment;
impl Apartment {
    fn enter() -> windows::core::Result<Self> {
        unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED).ok()?; }
        Ok(Self)
    }
}
impl Drop for Apartment {
    fn drop(&mut self) { unsafe { CoUninitialize(); } }
}

fn app_id(store: &IPropertyStore) -> windows::core::Result<String> {
    unsafe {
        let mut value = store.GetValue(&APP_ID_KEY)?;
        let mut text = [0u16; 256];
        let result = PropVariantToString(&value, &mut text);
        let clear = PropVariantClear(&mut value);
        result?;
        clear?;
        Ok(String::from_utf16_lossy(&text[..text.iter().position(|&c| c == 0).unwrap_or(text.len())]))
    }
}

fn notify(path: &Path) {
    let name = wide(path);
    unsafe { SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSHNOWAIT,
        Some(name.as_ptr().cast()), None); }
}

fn update_link(path: &Path, exe: &Path, dir: &Path, icon: &Path, stable_changed: bool)
    -> windows::core::Result<bool> {
    unsafe {
        let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let persist: IPersistFile = link.cast()?;
        let file = wide(path);
        persist.Load(PCWSTR(file.as_ptr()), STGM_READ)?;
        let mut target = vec![0u16; 32768];
        link.GetPath(&mut target, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32)?;
        let target = path_from_wide(&target);
        if target.as_os_str().is_empty() || !same_path(&target, exe) { return Ok(false); }
        let store: IPropertyStore = link.cast()?;
        if app_id(&store)? != APP_ID { return Ok(false); }
        let mut old = vec![0u16; 32768];
        let mut index = 0;
        link.GetIconLocation(&mut old, &mut index)?;
        let old = path_from_wide(&old);
        // Respect explicit custom icons. Only migrate the default or our own cache.
        if !old.as_os_str().is_empty() &&
            !(index == 0 && (same_path(&old, exe) || managed_icon(&old, dir))) {
            return Ok(false);
        }
        if index == 0 && same_path(&old, icon) {
            if stable_changed && icon.ends_with("task-theme.ico") { notify(path); }
            return Ok(false);
        }
        let resource = wide(icon);
        link.SetIconLocation(PCWSTR(resource.as_ptr()), 0)?;
        // Preserve AppUserModelID, arguments, hotkey, working directory, etc.
        // Save the loaded IShellLink rather than recreating it.
        persist.Save(PCWSTR(file.as_ptr()), true)?;
        notify(path);
        Ok(true)
    }
}

fn links_in(root: &Path, recursive: bool, remaining: &mut usize, out: &mut Vec<PathBuf>) {
    if *remaining == 0 { return; }
    let Ok(entries) = fs::read_dir(root) else { return; };
    for entry in entries.filter_map(Result::ok) {
        if *remaining == 0 { return; }
        *remaining -= 1;
        let Ok(kind) = entry.file_type() else { continue; };
        let path = entry.path();
        if kind.is_dir() && recursive {
            // Do not traverse junctions/reparse points.
            use std::os::windows::fs::MetadataExt;
            if entry.metadata().is_ok_and(|m| m.file_attributes() & 0x400 == 0) {
                links_in(&path, true, remaining, out);
            }
        } else if kind.is_file() && path.extension().and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("lnk")) { out.push(path); }
    }
}

pub(super) fn sync(dir: &Path, ico: &[u8], stable_changed: bool) -> Result<(), String> {
    let exe = std::env::current_exe().map_err(|e| e.to_string())?;
    // Developer builds cannot accidentally replace the installed application's icon.
    let Some(roaming) = std::env::var_os("APPDATA").map(PathBuf::from) else { return Ok(()); };
    let mut links = Vec::new();
    let mut remaining = MAX_LINKS;
    links_in(&roaming.join(r"Microsoft\Internet Explorer\Quick Launch\User Pinned\TaskBar"),
        false, &mut remaining, &mut links);
    let mut remaining = MAX_LINKS;
    links_in(&roaming.join(r"Microsoft\Windows\Start Menu\Programs"),
        true, &mut remaining, &mut links);
    if links.is_empty() { return Ok(()); }
    let icon = icon_path(dir, ico)?;
    let _apartment = Apartment::enter().map_err(|e| e.to_string())?;
    if stable_changed && icon.ends_with("task-theme.ico") { notify(&icon); }
    let mut failures = 0;
    for path in links {
        if let Err(error) = update_link(&path, &exe, dir, &icon, stable_changed) {
            failures += 1;
            // Unrelated or unreadable links must not prevent other updates.
            if failures == 1 { eprintln!("Task shell icon: shortcut update skipped: {error}"); }
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn managed_icon_name_is_scoped() {
        let dir = Path::new(r"C:\Task\profile");
        assert!(managed_icon(&dir.join("task-theme.ico"), dir));
        let name = format!("task-theme-{}.ico", "a".repeat(64));
        assert!(managed_icon(&dir.join(name), dir));
        assert!(!managed_icon(&dir.join("custom.ico"), dir));
        assert!(!managed_icon(Path::new(r"C:\Other\task-theme.ico"), dir));
    }
    #[test]
    fn content_address_is_stable_and_distinct() {
        let dir = std::env::temp_dir().join(format!("task-shell-icon-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let a = icon_path(&dir, b"first").unwrap();
        assert_eq!(a, icon_path(&dir, b"first").unwrap());
        assert_ne!(a, icon_path(&dir, b"second").unwrap());
        assert_eq!(fs::read(a).unwrap(), b"first");
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn cache_budget_preserves_previous_shortcut_resources() {
        let dir = std::env::temp_dir().join(format!("task-shell-budget-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let mut published = Vec::new();
        for n in 0..MAX_VARIANTS {
            published.push(icon_path(&dir, &n.to_le_bytes()).unwrap());
        }
        super::super::write_cache(&dir, b"current").unwrap();
        assert_eq!(icon_path(&dir, b"current").unwrap(), dir.join("task-theme.ico"));
        for (n, path) in published.iter().enumerate() {
            assert_eq!(fs::read(path).unwrap(), n.to_le_bytes());
        }
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn actual_shell_link_preserves_identity_and_launch_arguments() {
        use windows::{
            core::PWSTR,
            Win32::System::{
                Com::{CoTaskMemAlloc, StructuredStorage::{PROPVARIANT, PROPVARIANT_0, PROPVARIANT_0_0, PROPVARIANT_0_0_0}},
                Variant::VT_LPWSTR,
            },
        };
        let _apartment = Apartment::enter().unwrap();
        let dir = std::env::temp_dir().join(format!("task-shell-link-test-{}", std::process::id()));
        fs::create_dir_all(&dir).unwrap();
        let exe = std::env::current_exe().unwrap();
        let path = dir.join("fixture.lnk");
        let icon = dir.join("task-theme.ico");
        let filename = wide(&path);
        let target = wide(&exe);
        let id: Vec<u16> = APP_ID.encode_utf16().chain(Some(0)).collect();
        let args: Vec<u16> = "--fixture".encode_utf16().chain(Some(0)).collect();
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            link.SetPath(PCWSTR(target.as_ptr())).unwrap();
            link.SetArguments(PCWSTR(args.as_ptr())).unwrap();
            let store: IPropertyStore = link.cast().unwrap();
            // A PROPVARIANT string must use COM's allocator, not Rust's Vec.
            let allocated = CoTaskMemAlloc(id.len() * std::mem::size_of::<u16>()).cast::<u16>();
            assert!(!allocated.is_null());
            std::ptr::copy_nonoverlapping(id.as_ptr(), allocated, id.len());
            let mut value = PROPVARIANT { Anonymous: PROPVARIANT_0 {
                Anonymous: std::mem::ManuallyDrop::new(PROPVARIANT_0_0 {
                    vt: VT_LPWSTR, Anonymous: PROPVARIANT_0_0_0 { pwszVal: PWSTR(allocated) },
                    ..Default::default()
                })
            }};
            let set = store.SetValue(&APP_ID_KEY, &value);
            PropVariantClear(&mut value).unwrap();
            set.unwrap();
            store.Commit().unwrap();
            let persist: IPersistFile = link.cast().unwrap();
            persist.Save(PCWSTR(filename.as_ptr()), true).unwrap();
        }
        assert!(update_link(&path, &exe, &dir, &icon, false).unwrap());
        assert!(!update_link(&path, &exe, &dir, &icon, false).unwrap());
        assert!(!update_link(&path, &dir.join("unrelated.exe"), &dir, &icon, false).unwrap());
        unsafe {
            let link: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
            let persist: IPersistFile = link.cast().unwrap();
            persist.Load(PCWSTR(filename.as_ptr()), STGM_READ).unwrap();
            let store: IPropertyStore = link.cast().unwrap();
            assert_eq!(app_id(&store).unwrap(), APP_ID);
            let mut actual_args = [0u16; 128];
            link.GetArguments(&mut actual_args).unwrap();
            assert_eq!(&actual_args[..args.len()], &args);
            let mut location = [0u16; 1024];
            let mut index = -1;
            link.GetIconLocation(&mut location, &mut index).unwrap();
            assert!(same_path(&path_from_wide(&location), &icon));
            assert_eq!(index, 0);
            // A user-selected icon must survive future theme changes.
            let custom = wide(&dir.join("custom.ico"));
            link.SetIconLocation(PCWSTR(custom.as_ptr()), 0).unwrap();
            persist.Save(PCWSTR(filename.as_ptr()), true).unwrap();
        }
        assert!(!update_link(&path, &exe, &dir, &icon, false).unwrap());
        fs::remove_dir_all(dir).unwrap();
    }
}
