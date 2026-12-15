//! macOS system-level HID injection (`CGEventPost(kCGHIDEventTap)`),
//! listen-only global `CGEventTap` for instant human yield / emergency stop,
//! and `ScreenCaptureKit` (`SCStream`) capture with explicit overlay window exclusion.

use std::ffi::c_void;
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::Instant;

use serde_json::json;

use crate::keymap::to_macos_vk;
use crate::platform::{
    BackendError, FrameCallback, HookCallback, InputHookEvent, MoveAccumulator, PlatformBackend,
};
use crate::protocol::MouseButton;

type CGEventRef = *mut c_void;
type CGEventSourceRef = *mut c_void;
type CGEventTapProxy = *mut c_void;
type CFMachPortRef = *mut c_void;
type CFRunLoopSourceRef = *mut c_void;
type CFRunLoopRef = *mut c_void;
type CFStringRef = *const c_void;

#[repr(C)]
#[derive(Clone, Copy, Debug)]
struct CGPoint {
    x: f64,
    y: f64,
}

const K_CG_HID_EVENT_TAP: u32 = 0;
const K_CG_HEAD_INSERT_EVENT_TAP: u32 = 0;
const K_CG_EVENT_TAP_OPTION_LISTEN_ONLY: u32 = 1;
const K_CG_EVENT_SOURCE_STATE_PRIVATE: i32 = -1;
const K_CG_SCROLL_EVENT_UNIT_PIXEL: u32 = 0;

const K_CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;
const K_CG_MOUSE_EVENT_DELTA_X: u32 = 4;
const K_CG_MOUSE_EVENT_DELTA_Y: u32 = 5;
const K_CG_KEYBOARD_EVENT_KEYCODE: u32 = 9;
const K_CG_EVENT_SOURCE_USER_DATA: u32 = 42;

const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
const K_CG_EVENT_KEY_DOWN: u32 = 10;
const K_CG_EVENT_FLAGS_CHANGED: u32 = 12;
const K_CG_EVENT_SCROLL_WHEEL: u32 = 22;
const K_CG_EVENT_OTHER_MOUSE_DOWN: u32 = 25;
const K_CG_EVENT_OTHER_MOUSE_UP: u32 = 26;
const K_CG_EVENT_OTHER_MOUSE_DRAGGED: u32 = 27;
const K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT: u32 = 0xFFFF_FFFE;
const K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT: u32 = 0xFFFF_FFFF;

const K_CG_EVENT_FLAG_MASK_ALPHA_SHIFT: u64 = 0x0001_0000;
const K_CG_EVENT_FLAG_MASK_SHIFT: u64 = 0x0002_0000;
const K_CG_EVENT_FLAG_MASK_CONTROL: u64 = 0x0004_0000;
const K_CG_EVENT_FLAG_MASK_ALTERNATE: u64 = 0x0008_0000;
const K_CG_EVENT_FLAG_MASK_COMMAND: u64 = 0x0010_0000;

// Device-side modifier bits matching native CGEventCreateKeyboardEvent flags.
const NX_DEVICE_LCTRL: u64 = 0x0000_0001;
const NX_DEVICE_LSHIFT: u64 = 0x0000_0002;
const NX_DEVICE_RSHIFT: u64 = 0x0000_0004;
const NX_DEVICE_LCMD: u64 = 0x0000_0008;
const NX_DEVICE_RCMD: u64 = 0x0000_0010;
const NX_DEVICE_LALT: u64 = 0x0000_0020;
const NX_DEVICE_RALT: u64 = 0x0000_0040;
const NX_DEVICE_RCTRL: u64 = 0x0000_2000;

const ALL_MODIFIER_FLAGS_MASK: u64 = K_CG_EVENT_FLAG_MASK_ALPHA_SHIFT
    | K_CG_EVENT_FLAG_MASK_SHIFT
    | K_CG_EVENT_FLAG_MASK_CONTROL
    | K_CG_EVENT_FLAG_MASK_ALTERNATE
    | K_CG_EVENT_FLAG_MASK_COMMAND
    | NX_DEVICE_LCTRL
    | NX_DEVICE_LSHIFT
    | NX_DEVICE_RSHIFT
    | NX_DEVICE_LCMD
    | NX_DEVICE_RCMD
    | NX_DEVICE_LALT
    | NX_DEVICE_RALT
    | NX_DEVICE_RCTRL;

const KVK_ANSI_PERIOD: i64 = 0x2F;

