use std::io::Write;
use std::process::{Command, Stdio};

use serde_json::Value;

#[test]
fn releases_all_held_inputs_on_stdin_eof_and_blocks_stale_writes() {
    let bin = env!("CARGO_BIN_EXE_openspacedive-driver");
    let mut child = Command::new(bin)
        .args(["--stub", "--emit-stub-log"])
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("spawn driver");

    {
        let mut stdin = child.stdin.take().unwrap();
        let reqs = [
            r#"{"id":1,"method":"hello","params":{}}"#,
            r#"{"id":2,"method":"set_epoch","params":{"epoch":3}}"#,
            r#"{"id":3,"method":"act","params":{"epoch":2,"action":{"kind":"key_down","code":"KeyQ","ttl_ms":2000}}}"#,
            r#"{"id":4,"method":"act","params":{"epoch":3,"action":{"kind":"key_down","code":"KeyW","ttl_ms":10000}}}"#,
            r#"{"id":5,"method":"act","params":{"epoch":3,"action":{"kind":"mouse_down","button":"left","ttl_ms":10000}}}"#,
            r#"{"id":6,"method":"gate_pause","params":{"reason":"user_speech"}}"#,
            r#"{"id":7,"method":"act","params":{"epoch":3,"action":{"kind":"key_tap","code":"KeyE","hold_ms":0}}}"#,
        ];
        for r in reqs {
            writeln!(stdin, "{r}").unwrap();
        }
        stdin.flush().unwrap();
        // Dropping stdin simulates Electron crashing / closing the pipe.
    }

    let output = child.wait_with_output().expect("wait driver");
    assert!(output.status.success(), "driver exited non-zero");

    let stdout = String::from_utf8_lossy(&output.stdout);
    let msgs: Vec<Value> = stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid json line"))
        .collect();

    // id 3 stale epoch rejected
    let r3 = msgs.iter().find(|m| m["id"] == 3).unwrap();
    assert_eq!(r3["ok"], false);
    assert_eq!(r3["error"]["code"], "STALE_EPOCH");

    // id 7 blocked by soft pause
    let r7 = msgs.iter().find(|m| m["id"] == 7).unwrap();
    assert_eq!(r7["ok"], false);
    assert_eq!(r7["error"]["code"], "GATE_PAUSED");

    // released_all emitted on stdin EOF with mouse:left before key:KeyW
    let rel = msgs
        .iter()
        .find(|m| m["type"] == "event" && m["event"] == "released_all")
        .expect("released_all event missing");
    assert_eq!(rel["data"]["reason"], "stdin_eof");
    assert_eq!(
        rel["data"]["items"],
        serde_json::json!(["mouse:left", "key:KeyW"])
    );

    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(!stderr.contains("KeyQ"), "stale KeyQ must never reach backend");
    assert!(!stderr.contains("KeyE"), "paused KeyE must never reach backend");
    assert!(stderr.contains("mouse_up:left"), "mouse_up must be posted on EOF");
    assert!(stderr.contains("key_up:KeyW"), "key_up must be posted on EOF");
}
