mod gate;
mod held;
mod keymap;
mod platform;
mod protocol;
#[allow(dead_code)]
mod shm;
#[allow(dead_code)]
mod watch;

use std::io::{self, BufRead, Write};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex};
use std::thread;
use std::time::{Duration, Instant};

use serde::Deserialize;
use serde_json::{json, Value};

use crate::gate::WriteGate;
use crate::held::{HeldInputs, HeldItem};
use crate::keymap::is_valid_code;
use crate::platform::stub::StubBackend;
use crate::platform::{generate_event_tag, BackendError, PlatformBackend};
use crate::protocol::{
    DriverAction, DriverEvent, DriverRequest, DriverResponse, MouseButton, WatchAddParams,
    DEFAULT_HOLD_MS, PROTOCOL_VERSION,
};
use crate::watch::WatchRegistry;

struct DriverState {
    gate: WriteGate,
    held: HeldInputs,
    watches: WatchRegistry,
}

struct Shared {
    state: Mutex<DriverState>,
    backend: Arc<dyn PlatformBackend>,
    stdout: Mutex<io::Stdout>,
    started: Instant,
    running: AtomicBool,
}

impl Shared {
    fn now_ms(&self) -> u64 {
        self.started.elapsed().as_millis() as u64
    }

    fn write_json_line<T: serde::Serialize>(&self, value: &T) {
        if let Ok(line) = serde_json::to_string(value) {
            if let Ok(mut out) = self.stdout.lock() {
                let _ = out.write_all(line.as_bytes());
                let _ = out.write_all(b"\n");
                let _ = out.flush();
            }
        }
    }

    fn emit(&self, event: &'static str, data: Value) {
        self.write_json_line(&DriverEvent {
            event,
            ts_ms: self.now_ms(),
            data,
        });
    }

    fn release_item(&self, item: &HeldItem) {
        match item {
            HeldItem::Key(code) => {
                let _ = self.backend.key_up(code);
            }
            HeldItem::Mouse(btn) => {
                let _ = self.backend.mouse_up(*btn, None, 1);
            }
        }
    }

    fn release_all(&self, reason: &str) -> Vec<String> {
        let items = {
            let mut st = self.state.lock().unwrap_or_else(|e| e.into_inner());
            st.held.take_all_reverse()
        };
        let mut labels = Vec::with_capacity(items.len());
        for item in &items {
            self.release_item(item);
            labels.push(item.label());
        }
        if !labels.is_empty() {
            self.emit("released_all", json!({ "reason": reason, "items": labels }));
        }
        labels
    }
}

#[derive(Deserialize)]
struct EpochParams {
    epoch: u64,
}

#[derive(Deserialize)]
struct ReasonParams {
    #[serde(default)]
    reason: String,
}

#[derive(Deserialize)]
struct ActParams {
    epoch: u64,
    action: DriverAction,
}

#[derive(Deserialize)]
struct RenewHoldParams {
    code: Option<String>,
    button: Option<MouseButton>,
    ttl_ms: u64,
}

#[derive(Deserialize)]
struct WatchCancelParams {
    watch_id: String,
}

fn build_backend(use_stub: bool, emit_stub_log: bool) -> Arc<dyn PlatformBackend> {
    let tag = generate_event_tag();
    if use_stub {
        return Arc::new(StubBackend::new(tag, emit_stub_log));
    }
    #[cfg(target_os = "macos")]
    {
        Arc::new(platform::macos::MacosBackend::new(tag))
    }
    #[cfg(target_os = "windows")]
    {
        return Arc::new(platform::windows::WindowsBackend::new(tag));
    }
    #[cfg(not(any(target_os = "macos", target_os = "windows")))]
    {
        Arc::new(StubBackend::new(tag, emit_stub_log))
    }
}

fn check_gate_and_foreground(shared: &Shared, epoch: u64) -> Result<(), BackendError> {
    {
        let st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
        if let Err((code, msg)) = st.gate.check_write(epoch) {
            return Err(BackendError::new(code, msg));
        }
    }
    shared.backend.check_foreground_writable()
}