type CGEventTapCallBack = unsafe extern "C" fn(
    proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef;

type OsdFrameCb = unsafe extern "C" fn(
    ctx: *mut c_void,
    pixels: *const u8,
    width: u32,
    height: u32,
    stride: usize,
    ts_us: u64,
);

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightPostEventAccess() -> bool;
    fn CGRequestPostEventAccess() -> bool;
    fn CGPreflightListenEventAccess() -> bool;
    fn CGRequestListenEventAccess() -> bool;
    fn CGRequestScreenCaptureAccess() -> bool;
    fn CGEventSourceCreate(state_id: i32) -> CGEventSourceRef;
    fn CGEventSourceSetUserData(source: CGEventSourceRef, user_data: i64);
    fn CGEventSourceSetLocalEventsSuppressionInterval(source: CGEventSourceRef, seconds: f64);
    fn CGEventCreate(source: CGEventSourceRef) -> CGEventRef;
    fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    fn CGEventSetLocation(event: CGEventRef, location: CGPoint);
    fn CGEventGetFlags(event: CGEventRef) -> u64;
    fn CGEventSetFlags(event: CGEventRef, flags: u64);
    fn CGEventGetIntegerValueField(event: CGEventRef, field: u32) -> i64;
    fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    fn CGEventCreateMouseEvent(
        source: CGEventSourceRef,
        mouse_type: u32,
        mouse_cursor_position: CGPoint,
        mouse_button: u32,
    ) -> CGEventRef;
    fn CGEventCreateKeyboardEvent(
        source: CGEventSourceRef,
        virtual_key: u16,
        key_down: bool,
    ) -> CGEventRef;
    fn CGEventKeyboardSetUnicodeString(
        event: CGEventRef,
        string_length: usize,
        unicode_string: *const u16,
    );
    fn CGEventCreateScrollWheelEvent2(
        source: CGEventSourceRef,
        units: u32,
        wheel_count: u32,
        wheel1: i32,
        wheel2: i32,
        wheel3: i32,
    ) -> CGEventRef;
    fn CGEventPost(tap: u32, event: CGEventRef);
    fn CGEventTapCreate(
        tap: u32,
        place: u32,
        options: u32,
        events_of_interest: u64,
        callback: CGEventTapCallBack,
        user_info: *mut c_void,
    ) -> CFMachPortRef;
    fn CGEventTapEnable(tap: CFMachPortRef, enable: bool);
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    static kCFRunLoopCommonModes: CFStringRef;
    fn CFRelease(cf: *const c_void);
    fn CFMachPortCreateRunLoopSource(
        allocator: *const c_void,
        port: CFMachPortRef,
        order: isize,
    ) -> CFRunLoopSourceRef;
    fn CFRunLoopGetCurrent() -> CFRunLoopRef;
    fn CFRunLoopAddSource(rl: CFRunLoopRef, source: CFRunLoopSourceRef, mode: CFStringRef);
    fn CFRunLoopRun();
}

extern "C" {
    fn osd_macos_disable_app_nap();
    fn osd_macos_has_screen_permission() -> bool;
    fn osd_macos_capture_start(
        fps: u32,
        max_edge: u32,
        exclude_pids: *const i32,
        exclude_pid_count: usize,
        exclude_wids: *const u32,
        exclude_wid_count: usize,
        cb: OsdFrameCb,
        ctx: *mut c_void,
    ) -> *mut c_void;
    fn osd_macos_capture_stop(handle: *mut c_void);
}

fn modifier_device_bit(code: &str) -> u64 {
    match code {
        "ShiftLeft" => NX_DEVICE_LSHIFT,
        "ShiftRight" => NX_DEVICE_RSHIFT,
        "ControlLeft" => NX_DEVICE_LCTRL,
        "ControlRight" => NX_DEVICE_RCTRL,
        "AltLeft" => NX_DEVICE_LALT,
        "AltRight" => NX_DEVICE_RALT,
        "MetaLeft" => NX_DEVICE_LCMD,
        "MetaRight" => NX_DEVICE_RCMD,
        _ => 0,
    }
}

