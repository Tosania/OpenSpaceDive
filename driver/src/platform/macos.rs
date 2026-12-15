//! macOS system-level HID injection using CoreGraphics (`kCGHIDEventTap`).
//! Global listen-only `CGEventTap` hook and `SCStream` capture are tracked in Day 1-2 tasks.

use std::ffi::c_void;
use std::sync::Mutex;

use serde_json::json;

use crate::keymap::to_macos_vk;
use crate::platform::{BackendError, PlatformBackend};
use crate::protocol::MouseButton;

type CGEventRef = *mut c_void;
type CGEventSourceRef = *mut c_void;

#[repr(C)]
#[derive(Clone, Copy, Debug)]
struct CGPoint {
    x: f64,
    y: f64,
}

const K_CG_HID_EVENT_TAP: u32 = 0;
const K_CG_EVENT_SOURCE_STATE_PRIVATE: i32 = -1;
const K_CG_SCROLL_EVENT_UNIT_LINE: u32 = 1;

const K_CG_MOUSE_EVENT_CLICK_STATE: u32 = 1;
const K_CG_MOUSE_EVENT_DELTA_X: u32 = 4;
const K_CG_MOUSE_EVENT_DELTA_Y: u32 = 5;
const K_CG_EVENT_SOURCE_USER_DATA: u32 = 42;

const K_CG_EVENT_LEFT_MOUSE_DOWN: u32 = 1;
const K_CG_EVENT_LEFT_MOUSE_UP: u32 = 2;
const K_CG_EVENT_RIGHT_MOUSE_DOWN: u32 = 3;
const K_CG_EVENT_RIGHT_MOUSE_UP: u32 = 4;
const K_CG_EVENT_MOUSE_MOVED: u32 = 5;
const K_CG_EVENT_LEFT_MOUSE_DRAGGED: u32 = 6;
const K_CG_EVENT_RIGHT_MOUSE_DRAGGED: u32 = 7;
const K_CG_EVENT_OTHER_MOUSE_DOWN: u32 = 25;
const K_CG_EVENT_OTHER_MOUSE_UP: u32 = 26;
const K_CG_EVENT_OTHER_MOUSE_DRAGGED: u32 = 27;

#[link(name = "CoreGraphics", kind = "framework")]
extern "C" {
    fn CGPreflightPostEventAccess() -> bool;
    fn CGEventSourceCreate(state_id: i32) -> CGEventSourceRef;
    fn CGEventSourceSetUserData(source: CGEventSourceRef, user_data: i64);
    fn CGEventSourceSetLocalEventsSuppressionInterval(source: CGEventSourceRef, seconds: f64);
    fn CGEventCreate(source: CGEventSourceRef) -> CGEventRef;
    fn CGEventGetLocation(event: CGEventRef) -> CGPoint;
    fn CGEventSetLocation(event: CGEventRef, location: CGPoint);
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
    fn CGEventSetIntegerValueField(event: CGEventRef, field: u32, value: i64);
    fn CGEventPost(tap: u32, event: CGEventRef);
}

#[link(name = "CoreFoundation", kind = "framework")]
extern "C" {
    fn CFRelease(cf: *const c_void);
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

pub struct MacosBackend {
    tag: u64,
    last_point: Mutex<Option<CGPoint>>,
}

impl MacosBackend {
    pub fn new(tag: u64) -> Self {
        Self {
            tag,
            last_point: Mutex::new(None),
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
        if ev.is_null() {
            return Err(BackendError::new("BACKEND_ERROR", "failed to create CGEvent"));
        }
        unsafe {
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

impl PlatformBackend for MacosBackend {
    fn name(&self) -> &'static str {
        "macos-cgevent"
    }

    fn event_tag(&self) -> u64 {
        self.tag
    }

    fn capabilities(&self) -> serde_json::Value {
        let can_post = unsafe { CGPreflightPostEventAccess() };
        json!({
            "injection": can_post,
            "accessibility_granted": can_post,
            "capture": false,
            "input_hook": false,
            "stub": false
        })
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
                    CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_CLICK_STATE, click_state as i64);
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
                    CGEventSetIntegerValueField(ev, K_CG_MOUSE_EVENT_CLICK_STATE, click_state as i64);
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
        self.with_source(|src| {
            let ev = unsafe {
                CGEventCreateScrollWheelEvent2(src, K_CG_SCROLL_EVENT_UNIT_LINE, 2, dy, dx, 0)
            };
            if !ev.is_null() {
                unsafe { CGEventSetLocation(ev, p) };
            }
            self.post_tagged(ev)
        })
    }

    fn key_down(&self, code: &str) -> Result<(), BackendError> {
        let vk = to_macos_vk(code)
            .ok_or_else(|| BackendError::new("INVALID_PARAMS", format!("unmapped macOS key: {code}")))?;
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateKeyboardEvent(src, vk, true) };
            self.post_tagged(ev)
        })
    }

    fn key_up(&self, code: &str) -> Result<(), BackendError> {
        let vk = to_macos_vk(code)
            .ok_or_else(|| BackendError::new("INVALID_PARAMS", format!("unmapped macOS key: {code}")))?;
        self.with_source(|src| {
            let ev = unsafe { CGEventCreateKeyboardEvent(src, vk, false) };
            self.post_tagged(ev)
        })
    }

    fn type_text(&self, text: &str) -> Result<(), BackendError> {
        let utf16: Vec<u16> = text.encode_utf16().collect();
        for chunk in utf16.chunks(20) {
            self.with_source(|src| {
                for down in [true, false] {
                    let ev = unsafe { CGEventCreateKeyboardEvent(src, 0, down) };
                    if !ev.is_null() {
                        unsafe {
                            CGEventKeyboardSetUnicodeString(ev, chunk.len(), chunk.as_ptr());
                        }
                    }
                    self.post_tagged(ev)?;
                }
                Ok(())
            })?;
        }
        Ok(())
    }
}
