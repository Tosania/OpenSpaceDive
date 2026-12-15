use std::collections::hash_map::RandomState;
use std::hash::{BuildHasher, Hasher};
use std::time::{SystemTime, UNIX_EPOCH};

use crate::protocol::MouseButton;

#[cfg(target_os = "macos")]
pub mod macos;
pub mod stub;
#[cfg(target_os = "windows")]
pub mod windows;

#[derive(Debug, Clone)]
pub struct BackendError {
    pub code: &'static str,
    pub message: String,
}

impl BackendError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

pub trait PlatformBackend: Send + Sync {
    fn name(&self) -> &'static str;
    fn event_tag(&self) -> u64;
    fn capabilities(&self) -> serde_json::Value;

    fn check_foreground_writable(&self) -> Result<(), BackendError> {
        Ok(())
    }

    fn move_to(&self, x: f64, y: f64) -> Result<(), BackendError>;
    fn move_by(&self, dx: f64, dy: f64) -> Result<(), BackendError>;
    fn mouse_down(
        &self,
        button: MouseButton,
        pos: Option<(f64, f64)>,
        click_state: u32,
    ) -> Result<(), BackendError>;
    fn mouse_up(
        &self,
        button: MouseButton,
        pos: Option<(f64, f64)>,
        click_state: u32,
    ) -> Result<(), BackendError>;
    fn mouse_drag(&self, button: MouseButton, x: f64, y: f64) -> Result<(), BackendError>;
    fn mouse_drag_by(&self, button: MouseButton, dx: f64, dy: f64) -> Result<(), BackendError>;
    fn scroll(&self, dx: i32, dy: i32, pos: Option<(f64, f64)>) -> Result<(), BackendError>;
    fn key_down(&self, code: &str) -> Result<(), BackendError>;
    fn key_up(&self, code: &str) -> Result<(), BackendError>;
    fn type_text(&self, text: &str) -> Result<(), BackendError>;
}

/// Generates a non-zero per-process 64-bit tag used to distinguish synthetic events from real user input.
pub fn generate_event_tag() -> u64 {
    let state = RandomState::new();
    let mut h = state.build_hasher();
    h.write_u32(std::process::id());
    if let Ok(dur) = SystemTime::now().duration_since(UNIX_EPOCH) {
        h.write_u128(dur.as_nanos());
    }
    let val = h.finish();
    if val == 0 {
        0x4F53_4454_4147_0001
    } else {
        val
    }
}