fn expand_modifier_flags(dev_bits: u64) -> u64 {
    let mut flags = dev_bits;
    if (dev_bits & (NX_DEVICE_LSHIFT | NX_DEVICE_RSHIFT)) != 0 {
        flags |= K_CG_EVENT_FLAG_MASK_SHIFT;
    }
    if (dev_bits & (NX_DEVICE_LCTRL | NX_DEVICE_RCTRL)) != 0 {
        flags |= K_CG_EVENT_FLAG_MASK_CONTROL;
    }
    if (dev_bits & (NX_DEVICE_LALT | NX_DEVICE_RALT)) != 0 {
        flags |= K_CG_EVENT_FLAG_MASK_ALTERNATE;
    }
    if (dev_bits & (NX_DEVICE_LCMD | NX_DEVICE_RCMD)) != 0 {
        flags |= K_CG_EVENT_FLAG_MASK_COMMAND;
    }
    flags
}

fn button_specs(b: MouseButton) -> (u32, u32, u32, u32) {
    match b {
        MouseButton::Left => (
            K_CG_EVENT_LEFT_MOUSE_DOWN,
            K_CG_EVENT_LEFT_MOUSE_UP,
            K_CG_EVENT_LEFT_MOUSE_DRAGGED,
            0,
        ),
        MouseButton::Right => (
            K_CG_EVENT_RIGHT_MOUSE_DOWN,
            K_CG_EVENT_RIGHT_MOUSE_UP,
            K_CG_EVENT_RIGHT_MOUSE_DRAGGED,
            1,
        ),
        MouseButton::Middle => (
            K_CG_EVENT_OTHER_MOUSE_DOWN,
            K_CG_EVENT_OTHER_MOUSE_UP,
            K_CG_EVENT_OTHER_MOUSE_DRAGGED,
            2,
        ),
    }
}

struct HookContext {
    tag: i64,
    tap_port: CFMachPortRef,
    moves: Mutex<MoveAccumulator>,
    cb: HookCallback,
}

unsafe extern "C" fn event_tap_callback(
    _proxy: CGEventTapProxy,
    event_type: u32,
    event: CGEventRef,
    user_info: *mut c_void,
) -> CGEventRef {
    if user_info.is_null() {
        return event;
    }
    let ctx = &*(user_info as *const HookContext);
    if event_type == K_CG_EVENT_TAP_DISABLED_BY_TIMEOUT
        || event_type == K_CG_EVENT_TAP_DISABLED_BY_USER_INPUT
    {
        if !ctx.tap_port.is_null() {
            CGEventTapEnable(ctx.tap_port, true);
        }
        return event;
    }
    if event.is_null() {
        return event;
    }

    let ud = CGEventGetIntegerValueField(event, K_CG_EVENT_SOURCE_USER_DATA);
    if ud == ctx.tag {
        return event;
    }

    let loc = CGEventGetLocation(event);
    match event_type {
        K_CG_EVENT_KEY_DOWN => {
            let keycode = CGEventGetIntegerValueField(event, K_CG_KEYBOARD_EVENT_KEYCODE);
            let flags = CGEventGetFlags(event);
            let has_ctrl = (flags & K_CG_EVENT_FLAG_MASK_CONTROL) != 0;
            let has_alt = (flags & K_CG_EVENT_FLAG_MASK_ALTERNATE) != 0;
            if keycode == KVK_ANSI_PERIOD && has_ctrl && has_alt {
                (ctx.cb)(InputHookEvent::EmergencyStop);
                return event;
            }
            // Esc is intentionally NOT treated as emergency stop; passed straight through.
            (ctx.cb)(InputHookEvent::UserYield {
                kind: "key_down",
                x: loc.x,
                y: loc.y,
            });
        }
        K_CG_EVENT_LEFT_MOUSE_DOWN | K_CG_EVENT_RIGHT_MOUSE_DOWN | K_CG_EVENT_OTHER_MOUSE_DOWN => {
            (ctx.cb)(InputHookEvent::UserYield {
                kind: "mouse_down",
                x: loc.x,
                y: loc.y,
            });
        }
        K_CG_EVENT_LEFT_MOUSE_DRAGGED
        | K_CG_EVENT_RIGHT_MOUSE_DRAGGED
        | K_CG_EVENT_OTHER_MOUSE_DRAGGED => {
            (ctx.cb)(InputHookEvent::UserYield {
                kind: "mouse_drag",
                x: loc.x,
                y: loc.y,
            });
        }
        K_CG_EVENT_SCROLL_WHEEL => {
            (ctx.cb)(InputHookEvent::UserYield {
                kind: "scroll",
                x: loc.x,
                y: loc.y,
            });
        }
        K_CG_EVENT_MOUSE_MOVED => {
            if let Ok(mut acc) = ctx.moves.lock() {
                if acc.push(loc.x, loc.y, Instant::now()) {
                    (ctx.cb)(InputHookEvent::UserYield {
                        kind: "mouse_move",
                        x: loc.x,
                        y: loc.y,
                    });
                }
            }
        }
        _ => {}
    }
    event
}

