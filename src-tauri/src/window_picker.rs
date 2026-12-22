//! On-demand, click-to-arm desktop window targeting. A bounded native worker
//! owns the outline and a short-lived O(1) mouse hook for non-activating picks.
use serde::Serialize;

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowTarget {
    pub pid: u32,
    /// Full NT FILETIME as decimal text, never rounded through JavaScript.
    pub creation_ticks: Option<String>,
    pub title: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WindowHoverEvent {
    pub target: Option<WindowTarget>,
    pub task_minimized: bool,
}

#[cfg(windows)]
mod native {
    use super::*;
    use std::{
        ptr::{null, null_mut},
        sync::atomic::{AtomicBool, AtomicI32, AtomicPtr, Ordering},
        thread,
        time::{Duration, Instant},
    };
    use windows_sys::Win32::{
        Foundation::{HWND, LPARAM, LRESULT, POINT, RECT, WPARAM},
        Graphics::Dwm::{DWMWA_EXTENDED_FRAME_BOUNDS, DwmGetWindowAttribute},
        Graphics::Gdi::{
            CombineRgn, CreateRectRgn, CreateSolidBrush, DeleteObject, RGN_DIFF, SetWindowRgn,
        },
        System::LibraryLoader::GetModuleHandleW,
        UI::{
            Input::KeyboardAndMouse::{GetAsyncKeyState, VK_ESCAPE, VK_LBUTTON, VK_RBUTTON},
            WindowsAndMessaging::{
                CallNextHookEx, CreateWindowExW, DefWindowProcW, DestroyWindow, DispatchMessageW,
                GA_ROOT, GetAncestor, GetCursor, GetCursorPos, GetSystemMetrics, GetWindowRect,
                GetWindowTextLengthW, GetWindowTextW, GetWindowThreadProcessId, HHOOK,
                HTTRANSPARENT, HWND_TOPMOST, IDC_CROSS, IsWindow, LWA_ALPHA, LoadCursorW, MSG,
                MSLLHOOKSTRUCT, PM_REMOVE, PeekMessageW, RegisterClassW, SM_CXVIRTUALSCREEN,
                SM_CYVIRTUALSCREEN, SM_SWAPBUTTON, SM_XVIRTUALSCREEN, SM_YVIRTUALSCREEN, SW_HIDE,
                SWP_NOACTIVATE, SWP_SHOWWINDOW, SetCursor, SetLayeredWindowAttributes,
                SetWindowPos, SetWindowsHookExW, ShowWindow, TranslateMessage, UnhookWindowsHookEx,
                UnregisterClassW, WH_MOUSE_LL, WM_LBUTTONDOWN, WM_LBUTTONUP, WM_MOUSEMOVE,
                WM_NCHITTEST, WM_RBUTTONDOWN, WM_RBUTTONUP, WM_SETCURSOR, WNDCLASSW, WS_EX_LAYERED,
                WS_EX_NOACTIVATE, WS_EX_TOOLWINDOW, WS_EX_TOPMOST, WS_EX_TRANSPARENT, WS_POPUP,
                WindowFromPoint,
            },
        },
    };

    static ACTIVE: AtomicBool = AtomicBool::new(false);
    static CANCELLED: AtomicBool = AtomicBool::new(false);
    static PRIMARY_SWAPPED: AtomicBool = AtomicBool::new(false);
    static HOOK_ARMED: AtomicBool = AtomicBool::new(false);
    static CROSSHAIR_CURSOR: AtomicPtr<core::ffi::c_void> = AtomicPtr::new(null_mut());
    static CAPTURE_PRESS: AtomicBool = AtomicBool::new(false);
    static CAPTURE_CLICK: AtomicBool = AtomicBool::new(false);
    static PICK_X: AtomicI32 = AtomicI32::new(0);
    static PICK_Y: AtomicI32 = AtomicI32::new(0);
    const SAMPLE_INTERVAL: Duration = Duration::from_millis(16);
    const MAX_DURATION: Duration = Duration::from_secs(120);
    const BORDER: i32 = 3;
    const CLASS_NAME: &[u16] = &[
        84, 97, 115, 107, 87, 105, 110, 100, 111, 119, 84, 97, 114, 103, 101, 116, 0,
    ];

    struct ActiveGuard;
    impl Drop for ActiveGuard {
        fn drop(&mut self) {
            HOOK_ARMED.store(false, Ordering::Release);
            CANCELLED.store(false, Ordering::Release);
            ACTIVE.store(false, Ordering::Release);
        }
    }

    /// Mouse capture cannot intercept an initial click in another process.
    /// This temporary low-level hook only records button transitions and
    /// swallows the selection gesture; hit-testing and IPC stay on the worker.
    unsafe extern "system" fn mouse_hook(code: i32, message: WPARAM, data: LPARAM) -> LRESULT {
        if code >= 0 && HOOK_ARMED.load(Ordering::Acquire) {
            let swapped = PRIMARY_SWAPPED.load(Ordering::Relaxed);
            let primary_down = if swapped {
                WM_RBUTTONDOWN
            } else {
                WM_LBUTTONDOWN
            };
            let primary_up = if swapped { WM_RBUTTONUP } else { WM_LBUTTONUP };
            let secondary_down = if swapped {
                WM_LBUTTONDOWN
            } else {
                WM_RBUTTONDOWN
            };
            let secondary_up = if swapped { WM_LBUTTONUP } else { WM_RBUTTONUP };
            if message as u32 == primary_down {
                CAPTURE_PRESS.store(true, Ordering::Release);
                return 1;
            }
            if message as u32 == primary_up && CAPTURE_PRESS.swap(false, Ordering::AcqRel) {
                // Save the real click hotspot instead of reading a later
                // position after the next 16 ms worker tick.
                let click = unsafe { &*(data as *const MSLLHOOKSTRUCT) };
                PICK_X.store(click.pt.x, Ordering::Relaxed);
                PICK_Y.store(click.pt.y, Ordering::Relaxed);
                CAPTURE_CLICK.store(true, Ordering::Release);
                return 1;
            }
            if message as u32 == secondary_down {
                CANCELLED.store(true, Ordering::Release);
                return 1;
            }
            if message as u32 == secondary_up {
                return 1;
            }
            if message as u32 == WM_MOUSEMOVE {
                let cursor = CROSSHAIR_CURSOR.load(Ordering::Relaxed);
                if !cursor.is_null() {
                    unsafe {
                        SetCursor(cursor);
                    }
                }
            }
        }
        unsafe { CallNextHookEx(null_mut(), code, message, data) }
    }

    struct MouseHook(HHOOK);
    impl MouseHook {
        fn new() -> Result<Self, String> {
            let hook = unsafe {
                SetWindowsHookExW(WH_MOUSE_LL, Some(mouse_hook), GetModuleHandleW(null()), 0)
            };
            if hook.is_null() {
                return Err("Cannot install temporary desktop selection hook".into());
            }
            Ok(Self(hook))
        }
    }
    impl Drop for MouseHook {
        fn drop(&mut self) {
            HOOK_ARMED.store(false, Ordering::Release);
            unsafe {
                UnhookWindowsHookEx(self.0);
            }
        }
    }

    /// Restore whatever OS cursor the user had before targeting, including
    /// nonstandard schemes. Never touch system-wide cursor configuration.
    struct CursorRestore(*mut core::ffi::c_void);
    impl Drop for CursorRestore {
        fn drop(&mut self) {
            unsafe {
                SetCursor(self.0);
            }
        }
    }

    unsafe extern "system" fn overlay_proc(
        hwnd: HWND,
        message: u32,
        w: WPARAM,
        l: LPARAM,
    ) -> LRESULT {
        if message == WM_NCHITTEST {
            return HTTRANSPARENT as LRESULT;
        }
        if message == WM_SETCURSOR || message == WM_MOUSEMOVE {
            unsafe {
                SetCursor(LoadCursorW(null_mut(), IDC_CROSS));
            }
            if message == WM_SETCURSOR {
                return 1;
            }
        }
        unsafe { DefWindowProcW(hwnd, message, w, l) }
    }

    /// Temporary topmost, nonactivating, mouse-transparent hollow window.
    /// Reposition only when the target RECT changes, not for every sample.
    struct TargetOutline {
        hwnd: HWND,
        module: *mut core::ffi::c_void,
        brush: *mut core::ffi::c_void,
        bounds: Option<RECT>,
    }
    impl TargetOutline {
        fn new() -> Option<Self> {
            unsafe {
                let module = GetModuleHandleW(null());
                if module.is_null() {
                    return None;
                }
                // COLORREF is BGR: a readable blue outline in both themes.
                let brush = CreateSolidBrush(0x00fa9d47);
                if brush.is_null() {
                    return None;
                }
                let class = WNDCLASSW {
                    lpfnWndProc: Some(overlay_proc),
                    hInstance: module,
                    lpszClassName: CLASS_NAME.as_ptr(),
                    hbrBackground: brush,
                    ..std::mem::zeroed()
                };
                if RegisterClassW(&class) == 0 {
                    DeleteObject(brush);
                    return None;
                }
                let hwnd = CreateWindowExW(
                    WS_EX_LAYERED
                        | WS_EX_TRANSPARENT
                        | WS_EX_NOACTIVATE
                        | WS_EX_TOOLWINDOW
                        | WS_EX_TOPMOST,
                    CLASS_NAME.as_ptr(),
                    null(),
                    WS_POPUP,
                    0,
                    0,
                    0,
                    0,
                    null_mut(),
                    null_mut(),
                    module,
                    null_mut(),
                );
                if hwnd.is_null() {
                    UnregisterClassW(CLASS_NAME.as_ptr(), module);
                    DeleteObject(brush);
                    return None;
                }
                SetLayeredWindowAttributes(hwnd, 0, 230, LWA_ALPHA);
                Some(Self {
                    hwnd,
                    module,
                    brush,
                    bounds: None,
                })
            }
        }

        fn clear(&mut self) {
            if self.bounds.take().is_some() {
                unsafe {
                    ShowWindow(self.hwnd, SW_HIDE);
                }
            }
        }

        fn show(&mut self, mut rect: RECT) {
            // Clip bogus/oversized/off-desktop rectangles before allocating
            // GDI regions. Multi-monitor desktops may start at negative X/Y.
            let left = unsafe { GetSystemMetrics(SM_XVIRTUALSCREEN) };
            let top = unsafe { GetSystemMetrics(SM_YVIRTUALSCREEN) };
            let right = left.saturating_add(unsafe { GetSystemMetrics(SM_CXVIRTUALSCREEN) });
            let bottom = top.saturating_add(unsafe { GetSystemMetrics(SM_CYVIRTUALSCREEN) });
            rect.left = rect.left.max(left);
            rect.top = rect.top.max(top);
            rect.right = rect.right.min(right);
            rect.bottom = rect.bottom.min(bottom);
            if rect.right <= rect.left || rect.bottom <= rect.top {
                self.clear();
                return;
            }
            if self.bounds.as_ref().is_some_and(|old| {
                old.left == rect.left
                    && old.top == rect.top
                    && old.right == rect.right
                    && old.bottom == rect.bottom
            }) {
                return;
            }
            let width = rect
                .right
                .saturating_sub(rect.left)
                .saturating_add(2 * BORDER);
            let height = rect
                .bottom
                .saturating_sub(rect.top)
                .saturating_add(2 * BORDER);
            if width < 2 * BORDER || height < 2 * BORDER {
                self.clear();
                return;
            }
            unsafe {
                let outer = CreateRectRgn(0, 0, width, height);
                let inner = CreateRectRgn(BORDER, BORDER, width - BORDER, height - BORDER);
                if outer.is_null() || inner.is_null() {
                    if !outer.is_null() {
                        DeleteObject(outer);
                    }
                    if !inner.is_null() {
                        DeleteObject(inner);
                    }
                    return;
                }
                // A hollow region permits the desktop and windows beneath it
                // to remain completely visible and hit-testable.
                CombineRgn(outer, outer, inner, RGN_DIFF);
                DeleteObject(inner);
                if SetWindowRgn(self.hwnd, outer, 1) == 0 {
                    DeleteObject(outer);
                    return;
                }
                SetWindowPos(
                    self.hwnd,
                    HWND_TOPMOST,
                    rect.left - BORDER,
                    rect.top - BORDER,
                    width,
                    height,
                    SWP_NOACTIVATE | SWP_SHOWWINDOW,
                );
            }
            self.bounds = Some(rect);
        }
    }
    impl Drop for TargetOutline {
        fn drop(&mut self) {
            unsafe {
                DestroyWindow(self.hwnd);
                UnregisterClassW(CLASS_NAME.as_ptr(), self.module);
                DeleteObject(self.brush);
            }
        }
    }

    fn key_down(key: i32) -> bool {
        (unsafe { GetAsyncKeyState(key) } as u16 & 0x8000) != 0
    }

    /// Do not resolve a child HWND owned by a separately hosted control:
    /// Process Explorer's default target is the owner of the visible root.
    fn window_under_cursor() -> Option<(HWND, u32, RECT)> {
        unsafe {
            let mut point = POINT { x: 0, y: 0 };
            if GetCursorPos(&mut point) == 0 {
                return None;
            }
            window_at_point(point)
        }
    }

    fn window_at_point(point: POINT) -> Option<(HWND, u32, RECT)> {
        unsafe {
            let child = WindowFromPoint(point);
            if child.is_null() {
                return None;
            }
            let hwnd = GetAncestor(child, GA_ROOT);
            if hwnd.is_null() || IsWindow(hwnd) == 0 {
                return None;
            }
            let mut pid = 0;
            GetWindowThreadProcessId(hwnd, &mut pid);
            if pid == 0 || pid == std::process::id() {
                return None;
            }
            // GetWindowRect includes invisible Windows 11 resize margins.
            // The DWM frame is the actual physical-pixel visual perimeter.
            let mut rect = RECT::default();
            let result = DwmGetWindowAttribute(
                hwnd,
                DWMWA_EXTENDED_FRAME_BOUNDS as u32,
                (&raw mut rect).cast(),
                std::mem::size_of::<RECT>() as u32,
            );
            if (result != 0 || rect.right <= rect.left || rect.bottom <= rect.top)
                && GetWindowRect(hwnd, &mut rect) == 0
            {
                return None;
            }
            Some((hwnd, pid, rect))
        }
    }

    fn title(hwnd: HWND) -> String {
        unsafe {
            let len = GetWindowTextLengthW(hwnd);
            if len <= 0 {
                return String::new();
            }
            let mut buf = vec![0u16; len as usize + 1];
            let count = GetWindowTextW(hwnd, buf.as_mut_ptr(), buf.len() as i32);
            String::from_utf16_lossy(&buf[..count.max(0) as usize])
        }
    }

    pub fn cancel() {
        if ACTIVE.load(Ordering::Acquire) {
            CANCELLED.store(true, Ordering::Release);
        }
    }

    /// Publish only when the hovered HWND changes (including transitions to
    /// no target). The callback runs on the worker, never on the UI thread.
    pub fn pick<F: FnMut(Option<WindowTarget>)>(mut on_hover: F) -> Result<WindowTarget, String> {
        if ACTIVE
            .compare_exchange(false, true, Ordering::AcqRel, Ordering::Acquire)
            .is_err()
        {
            return Err("A window target is already active".into());
        }
        let _guard = ActiveGuard;
        CANCELLED.store(false, Ordering::Release);
        HOOK_ARMED.store(false, Ordering::Release);
        CAPTURE_PRESS.store(false, Ordering::Release);
        CAPTURE_CLICK.store(false, Ordering::Release);
        let swapped = unsafe { GetSystemMetrics(SM_SWAPBUTTON) != 0 };
        PRIMARY_SWAPPED.store(swapped, Ordering::Release);
        let _restore_cursor = CursorRestore(unsafe { GetCursor() });
        CROSSHAIR_CURSOR.store(
            unsafe { LoadCursorW(null_mut(), IDC_CROSS) },
            Ordering::Release,
        );
        let _hook = MouseHook::new()?;
        let mut outline = TargetOutline::new();
        let start = Instant::now();
        let mut pressed = false;
        let mut armed = false;
        let mut last_hwnd: HWND = null_mut();
        let mut last_point: Option<POINT> = None;
        let mut last_probe = Instant::now() - Duration::from_secs(1);
        // GetAsyncKeyState observes physical buttons, whereas pointerdown
        // reports the logical primary button. Respect Windows' swap setting.
        let primary = if swapped { VK_RBUTTON } else { VK_LBUTTON };
        let secondary = if swapped { VK_LBUTTON } else { VK_RBUTTON };
        loop {
            if CANCELLED.load(Ordering::Acquire)
                || key_down(VK_ESCAPE as i32)
                || key_down(secondary as i32)
            {
                return Err("cancelled".into());
            }
            if start.elapsed() >= MAX_DURATION {
                return Err("Window targeting timed out".into());
            }
            let down = key_down(primary as i32);
            // Never interpret the click which activated the toolbar button as
            // a desktop selection. Arm only once that button is released.
            if !down {
                armed = true;
                HOOK_ARMED.store(true, Ordering::Release);
            }
            if down && armed {
                pressed = true;
            }
            let click_in_hook = CAPTURE_CLICK.swap(false, Ordering::AcqRel);
            if (!down && pressed) || click_in_hook {
                // Ensure all overlay resources have been removed *before*
                // hit-testing the release point. A transparent outline
                // should never accidentally become its own target.
                drop(outline);
                let target = if click_in_hook {
                    window_at_point(POINT {
                        x: PICK_X.load(Ordering::Relaxed),
                        y: PICK_Y.load(Ordering::Relaxed),
                    })
                } else {
                    window_under_cursor()
                };
                let (hwnd, pid, _) = target.ok_or_else(|| "cancelled".to_string())?;
                return Ok(WindowTarget {
                    pid,
                    creation_ticks: crate::process_control::creation_ticks(pid)
                        .ok()
                        .map(|ticks| ticks.to_string()),
                    title: title(hwnd),
                });
            }
            let mut point = POINT::default();
            if unsafe { GetCursorPos(&mut point) } != 0 {
                let moved = last_point.is_none_or(|old| old.x != point.x || old.y != point.y);
                // Re-probe stationary pointers occasionally: a window may
                // move or close under the cursor without mouse movement.
                if moved || last_probe.elapsed() >= Duration::from_millis(100) {
                    last_point = Some(point);
                    last_probe = Instant::now();
                    let target = window_under_cursor();
                    let hwnd = target.as_ref().map_or(null_mut(), |(hwnd, _, _)| *hwnd);
                    if hwnd != last_hwnd {
                        last_hwnd = hwnd;
                        on_hover(target.as_ref().map(|(hwnd, pid, _)| {
                            WindowTarget {
                                pid: *pid,
                                creation_ticks: crate::process_control::creation_ticks(*pid)
                                    .ok()
                                    .map(|ticks| ticks.to_string()),
                                title: title(*hwnd),
                            }
                        }));
                    }
                    if let Some(ref mut overlay) = outline {
                        if let Some((_, _, rect)) = target {
                            overlay.show(rect);
                        } else {
                            overlay.clear();
                        }
                    }
                }
            }
            // Native window painting is message-driven on the worker thread.
            unsafe {
                let mut msg = MSG::default();
                while PeekMessageW(&mut msg, null_mut(), 0, 0, PM_REMOVE) != 0 {
                    TranslateMessage(&msg);
                    DispatchMessageW(&msg);
                }
            }
            thread::sleep(SAMPLE_INTERVAL);
        }
    }
}

#[cfg(windows)]
pub use native::{cancel, pick};

#[cfg(not(windows))]
pub fn cancel() {}

#[cfg(not(windows))]
pub fn pick<F: FnMut(Option<WindowTarget>)>(_on_hover: F) -> Result<WindowTarget, String> {
    Err("Window targeting requires the native Windows application".into())
}
