//! Bounded multi-resolution ICO generation for the main Task window.
use base64::{Engine, engine::general_purpose::STANDARD};
use serde::Deserialize;
use std::{fs, io::{Cursor, Read}, path::Path};
use tauri::{Manager, WebviewWindow};

#[cfg(windows)]
#[path = "task_shell_icon.rs"]
mod shell;

// Tao 0.37's set_icon only sets ICON_SMALL on Windows. Own both HICONs
// explicitly so the running taskbar and Alt-Tab receive the same artwork.
#[cfg(windows)]
#[derive(Default)]
pub(crate) struct WindowIcons(std::sync::Mutex<IconState>);

#[cfg(windows)]
#[derive(Default)]
struct IconState {
    owned: OwnedIcons,
    frames: Vec<(u32, Vec<u8>)>,
    dimensions: (u32, u32),
}

#[derive(Default)]
pub(crate) struct IconUpdateGate(tokio::sync::Mutex<()>);

#[cfg(windows)]
#[derive(Default)]
struct OwnedIcons {
    small: usize,
    big: usize,
}

#[cfg(windows)]
impl Drop for OwnedIcons {
    fn drop(&mut self) {
        use windows_sys::Win32::UI::WindowsAndMessaging::DestroyIcon;
        for handle in [self.small, self.big] {
            if handle != 0 { unsafe { DestroyIcon(handle as _); } }
        }
    }
}

#[cfg(windows)]
fn native_icon(frames: &[(u32, Vec<u8>)], desired: u32) -> Result<usize, String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::CreateIconFromResourceEx;
    let (_, bytes) = frames.iter().find(|(size, _)| *size >= desired)
        .or_else(|| frames.last()).ok_or("Missing native icon frame")?;
    // PNG-compressed RT_ICON data is supported on Windows Vista and later.
    let handle = unsafe { CreateIconFromResourceEx(bytes.as_ptr(), bytes.len() as u32,
        1, 0x00030000, desired as i32, desired as i32, 0) };
    if handle.is_null() { return Err(std::io::Error::last_os_error().to_string()); }
    Ok(handle as usize)
}

#[cfg(windows)]
fn install_native(hwnd: windows_sys::Win32::Foundation::HWND, dims: (u32, u32), frames: &[(u32, Vec<u8>)], owned: &mut OwnedIcons) -> Result<(), String> {
    use windows_sys::Win32::UI::WindowsAndMessaging::{ICON_BIG, ICON_SMALL, SendMessageW, WM_SETICON};
    let mut next = OwnedIcons { small: native_icon(frames, dims.0)?, big: 0 };
    next.big = native_icon(frames, dims.1)?;
    unsafe {
        SendMessageW(hwnd, WM_SETICON, ICON_SMALL as usize, next.small as isize);
        SendMessageW(hwnd, WM_SETICON, ICON_BIG as usize, next.big as isize);
    }
    // Never destroy shared class/Tao defaults. Only release handles we own.
    *owned = next;
    Ok(())
}

#[cfg(windows)]
fn dimensions(scale: f64) -> (u32, u32) {
    let px = |logical: f64| (logical * scale).round().clamp(16.0, 256.0) as u32;
    (px(16.0), px(32.0))
}

// Main-thread only: WM_SETICON is synchronous and can reenter the WndProc.
#[cfg(windows)]
fn apply_native(window: &WebviewWindow, frames: Vec<(u32, Vec<u8>)>, restore: bool) -> Result<(), String> {
    let hwnd = window.hwnd().map_err(|e| e.to_string())?.0;
    let dims = dimensions(window.scale_factor().unwrap_or(1.0));
    let state = window.state::<WindowIcons>();
    let mut state = state.0.try_lock().map_err(|_| "Task icon state busy")?;
    if restore && !state.frames.is_empty() { return Ok(()); }
    if state.frames == frames && state.dimensions == dims { return Ok(()); }
    install_native(hwnd as _, dims, &frames, &mut state.owned)?;
    state.frames = frames;
    state.dimensions = dims;
    Ok(())
}