struct CaptureHolder {
    handle: *mut c_void,
    cb_raw: *mut FrameCallback,
}
unsafe impl Send for CaptureHolder {}

unsafe extern "C" fn capture_trampoline(
    ctx: *mut c_void,
    pixels: *const u8,
    width: u32,
    height: u32,
    stride: usize,
    ts_us: u64,
) {
    if ctx.is_null() || pixels.is_null() || width == 0 || height == 0 {
        return;
    }
    let cb = &*(ctx as *const FrameCallback);
    let len = stride.saturating_mul(height as usize);
    let slice = std::slice::from_raw_parts(pixels, len);
    cb(slice, width, height, stride, true, ts_us);
}

fn is_natural_scroll_enabled() -> bool {
    std::process::Command::new("defaults")
        .args(["read", "-g", "com.apple.swipescrolldirection"])
        .output()
        .ok()
        .and_then(|o| String::from_utf8(o.stdout).ok())
        .map(|s| s.trim() != "0")
        .unwrap_or(true)
}

pub struct MacosBackend {
    tag: u64,
    natural_scroll: bool,
    last_point: Mutex<Option<CGPoint>>,
    mod_flags: AtomicU64,
    hook_active: Arc<AtomicBool>,
    capture: Mutex<Option<CaptureHolder>>,
}

impl MacosBackend {
    pub fn new(tag: u64) -> Self {
        unsafe { osd_macos_disable_app_nap() };
        Self {
            tag,
            natural_scroll: is_natural_scroll_enabled(),
            last_point: Mutex::new(None),
            mod_flags: AtomicU64::new(0),
            hook_active: Arc::new(AtomicBool::new(false)),
            capture: Mutex::new(None),
        }
    }

    fn with_source<F, T>(&self, f: F) -> Result<T, BackendError>
    where
        F: FnOnce(CGEventSourceRef) -> Result<T, BackendError>,
    {
        unsafe {
            let src = CGEventSourceCreate(K_CG_EVENT_SOURCE_STATE_PRIVATE);
            if src.is_null() {
                return Err(BackendError::new(
                    "BACKEND_ERROR",
                    "CGEventSourceCreate returned null",
                ));
            }
            CGEventSourceSetUserData(src, self.tag as i64);
            // Avoid macOS swallowing synthetic events right after real user input.
            CGEventSourceSetLocalEventsSuppressionInterval(src, 0.0);
            let res = f(src);
            CFRelease(src);
            res
        }
    }

    fn post_tagged(&self, ev: CGEventRef) -> Result<(), BackendError> {
        let mod_flags = expand_modifier_flags(self.mod_flags.load(Ordering::Relaxed));
        // Preserve non-modifier flags (e.g. NumericPad, SecondaryFn, NonCoalesced) that macOS
        // attaches to arrow/function/navigation keys so AppKit text views do not drop them.
        let preserved = if ev.is_null() {
            0
        } else {
            unsafe { CGEventGetFlags(ev) & !ALL_MODIFIER_FLAGS_MASK }
        };
        self.post_tagged_with_flags(ev, preserved | mod_flags)
    }

    fn post_tagged_with_flags(&self, ev: CGEventRef, flags: u64) -> Result<(), BackendError> {
        if ev.is_null() {
            return Err(BackendError::new("BACKEND_ERROR", "failed to create CGEvent"));
        }
        unsafe {
            if !CGPreflightPostEventAccess() {
                CFRelease(ev);
                return Err(BackendError::new(
                    "PERMISSION_DENIED",
                    "macOS Accessibility permission is not granted (System Settings -> Privacy & Security -> Accessibility)",
                ));
            }
            CGEventSetFlags(ev, flags);
            CGEventSetIntegerValueField(ev, K_CG_EVENT_SOURCE_USER_DATA, self.tag as i64);
            CGEventPost(K_CG_HID_EVENT_TAP, ev);
            CFRelease(ev);
        }
        Ok(())
    }