fn execute_action(shared: &Shared, epoch: u64, action: DriverAction) -> Result<Value, BackendError> {
    check_gate_and_foreground(shared, epoch)?;
    let now = Instant::now();
    match action {
        DriverAction::MoveTo { x, y } => shared.backend.move_to(x, y)?,
        DriverAction::MoveBy { dx, dy } => shared.backend.move_by(dx, dy)?,
        DriverAction::Click {
            x,
            y,
            button,
            count,
            hold_ms,
        } => {
            let pos = x.zip(y);
            if let Some((px, py)) = pos {
                shared.backend.move_to(px, py)?;
            }
            let repeats = count.unwrap_or(1).clamp(1, 5);
            let hold = Duration::from_millis(hold_ms.unwrap_or(DEFAULT_HOLD_MS).min(5_000));
            for n in 1..=repeats {
                check_gate_and_foreground(shared, epoch)?;
                shared.backend.mouse_down(button, pos, n)?;
                if !hold.is_zero() {
                    thread::sleep(hold);
                }
                shared.backend.mouse_up(button, pos, n)?;
                if n < repeats {
                    thread::sleep(Duration::from_millis(30));
                }
            }
        }
        DriverAction::DragTo {
            x1,
            y1,
            x2,
            y2,
            button,
            steps,
            step_ms,
        } => {
            let btn = button.unwrap_or(MouseButton::Left);
            let steps = steps.unwrap_or(8).clamp(1, 120);
            let step_delay = Duration::from_millis(step_ms.unwrap_or(12).min(500));
            shared.backend.move_to(x1, y1)?;
            shared.backend.mouse_down(btn, Some((x1, y1)), 1)?;
            {
                let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                st.held.press(HeldItem::Mouse(btn), None, now);
            }
            thread::sleep(Duration::from_millis(DEFAULT_HOLD_MS));
            for i in 1..=steps {
                if let Err(err) = check_gate_and_foreground(shared, epoch) {
                    shared.release_all("drag_interrupted");
                    return Err(err);
                }
                let t = i as f64 / steps as f64;
                shared
                    .backend
                    .mouse_drag(btn, x1 + (x2 - x1) * t, y1 + (y2 - y1) * t)?;
                if !step_delay.is_zero() {
                    thread::sleep(step_delay);
                }
            }
            shared.backend.mouse_up(btn, Some((x2, y2)), 1)?;
            {
                let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                st.held.release(&HeldItem::Mouse(btn));
            }
        }
        DriverAction::DragBy { dx, dy, button } => {
            let btn = button.unwrap_or(MouseButton::Left);
            shared.backend.mouse_down(btn, None, 1)?;
            thread::sleep(Duration::from_millis(20));
            shared.backend.mouse_drag_by(btn, dx, dy)?;
            thread::sleep(Duration::from_millis(20));
            shared.backend.mouse_up(btn, None, 1)?;
        }
        DriverAction::Scroll { dx, dy, x, y } => shared.backend.scroll(dx, dy, x.zip(y))?,
        DriverAction::MouseDown {
            button,
            x,
            y,
            ttl_ms,
        } => {
            shared.backend.mouse_down(button, x.zip(y), 1)?;
            let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            st.held.press(HeldItem::Mouse(button), ttl_ms, now);
        }
        DriverAction::MouseUp { button, x, y } => {
            shared.backend.mouse_up(button, x.zip(y), 1)?;
            let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            st.held.release(&HeldItem::Mouse(button));
        }
        DriverAction::KeyTap { code, hold_ms } => {
            if !is_valid_code(&code) {
                return Err(BackendError::new(
                    "INVALID_PARAMS",
                    format!("unknown key code: {code}"),
                ));
            }
            let hold = Duration::from_millis(hold_ms.unwrap_or(DEFAULT_HOLD_MS).min(5_000));
            shared.backend.key_down(&code)?;
            if !hold.is_zero() {
                thread::sleep(hold);
            }
            shared.backend.key_up(&code)?;
        }
        DriverAction::KeyChord { codes, hold_ms } => {
            if codes.is_empty() {
                return Err(BackendError::new("INVALID_PARAMS", "key_chord cannot be empty"));
            }
            for c in &codes {
                if !is_valid_code(c) {
                    return Err(BackendError::new(
                        "INVALID_PARAMS",
                        format!("unknown key code: {c}"),
                    ));
                }
            }
            let hold = Duration::from_millis(hold_ms.unwrap_or(DEFAULT_HOLD_MS).min(5_000));
            let mut pressed: Vec<&str> = Vec::with_capacity(codes.len());
            for c in &codes {
                if let Err(err) = shared.backend.key_down(c) {
                    for rev in pressed.iter().rev() {
                        let _ = shared.backend.key_up(rev);
                    }
                    return Err(err);
                }
                pressed.push(c.as_str());
            }
            if !hold.is_zero() {
                thread::sleep(hold);
            }
            for rev in pressed.iter().rev() {
                let _ = shared.backend.key_up(rev);
            }
        }
        DriverAction::KeyDown { code, ttl_ms } => {
            if !is_valid_code(&code) {
                return Err(BackendError::new(
                    "INVALID_PARAMS",
                    format!("unknown key code: {code}"),
                ));
            }
            shared.backend.key_down(&code)?;
            let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            st.held.press(HeldItem::Key(code), ttl_ms, now);
        }
        DriverAction::KeyUp { code } => {
            if !is_valid_code(&code) {
                return Err(BackendError::new(
                    "INVALID_PARAMS",
                    format!("unknown key code: {code}"),
                ));
            }
            shared.backend.key_up(&code)?;
            let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            st.held.release(&HeldItem::Key(code));
        }
        DriverAction::TypeText { text } => shared.backend.type_text(&text)?,
    }
    Ok(json!({ "executed": true }))
}