#[cfg(windows)]
pub(crate) fn scale_changed(window: &tauri::Window, scale: f64) {
    let Some(state) = window.try_state::<WindowIcons>() else { return; };
    let Ok(mut state) = state.0.try_lock() else { return; };
    let dims = dimensions(scale);
    if state.frames.is_empty() || state.dimensions == dims { return; }
    let Ok(hwnd) = window.hwnd() else { return; };
    let IconState { frames, owned, .. } = &mut *state;
    if install_native(hwnd.0 as _, dims, frames, owned).is_ok() { state.dimensions = dims; }
}

const SIZES: [u32; 9] = [16, 20, 24, 32, 40, 48, 64, 128, 256];
const MAX_PNG: usize = 128 * 1024;
const MAX_ICO: usize = 512 * 1024;

#[derive(Deserialize)]
pub(crate) struct IconFrame {
    size: u32,
    png: String,
}

fn decode_png(bytes: &[u8], size: u32) -> Result<Vec<u8>, String> {
    let mut decoder = png::Decoder::new(Cursor::new(bytes));
    decoder.set_transformations(png::Transformations::EXPAND | png::Transformations::STRIP_16);
    let mut reader = decoder.read_info().map_err(|e| e.to_string())?;
    if reader.info().width != size || reader.info().height != size {
        return Err("Unexpected Task icon dimensions".into());
    }
    let mut output = vec![0; reader.output_buffer_size()];
    let info = reader.next_frame(&mut output).map_err(|e| e.to_string())?;
    let pixels = &output[..info.buffer_size()];
    match info.color_type {
        png::ColorType::Rgba => Ok(pixels.to_vec()),
        png::ColorType::Rgb => Ok(pixels.chunks_exact(3).flat_map(|p| [p[0], p[1], p[2], 255]).collect()),
        _ => Err("Task icon must be RGB or RGBA".into()),
    }
}

fn encode_ico(frames: &[(u32, Vec<u8>)]) -> Result<Vec<u8>, String> {
    if frames.len() != SIZES.len() {
        return Err("Incorrect Task icon frame count".into());
    }
    let header = 6 + frames.len() * 16;
    let total = frames.iter().try_fold(header, |n, (_, bytes)| n.checked_add(bytes.len()))
        .ok_or("Task icon size overflow")?;
    if total > MAX_ICO { return Err("Task icon too large".into()); }
    let mut ico = Vec::with_capacity(total);
    ico.extend_from_slice(&[0, 0, 1, 0]);
    ico.extend_from_slice(&(frames.len() as u16).to_le_bytes());
    let mut offset = header;
    for ((size, bytes), expected) in frames.iter().zip(SIZES) {
        if *size != expected || bytes.len() > MAX_PNG || bytes.is_empty() {
            return Err("Invalid Task icon frame".into());
        }
        // ICO uses zero to represent 256 pixels.
        ico.extend_from_slice(&[*size as u8, *size as u8, 0, 0, 1, 0, 32, 0]);
        ico.extend_from_slice(&(bytes.len() as u32).to_le_bytes());
        ico.extend_from_slice(&(offset as u32).to_le_bytes());
        offset += bytes.len();
    }
    for (_, bytes) in frames { ico.extend_from_slice(bytes); }
    Ok(ico)
}

fn write_cache(dir: &Path, ico: &[u8]) -> Result<(), String> {
    fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let path = dir.join("task-theme.ico");
    write_icon_file(&path, ico)
}

fn write_icon_file(path: &Path, ico: &[u8]) -> Result<(), String> {
    if read_cache(&path).is_ok_and(|old| old == ico) { return Ok(()); }
    // A unique staging name avoids collisions between separate Task processes.
    let temp = path.with_extension(format!("{}.ico.tmp", std::process::id()));
    fs::write(&temp, ico).map_err(|e| e.to_string())?;
    if let Err(error) = fs::rename(&temp, &path) {
        let _ = fs::remove_file(&temp);
        return Err(error.to_string());
    }
    Ok(())
}

fn read_cache(path: &Path) -> Result<Vec<u8>, String> {
    let file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut bytes = Vec::new();
    file.take((MAX_ICO + 1) as u64).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() > MAX_ICO { return Err("Task icon exceeds cache limit".into()); }
    Ok(bytes)
}