    fn current_point(&self, explicit: Option<(f64, f64)>) -> CGPoint {
        if let Some((x, y)) = explicit {
            return CGPoint { x, y };
        }
        if let Ok(guard) = self.last_point.lock() {
            if let Some(p) = *guard {
                return p;
            }
        }
        unsafe {
            let ev = CGEventCreate(std::ptr::null_mut());
            if ev.is_null() {
                return CGPoint { x: 0.0, y: 0.0 };
            }
            let p = CGEventGetLocation(ev);
            CFRelease(ev);
            p
        }
    }

    fn remember(&self, p: CGPoint) {
        if let Ok(mut guard) = self.last_point.lock() {
            *guard = Some(p);
        }
    }
}

impl Drop for MacosBackend {
    fn drop(&mut self) {
        self.stop_capture();
    }
}

impl PlatformBackend for MacosBackend {
    fn name(&self) -> &'static str {
        "macos-cgevent"
    }

    fn event_tag(&self) -> u64 {
        self.tag
    }

    fn capabilities(&self) -> serde_json::Value {
        let can_post = unsafe { CGPreflightPostEventAccess() };
        let can_listen = unsafe { CGPreflightListenEventAccess() };
        let can_capture = unsafe { osd_macos_has_screen_permission() };
        let hook = self.hook_active.load(Ordering::Relaxed);
        json!({
            "injection": can_post,
            "accessibility_granted": can_post,
            "input_monitoring_granted": can_listen,
            "capture": true,
            "screen_recording_granted": can_capture,
            "input_hook": hook,
            "stub": false
        })
    }

    fn request_permissions(&self, kind: &str) -> serde_json::Value {
        unsafe {
            match kind {
                "accessibility" => {
                    let _ = CGRequestPostEventAccess();
                }
                "input_monitoring" => {
                    let _ = CGRequestListenEventAccess();
                }
                "screen" => {
                    let _ = CGRequestScreenCaptureAccess();
                }
                "all" => {
                    let _ = CGRequestPostEventAccess();
                    let _ = CGRequestListenEventAccess();
                    let _ = CGRequestScreenCaptureAccess();
                }
                _ => {}
            }
        }
        self.capabilities()
    }

    fn start_input_hook(&self, cb: HookCallback) -> bool {
        if self.hook_active.load(Ordering::Relaxed) {
            return true;
        }
        let tag = self.tag as i64;
        let active = Arc::clone(&self.hook_active);
        let (tx, rx) = std::sync::mpsc::channel::<bool>();

        thread::Builder::new()
            .name("osd-macos-hook".into())
            .spawn(move || unsafe {
                let mask: u64 = (1 << K_CG_EVENT_KEY_DOWN)
                    | (1 << K_CG_EVENT_FLAGS_CHANGED)
                    | (1 << K_CG_EVENT_LEFT_MOUSE_DOWN)
                    | (1 << K_CG_EVENT_RIGHT_MOUSE_DOWN)
                    | (1 << K_CG_EVENT_OTHER_MOUSE_DOWN)
                    | (1 << K_CG_EVENT_MOUSE_MOVED)
                    | (1 << K_CG_EVENT_LEFT_MOUSE_DRAGGED)
                    | (1 << K_CG_EVENT_RIGHT_MOUSE_DRAGGED)
                    | (1 << K_CG_EVENT_OTHER_MOUSE_DRAGGED)
                    | (1 << K_CG_EVENT_SCROLL_WHEEL);

                let ctx = Box::new(HookContext {
                    tag,
                    tap_port: std::ptr::null_mut(),
                    moves: Mutex::new(MoveAccumulator::default()),
                    cb,
                });
                let ctx_ptr = Box::into_raw(ctx);
                let tap = CGEventTapCreate(
                    K_CG_HID_EVENT_TAP,
                    K_CG_HEAD_INSERT_EVENT_TAP,
                    K_CG_EVENT_TAP_OPTION_LISTEN_ONLY,
                    mask,
                    event_tap_callback,
                    ctx_ptr as *mut c_void,
                );
                if tap.is_null() {
                    drop(Box::from_raw(ctx_ptr));
                    let _ = tx.send(false);
                    return;
                }
                (*ctx_ptr).tap_port = tap;
                let source = CFMachPortCreateRunLoopSource(std::ptr::null(), tap, 0);
                let rl = CFRunLoopGetCurrent();
                CFRunLoopAddSource(rl, source, kCFRunLoopCommonModes);
                CGEventTapEnable(tap, true);
                active.store(true, Ordering::Relaxed);
                let _ = tx.send(true);
                CFRunLoopRun();
                active.store(false, Ordering::Relaxed);
                CFRelease(source);
                CFRelease(tap);
                drop(Box::from_raw(ctx_ptr));
            })
            .ok();

        rx.recv_timeout(std::time::Duration::from_secs(2))
            .unwrap_or(false)
    }

    fn start_capture(
        &self,
        fps: u32,
        max_edge: u32,
        exclude_pids: &[i32],
        exclude_wids: &[u32],
        cb: FrameCallback,
    ) -> Result<(), BackendError> {
        self.stop_capture();
        if !unsafe { osd_macos_has_screen_permission() } {
            return Err(BackendError::new(
                "BACKEND_ERROR",
                "macOS Screen Recording permission is not granted (grant in System Settings -> Privacy & Security -> Screen Recording)",
            ));
        }
        let cb_raw = Box::into_raw(Box::new(cb));
        let pid_ptr = if exclude_pids.is_empty() {
            std::ptr::null()
        } else {
            exclude_pids.as_ptr()
        };
        let wid_ptr = if exclude_wids.is_empty() {
            std::ptr::null()
        } else {
            exclude_wids.as_ptr()
        };
        let handle = unsafe {
            osd_macos_capture_start(
                fps,
                max_edge,
                pid_ptr,
                exclude_pids.len(),
                wid_ptr,
                exclude_wids.len(),
                capture_trampoline,
                cb_raw as *mut c_void,
            )
        };
        if handle.is_null() {
            unsafe { drop(Box::from_raw(cb_raw)) };
            return Err(BackendError::new(
                "BACKEND_ERROR",
                "failed to start ScreenCaptureKit stream",
            ));
        }
        if let Ok(mut guard) = self.capture.lock() {
            *guard = Some(CaptureHolder { handle, cb_raw });
        }
        Ok(())
    }

    fn stop_capture(&self) {
        if let Ok(mut guard) = self.capture.lock() {
            if let Some(holder) = guard.take() {
                unsafe {
                    osd_macos_capture_stop(holder.handle);
                    drop(Box::from_raw(holder.cb_raw));
                }
            }
        }
    }

    fn move_to(&self, x: f64, y: f64) -> Result<(), BackendError> {
        let p = CGPoint { x, y };
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateMouseEvent(src, K_CG_EVENT_MOUSE_MOVED, p, 0) };
            self.post_tagged(ev)
        })?;
        self.remember(p);
        Ok(())
    }

    fn move_by(&self, dx: f64, dy: f64) -> Result<(), BackendError> {
        let cur = self.current_point(None);
        let next = CGPoint {
            x: cur.x + dx,
            y: cur.y + dy,
        };
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateMouseEvent(src, K_CG_EVENT_MOUSE_MOVED, next, 0) };
            if !ev.is_null() {
                unsafe {
                    CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_DELTA_X, dx.round() as i64);
                    CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_DELTA_Y, dy.round() as i64);
                }
            }
            self.post_tagged(ev)
        })?;
        self.remember(next);
        Ok(())
    }

    fn mouse_down(
        &self,
        button: MouseButton,
        pos: Option<(f64, f64)>,
        click_state: u32,
    ) -> Result<(), BackendError> {
        let (down_ty, _, _, cg_btn) = button_specs(button);
        let p = self.current_point(pos);
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateMouseEvent(src, down_ty, p, cg_btn) };
            if !ev.is_null() {
                unsafe {
                    CGEventSetIntegerValueField(
                        ev,
                        K_CG_MOUSE_EVENT_CLICK_STATE,
                        click_state as i64,
                    );
                }
            }
            self.post_tagged(ev)
        })?;
        self.remember(p);
        Ok(())
    }

    fn mouse_up(
        &self,
        button: MouseButton,
        pos: Option<(f64, f64)>,
        click_state: u32,
    ) -> Result<(), BackendError> {
        let (_, up_ty, _, cg_btn) = button_specs(button);
        let p = self.current_point(pos);
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateMouseEvent(src, up_ty, p, cg_btn) };
            if !ev.is_null() {
                unsafe {
                    CGEventSetIntegerValueField(
                        ev,
                        K_CG_MOUSE_EVENT_CLICK_STATE,
                        click_state as i64,
                    );
                }
            }
            self.post_tagged(ev)
        })?;
        self.remember(p);
        Ok(())
    }

    fn mouse_drag(&self, button: MouseButton, x: f64, y: f64) -> Result<(), BackendError> {
        let (_, _, drag_ty, cg_btn) = button_specs(button);
        let cur = self.current_point(None);
        let next = CGPoint { x, y };
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateMouseEvent(src, drag_ty, next, cg_btn) };
            if !ev.is_null() {
                unsafe {
                    CGEventSetIntegerValueField(
                        ev,
                        K_CG_MOUSE_EVENT_DELTA_X,
                        (x - cur.x).round() as i64,
                    );
                    CGEventSetIntegerValueField(
                        ev,
                        K_CG_MOUSE_EVENT_DELTA_Y,
                        (y - cur.y).round() as i64,
                    );
                }
            }
            self.post_tagged(ev)
        })?;
        self.remember(next);
        Ok(())
    }

    fn mouse_drag_by(&self, button: MouseButton, dx: f64, dy: f64) -> Result<(), BackendError> {
        let (_, _, drag_ty, cg_btn) = button_specs(button);
        let cur = self.current_point(None);
        let next = CGPoint {
            x: cur.x + dx,
            y: cur.y + dy,
        };
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateMouseEvent(src, drag_ty, next, cg_btn) };
            if !ev.is_null() {
                unsafe {
                    CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_DELTA_X, dx.round() as i64);
                    CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_DELTA_Y, dy.round() as i64);
                }
            }
            self.post_tagged(ev)
        })?;
        self.remember(next);
        Ok(())
    }

    fn scroll(&self, dx: i32, dy: i32, pos: Option<(f64, f64)>) -> Result<(), BackendError> {
        let p = self.current_point(pos);
        // Protocol contract: scroll deltas are pixels (-dy = down, +dy = up, clamped to +/-2400).
        // kCGHIDEventTap applies macOS Natural Scrolling inversion to synthetic wheel events;
        // negate when enabled so the protocol direction is identical regardless of user setting.
        let sign = if self.natural_scroll { -1 } else { 1 };
        let cx = dx.clamp(-2400, 2400) * sign;
        let cy = dy.clamp(-2400, 2400) * sign;
        self.with_source(|src| {
            let ev = unsafe {
                CGEventCreateScrollWheelEvent2(src, K_CG_SCROLL_EVENT_UNIT_PIXEL, 2, cy, cx, 0)
            };
            if !ev.is_null() {
                unsafe { CGEventSetLocation(ev, p) };
            }
            self.post_tagged(ev)
        })
    }

    fn key_down(&self, code: &str) -> Result<(), BackendError> {
        let vk = to_macos_vk(code).ok_or_else(|| {
            BackendError::new("INVALID_PARAMS", format!("unmapped macOS key: {code}"))
        })?;
        let mf = modifier_device_bit(code);
        if mf != 0 {
            self.mod_flags.fetch_or(mf, Ordering::Relaxed);
        }
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateKeyboardEvent(src, vk, true) };
            self.post_tagged(ev)
        })
    }

    fn key_up(&self, code: &str) -> Result<(), BackendError> {
        let vk = to_macos_vk(code).ok_or_else(|| {
            BackendError::new("INVALID_PARAMS", format!("unmapped macOS key: {code}"))
        })?;
        let mf = modifier_device_bit(code);
        if mf != 0 {
            self.mod_flags.fetch_and(!mf, Ordering::Relaxed);
        }
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateKeyboardEvent(src, vk, false) };
            self.post_tagged(ev)
        })
    }

    fn type_text(&self, text: &str) -> Result<(), BackendError> {
        // Post one Unicode scalar at a time with cleared modifier flags and a brief pause;
        // Spotlight and Electron inputs frequently drop or truncate multi-character CJK chunks.
        let total = text.chars().count();
        let mut buf = [0u16; 2];
        for (idx, ch) in text.chars().enumerate() {
            let encoded = ch.encode_utf16(&mut buf);
            self.with_source(|src| {
                for down in [true, false] {
                    let ev = unsafe { CGEventCreateKeyboardEvent(src, 0, down) };
                    if !ev.is_null() {
                        unsafe {
                            CGEventKeyboardSetUnicodeString(ev, encoded.len(), encoded.as_ptr());
                        }
                    }
                    self.post_tagged_with_flags(ev, 0)?;
                }
                Ok(())
            })?;
            if idx + 1 < total {
                thread::sleep(std::time::Duration::from_millis(4));
            }
        }
        Ok(())
    }
}
