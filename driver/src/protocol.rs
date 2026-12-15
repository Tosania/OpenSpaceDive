use serde::{Deserialize, Serialize};
use serde_json::Value;

pub const PROTOCOL_VERSION: u32 = 1;
pub const DEFAULT_HOLD_MS: u64 = 50;
pub const DEFAULT_HOLD_TTL_MS: u64 = 2_000;
pub const MAX_HOLD_TTL_MS: u64 = 30_000;

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum MouseButton {
    Left,
    Right,
    Middle,
}

impl MouseButton {
    pub fn as_str(self) -> &'static str {
        match self {
            MouseButton::Left => "left",
            MouseButton::Right => "right",
            MouseButton::Middle => "middle",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct Rect {
    pub x: u32,
    pub y: u32,
    pub w: u32,
    pub h: u32,
}

#[derive(Debug, Clone, Deserialize)]
pub struct DriverRequest {
    pub id: u64,
    pub method: String,
    #[serde(default)]
    pub params: Value,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum DriverAction {
    MoveTo {
        x: f64,
        y: f64,
    },
    MoveBy {
        dx: f64,
        dy: f64,
    },
    Click {
        x: Option<f64>,
        y: Option<f64>,
        button: MouseButton,
        count: Option<u32>,
        hold_ms: Option<u64>,
    },
    DragTo {
        x1: f64,
        y1: f64,
        x2: f64,
        y2: f64,
        button: Option<MouseButton>,
        steps: Option<u32>,
        step_ms: Option<u64>,
    },
    DragBy {
        dx: f64,
        dy: f64,
        button: Option<MouseButton>,
    },
    Scroll {
        dx: i32,
        dy: i32,
        x: Option<f64>,
        y: Option<f64>,
    },
    MouseDown {
        button: MouseButton,
        x: Option<f64>,
        y: Option<f64>,
        ttl_ms: Option<u64>,
    },
    MouseUp {
        button: MouseButton,
        x: Option<f64>,
        y: Option<f64>,
    },
    KeyTap {
        code: String,
        hold_ms: Option<u64>,
    },
    KeyChord {
        codes: Vec<String>,
        hold_ms: Option<u64>,
    },
    KeyDown {
        code: String,
        ttl_ms: Option<u64>,
    },
    KeyUp {
        code: String,
    },
    TypeText {
        text: String,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum WatchPredicate {
    FrameDiff {
        threshold: f32,
        consecutive_frames: Option<u32>,
    },
    MeanColor {
        r: [u8; 2],
        g: [u8; 2],
        b: [u8; 2],
        consecutive_frames: Option<u32>,
    },
}

#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(untagged)]
pub enum WatchOnHit {
    Wake(String),
    Action(DriverAction),
}

#[derive(Debug, Clone, Deserialize)]
pub struct WatchAddParams {
    pub watch_id: String,
    pub epoch: u64,
    pub roi: Rect,
    pub predicate: WatchPredicate,
    pub ttl_ms: u64,
    pub on_hit: Option<WatchOnHit>,
}

#[derive(Debug, Clone, Serialize)]
pub struct DriverError {
    pub code: &'static str,
    pub message: String,
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename = "response")]
pub struct DriverResponse {
    pub id: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub result: Option<Value>,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<DriverError>,
}

impl DriverResponse {
    pub fn ok(id: u64, result: Value) -> Self {
        Self {
            id,
            ok: true,
            result: Some(result),
            error: None,
        }
    }

    pub fn err(id: u64, code: &'static str, message: impl Into<String>) -> Self {
        Self {
            id,
            ok: false,
            result: None,
            error: Some(DriverError {
                code,
                message: message.into(),
            }),
        }
    }
}

#[derive(Debug, Clone, Serialize)]
#[serde(tag = "type", rename = "event")]
pub struct DriverEvent {
    pub event: &'static str,
    pub ts_ms: u64,
    pub data: Value,
}
