use std::sync::Mutex;

use serde_json::json;

use crate::platform::{BackendError, PlatformBackend};
use crate::protocol::MouseButton;

/// Offline backend that records calls instead of injecting OS events.
pub struct StubBackend {
    tag: u64,
    emit_stderr: bool,
    log: Mutex<Vec<String>>,
}

impl StubBackend {
    pub fn new(tag: u64, emit_stderr: bool) -> Self {
        Self {
            tag,
            emit_stderr,
            log: Mutex::new(Vec::new()),
        }
    }

    fn record(&self, entry: String) {
        if self.emit_stderr {
            eprintln!("[stub] {entry}");
        }
        if let Ok(mut guard) = self.log.lock() {
            guard.push(entry);
        }
    }
}

impl PlatformBackend for StubBackend {
    fn name(&self) -> &'static str {
        "stub"
    }

    fn event_tag(&self) -> u64 {
        self.tag
    }

    fn capabilities(&self) -> serde_json::Value {
        json!({
            "injection": false,
            "capture": false,
            "input_hook": false,
            "stub": true
        })
    }

    fn move_to(&self, x: f64, y: f64) -> Result<(), BackendError> {
        self.record(format!("move_to:{x},{y}"));
        Ok(())
    }

    fn move_by(&self, dx: f64, dy: f64) -> Result<(), BackendError> {
        self.record(format!("move_by:{dx},{dy}"));
        Ok(())
    }

    fn mouse_down(
        &self,
        button: MouseButton,
        pos: Option<(f64, f64)>,
        click_state: u32,
    ) -> Result<(), BackendError> {
        self.record(format!("mouse_down:{}:{:?}:c{click_state}", button.as_str(), pos));
        Ok(())
    }

    fn mouse_up(
        &self,
        button: MouseButton,
        pos: Option<(f64, f64)>,
        click_state: u32,
    ) -> Result<(), BackendError> {
        self.record(format!("mouse_up:{}:{:?}:c{click_state}", button.as_str(), pos));
        Ok(())
    }

    fn mouse_drag(&self, button: MouseButton, x: f64, y: f64) -> Result<(), BackendError> {
        self.record(format!("mouse_drag:{}:{x},{y}", button.as_str()));
        Ok(())
    }

    fn mouse_drag_by(&self, button: MouseButton, dx: f64, dy: f64) -> Result<(), BackendError> {
        self.record(format!("mouse_drag_by:{}:{dx},{dy}", button.as_str()));
        Ok(())
    }

    fn scroll(&self, dx: i32, dy: i32, pos: Option<(f64, f64)>) -> Result<(), BackendError> {
        self.record(format!("scroll:{dx},{dy}:{:?}", pos));
        Ok(())
    }

    fn key_down(&self, code: &str) -> Result<(), BackendError> {
        self.record(format!("key_down:{code}"));
        Ok(())
    }

    fn key_up(&self, code: &str) -> Result<(), BackendError> {
        self.record(format!("key_up:{code}"));
        Ok(())
    }

    fn type_text(&self, text: &str) -> Result<(), BackendError> {
        self.record(format!("type_text:{text}"));
        Ok(())
    }
}