fn decode_ico(ico: &[u8]) -> Result<Vec<(u32, Vec<u8>)>, String> {
    let header = 6 + 16 * SIZES.len();
    if ico.len() < header || ico.len() > MAX_ICO || ico[..6] != [0,0,1,0,9,0] {
        return Err("Invalid cached Task icon header".into());
    }
    let mut next = header;
    let mut frames = Vec::with_capacity(SIZES.len());
    for (i, size) in SIZES.into_iter().enumerate() {
        let e = &ico[6 + i * 16..22 + i * 16];
        if e[..8] != [size as u8,size as u8,0,0,1,0,32,0] { return Err("Invalid Task icon directory".into()); }
        let len = u32::from_le_bytes(e[8..12].try_into().unwrap()) as usize;
        let offset = u32::from_le_bytes(e[12..16].try_into().unwrap()) as usize;
        if offset != next || len == 0 || len > MAX_PNG { return Err("Invalid Task icon range".into()); }
        next = offset.checked_add(len).ok_or("Task icon range overflow")?;
        let png = ico.get(offset..next).ok_or("Truncated Task icon")?;
        decode_png(png, size)?;
        frames.push((size,png.to_vec()));
    }
    if next != ico.len() { return Err("Trailing Task icon data".into()); }
    Ok(frames)
}

#[cfg(windows)]
pub(crate) fn restore_cached(window: WebviewWindow, dir: std::path::PathBuf) {
    // Never put disk reads or PNG validation on the startup/event thread.
    // The live renderer always wins if it has already installed an icon.
    tauri::async_runtime::spawn_blocking(move || {
        let Ok(bytes) = read_cache(&dir.join("task-theme.ico")) else { return; };
        let Ok(frames) = decode_ico(&bytes) else { return; };
        let target = window.clone();
        let _ = window.run_on_main_thread(move || { let _ = apply_native(&target, frames, true); });
    });
}