fn handle_request(shared: &Shared, req: DriverRequest) -> (DriverResponse, bool) {
    let id = req.id;
    let mut should_exit = false;
    let resp = match req.method.as_str() {
        "hello" => DriverResponse::ok(
            id,
            json!({
                "protocol_version": PROTOCOL_VERSION,
                "backend": shared.backend.name(),
                "event_tag": format!("0x{:016x}", shared.backend.event_tag()),
                "capabilities": shared.backend.capabilities(),
                "pid": std::process::id(),
            }),
        ),
        "set_epoch" => match serde_json::from_value::<EpochParams>(req.params) {
            Ok(p) => {
                let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                let cur = st.gate.set_epoch(p.epoch);
                DriverResponse::ok(id, json!({ "epoch": cur }))
            }
            Err(e) => DriverResponse::err(id, "INVALID_PARAMS", e.to_string()),
        },
        "gate_pause" => {
            let reason = serde_json::from_value::<ReasonParams>(req.params)
                .map(|p| p.reason)
                .unwrap_or_default();
            let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            st.gate.pause();
            DriverResponse::ok(id, json!({ "state": st.gate.state(), "reason": reason }))
        }
        "gate_resume" => {
            let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            match st.gate.resume() {
                Ok(()) => DriverResponse::ok(id, json!({ "state": st.gate.state() })),
                Err((code, msg)) => DriverResponse::err(id, code, msg),
            }
        }
        "yield_clear" => match serde_json::from_value::<EpochParams>(req.params) {
            Ok(p) => {
                let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                match st.gate.clear_yield(p.epoch) {
                    Ok(epoch) => DriverResponse::ok(id, json!({ "epoch": epoch, "state": st.gate.state() })),
                    Err((code, msg)) => DriverResponse::err(id, code, msg),
                }
            }
            Err(e) => DriverResponse::err(id, "INVALID_PARAMS", e.to_string()),
        },
        "emergency_stop" => {
            let reason = serde_json::from_value::<ReasonParams>(req.params)
                .map(|p| p.reason)
                .unwrap_or_else(|_| "requested".into());
            let new_epoch = {
                let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                st.watches.clear_all();
                st.gate.emergency_stop()
            };
            let released = shared.release_all("emergency_stop");
            shared.emit(
                "emergency_stop",
                json!({ "reason": reason, "epoch": new_epoch, "released": released }),
            );
            DriverResponse::ok(id, json!({ "epoch": new_epoch, "released": released }))
        }
        "release_all" => {
            let released = shared.release_all("requested");
            DriverResponse::ok(id, json!({ "released": released }))
        }
        "act" => match serde_json::from_value::<ActParams>(req.params) {
            Ok(p) => match execute_action(shared, p.epoch, p.action) {
                Ok(val) => DriverResponse::ok(id, val),
                Err(err) => DriverResponse::err(id, err.code, err.message),
            },
            Err(e) => DriverResponse::err(id, "INVALID_PARAMS", e.to_string()),
        },
        "renew_hold" => match serde_json::from_value::<RenewHoldParams>(req.params) {
            Ok(p) => {
                let item = match (p.code, p.button) {
                    (Some(c), None) => HeldItem::Key(c),
                    (None, Some(b)) => HeldItem::Mouse(b),
                    _ => {
                        return (
                            DriverResponse::err(
                                id,
                                "INVALID_PARAMS",
                                "provide exactly one of code or button",
                            ),
                            false,
                        );
                    }
                };
                let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                let renewed = st.held.renew(&item, p.ttl_ms, Instant::now());
                DriverResponse::ok(id, json!({ "renewed": renewed }))
            }
            Err(e) => DriverResponse::err(id, "INVALID_PARAMS", e.to_string()),
        },
        "watch_add" => match serde_json::from_value::<WatchAddParams>(req.params) {
            Ok(p) => {
                let wid = p.watch_id.clone();
                let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                st.watches.add(p, Instant::now());
                DriverResponse::ok(id, json!({ "watch_id": wid }))
            }
            Err(e) => DriverResponse::err(id, "INVALID_PARAMS", e.to_string()),
        },
        "watch_cancel" => match serde_json::from_value::<WatchCancelParams>(req.params) {
            Ok(p) => {
                let mut st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
                let removed = st.watches.cancel(&p.watch_id);
                DriverResponse::ok(id, json!({ "removed": removed }))
            }
            Err(e) => DriverResponse::err(id, "INVALID_PARAMS", e.to_string()),
        },
        "held_state" => {
            let st = shared.state.lock().unwrap_or_else(|e| e.into_inner());
            DriverResponse::ok(
                id,
                json!({
                    "epoch": st.gate.epoch(),
                    "state": st.gate.state(),
                    "held": st.held.labels(),
                }),
            )
        }
        "shutdown" => {
            let released = shared.release_all("shutdown");
            should_exit = true;
            DriverResponse::ok(id, json!({ "released": released }))
        }
        other => DriverResponse::err(id, "INVALID_PARAMS", format!("unknown method: {other}")),
    };
    (resp, should_exit)
}

