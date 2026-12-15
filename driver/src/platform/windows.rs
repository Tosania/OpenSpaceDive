//! Windows platform backend scaffold.
//! Shared W3C -> Set-1 scan codes (including E0 extended flags) live in `crate::keymap`.
//! Real `SendInput` + WGC + `WH_*_LL` + UIPI foreground integrity checks + Per-Monitor DPI v2
//! will be filled in on a Windows test machine during the Windows milestone.

use serde_json::json;

use crate::keymap::to_windows_scancode;
use crate::platform::{BackendError, PlatformBackend};
use crate::protocol::MouseButton;

pub struct WindowsBackend {
    tag: u64,
}

impl WindowsBackend {
    pub fn new(tag: u64) -> Self {
        Self { tag }
    }

    fn unsupported() -> BackendError {
        BackendError::new(
            "UNSUPPORTED",
            "Windows native SendInput/WGC backend is not implemented yet; run with --stub for contract tests",
        )
    }
}

impl PlatformBackend for WindowsBackend {
    fn name(&self) -> &'static str {
        "windows-scaffold"
    }

    fn event_tag(&self) -> u64 {
        self.tag
    }

    fn capabilities(&self) -> serde_json::Value {
        json!({
            "injection": false,
            "capture": false,
            "input_hook": false,
            "stub": false
        })
    }

    fn move_to(&self, _x: f64, _y: f64) -> Result<(), BackendError> {
        Err(Self::unsupported())
    }

    fn move_by(&self, _dx: f64, _dy: f64) -> Result<(), BackendError> {
        Err(Self::unsupported())
    }

    fn mouse_down(
        &self,
        _button: MouseButton,
        _pos: Option<(f64, f64)>,
        _click_state: u32,
    ) -> Result<(), BackendError> {
        Err(Self::unsupported())
    }

    fn mouse_up(
        &self,
        _button: MouseButton,
        _pos: Option<(f64, f64)>,
        _click_state: u32,
    ) -> Result<(), BackendError> {
        Err(Self::unsupported())
    }

    fn mouse_drag(&self, _button: MouseButton, _x: f64, _y: f64) -> Result<(), BackendError> {
        Err(Self::unsupported())
    }

    fn mouse_drag_by(&self, _button: MouseButton, _dx: f64, _dy: f64) -> Result<(), BackendError> {
        Err(Self::unsupported())
    }

    fn scroll(&self, _dx: i32, _dy: i32, _pos: Option<(f64, f64)>) -> Result<(), BackendError> {
        Err(Self::unsupported())
    }

    fn key_down(&self, code: &str) -> Result<(), BackendError> {
        if to_windows_scancode(code).is_none() {
            return Err(BackendError::new(
                "INVALID_PARAMS",
                format!("unmapped Windows key: {code}"),
            ));
        }
        Err(Self::unsupported())
    }

    fn key_up(&self, code: &str) -> Result<(), BackendError> {
        if to_windows_scancode(code).is_none() {
            return Err(BackendError::new(
                "INVALID_PARAMS",
                format!("unmapped Windows key: {code}"),
            ));
        }
        Err(Self::unsupported())
    }

    fn type_text(&self, _text: &str) -> Result<(), BackendError> {
        Err(Self::unsupported())
    }
}