#[tauri::command]
pub(crate) async fn set_task_window_icon(
    window: WebviewWindow,
    frames: Vec<IconFrame>,
    persist: bool,
) -> Result<(), String> {
    if window.label() != "main" || frames.len() != SIZES.len() {
        return Err("Invalid Task icon request".into());
    }
    let gate = window.state::<IconUpdateGate>();
    let _serial = gate.0.lock().await;
    let (pngs, ico) = tauri::async_runtime::spawn_blocking(move || {
        let mut pngs = Vec::with_capacity(SIZES.len());
        for (frame, expected) in frames.into_iter().zip(SIZES) {
            if frame.size != expected || frame.png.len() > MAX_PNG.div_ceil(3) * 4 {
                return Err("Invalid Task icon frame".into());
            }
            let bytes = STANDARD.decode(frame.png).map_err(|e| e.to_string())?;
            if bytes.len() > MAX_PNG { return Err("Task icon frame too large".into()); }
            decode_png(&bytes, expected)?;
            pngs.push((expected, bytes));
        }
        let ico = encode_ico(&pngs)?;
        Ok::<_,String>((pngs,ico))
    }).await.map_err(|e| e.to_string())??;
    #[cfg(windows)]
    {
        let target = window.clone();
        let (tx, rx) = tokio::sync::oneshot::channel();
        window.run_on_main_thread(move || { let _ = tx.send(apply_native(&target, pngs, false)); })
            .map_err(|e| e.to_string())?;
        rx.await.map_err(|e| e.to_string())??;
    }
    #[cfg(not(windows))]
    window.set_icon(tauri::image::Image::new_owned(decode_png(&pngs.last().ok_or("Missing Task icon")?.1,256)?, 256, 256))
        .map_err(|e| e.to_string())?;
    if persist {
        let dir = window.app_handle().path().app_local_data_dir().map_err(|e| e.to_string())?;
        tauri::async_runtime::spawn_blocking(move || {
            #[cfg(windows)]
            let stable_changed = !read_cache(&dir.join("task-theme.ico")).is_ok_and(|old| old == ico);
            write_cache(&dir, &ico)?;
            #[cfg(windows)]
            if let Err(error) = shell::sync(&dir, &ico, stable_changed) {
                // Shell integration is optional: never block the monitor or
                // discard a correctly committed native icon.
                eprintln!("Task shell icon: {error}");
            }
            Ok::<(), String>(())
        }).await.map_err(|e| e.to_string())??;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn frame(size: u32) -> Vec<u8> {
        let mut bytes = Vec::new();
        {
            let mut encoder = png::Encoder::new(&mut bytes, size, size);
            encoder.set_color(png::ColorType::Rgba);
            encoder.set_depth(png::BitDepth::Eight);
            encoder.write_header().unwrap().write_image_data(&vec![0; (size * size * 4) as usize]).unwrap();
        }
        bytes
    }

    #[test]
    fn ico_directory_points_to_each_native_png() {
        let frames: Vec<_> = SIZES.into_iter().map(|size| (size, frame(size))).collect();
        let ico = encode_ico(&frames).unwrap();
        assert_eq!(&ico[..6], &[0, 0, 1, 0, 9, 0]);
        let mut next = 6 + 16 * SIZES.len();
        for (i, (size, png)) in frames.iter().enumerate() {
            let entry = &ico[6 + 16 * i..22 + 16 * i];
            assert_eq!(entry[0], *size as u8);
            assert_eq!(entry[1], *size as u8);
            let len = u32::from_le_bytes(entry[8..12].try_into().unwrap()) as usize;
            let offset = u32::from_le_bytes(entry[12..16].try_into().unwrap()) as usize;
            assert_eq!(offset, next);
            assert_eq!(&ico[offset..offset + len], png);
            assert_eq!(decode_png(png, *size).unwrap().len(), (*size * *size * 4) as usize);
            next += len;
        }
        assert_eq!(next, ico.len());
        assert_eq!(decode_ico(&ico).unwrap(), frames);
        for end in [0, 6, 149, ico.len() - 1] {
            assert!(decode_ico(&ico[..end]).is_err());
        }
        let mut invalid = ico.clone();
        invalid[18] ^= 1;
        assert!(decode_ico(&invalid).is_err());
    }

    #[test]
    fn rejects_bad_dimensions_and_frame_count() {
        assert!(decode_png(&frame(16), 32).is_err());
        assert!(decode_png(b"not PNG", 16).is_err());
        assert!(encode_ico(&[]).is_err());
    }

    #[cfg(windows)]
    #[test]
    fn generated_pngs_create_owned_win32_icons() {
        let frames: Vec<_> = SIZES.into_iter().map(|size| (size, frame(size))).collect();
        let mut icons = OwnedIcons { small: native_icon(&frames, 20).unwrap(), big: 0 };
        icons.big = native_icon(&frames, 40).unwrap();
        assert_ne!(icons.small, 0);
        assert_ne!(icons.big, 0);
        assert_ne!(icons.small, icons.big);
    }

    #[test]
    fn cache_replaces_existing_file_and_rejects_oversize() {
        let dir = std::env::temp_dir().join(format!("task-icon-test-{}", std::process::id()));
        let _ = fs::remove_dir_all(&dir);
        write_cache(&dir, b"first").unwrap();
        write_cache(&dir, b"second").unwrap();
        assert_eq!(read_cache(&dir.join("task-theme.ico")).unwrap(), b"second");
        fs::write(dir.join("task-theme.ico"), vec![0; MAX_ICO + 1]).unwrap();
        assert!(read_cache(&dir.join("task-theme.ico")).is_err());
        fs::remove_dir_all(dir).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn actual_hwnd_icon_replacement_and_dpi_sizes() {
        use windows_sys::Win32::UI::WindowsAndMessaging::*;
        let class: Vec<u16> = "STATIC\0".encode_utf16().collect();
        let hwnd = unsafe { CreateWindowExW(0, class.as_ptr(), std::ptr::null(), WS_OVERLAPPEDWINDOW,
            0,0,100,100,std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null_mut(),std::ptr::null()) };
        assert!(!hwnd.is_null());
        let frames: Vec<_> = SIZES.into_iter().map(|size| (size,frame(size))).collect();
        let mut icons = OwnedIcons::default();
        for (scale, dims) in [(1.0,(16,32)),(1.25,(20,40)),(1.5,(24,48)),(2.0,(32,64)),(1.0,(16,32))] {
            assert_eq!(dimensions(scale),dims);
            install_native(hwnd,dims,&frames,&mut icons).unwrap();
            unsafe {
                assert_eq!(SendMessageW(hwnd,WM_GETICON,ICON_SMALL as usize,0) as usize,icons.small);
                assert_eq!(SendMessageW(hwnd,WM_GETICON,ICON_BIG as usize,0) as usize,icons.big);
            }
        }
        unsafe { DestroyWindow(hwnd); }
    }
}