fn main() {
    let args: Vec<String> = std::env::args().collect();
    let use_stub = args.iter().any(|a| a == "--stub");
    let emit_stub_log = args.iter().any(|a| a == "--emit-stub-log");

    let shared = Arc::new(Shared {
        state: Mutex::new(DriverState {
            gate: WriteGate::default(),
            held: HeldInputs::default(),
            watches: WatchRegistry::default(),
        }),
        backend: build_backend(use_stub, emit_stub_log),
        stdout: Mutex::new(io::stdout()),
        started: Instant::now(),
        running: AtomicBool::new(true),
    });

    // Background watchdog releases any held key/button whose TTL expired.
    let wd_shared = Arc::clone(&shared);
    let watchdog = thread::spawn(move || {
        while wd_shared.running.load(Ordering::Relaxed) {
            thread::sleep(Duration::from_millis(25));
            let expired = {
                let mut st = wd_shared.state.lock().unwrap_or_else(|e| e.into_inner());
                st.held.drain_expired(Instant::now())
            };
            for item in expired {
                wd_shared.release_item(&item);
                wd_shared.emit("hold_expired", json!({ "item": item.label() }));
            }
        }
    });

    let stdin = io::stdin();
    for line in stdin.lock().lines() {
        let Ok(line) = line else { break };
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        match serde_json::from_str::<DriverRequest>(trimmed) {
            Ok(req) => {
                let (resp, should_exit) = handle_request(&shared, req);
                shared.write_json_line(&resp);
                if should_exit {
                    break;
                }
            }
            Err(err) => {
                shared.write_json_line(&DriverResponse::err(
                    0,
                    "INVALID_PARAMS",
                    format!("invalid JSON request: {err}"),
                ));
            }
        }
    }

    // Parent disconnected (EOF) or shutdown requested: always release every held input.
    shared.running.store(false, Ordering::Relaxed);
    shared.release_all("stdin_eof");
    let _ = watchdog.join();
}
