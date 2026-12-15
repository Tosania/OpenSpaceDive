use std::io::Write;
use std::process::{Command, Stdio};
use std::thread;
use std::time::Duration;

use serde_json::Value;

#[test]
fn watchdog_expires_held_key_and_watch_until_fires_preauthorized_action() {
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
        // Hold KeyW with 100 ms TTL, sleep 220 ms so watchdog expires it.
        writeln!(
            stdin,
            r#"{{"id":1,"method":"act","params":{{"epoch":1,"action":{{"kind":"key_down","code":"KeyW","ttl_ms":100}}}}}}"#
        )
        .unwrap();
        // Register watch_until waiting for 2 consecutive red frames, then press Space.
        writeln!(
            stdin,
            r#"{{"id":2,"method":"watch_add","params":{{"watch_id":"stellaris_popup","epoch":1,"roi":{{"x":0,"y":0,"w":8,"h":8}},"predicate":{{"kind":"mean_color","r":[200,255],"g":[0,30],"b":[0,30],"consecutive_frames":2}},"ttl_ms":5000,"on_hit":{{"kind":"key_tap","code":"Space","hold_ms":0}}}}}}"#
        )
        .unwrap();
        // Inject 1st red frame (streak 1/2), 2nd red frame (streak 2/2 -> fires Space!), 3rd (already removed).
        for id in 3..=5 {
            writeln!(
                stdin,
                r#"{{"id":{id},"method":"test_inject_frame","params":{{"width":16,"height":16,"is_bgra":false,"rgba_fill":[240,10,10,255]}}}}"#
            )
            .unwrap();
        }
        stdin.flush().unwrap();
        thread::sleep(Duration::from_millis(220));
        writeln!(stdin, r#"{{"id":6,"method":"shutdown","params":{{}}}}"#).unwrap();
        stdin.flush().unwrap();
    }

    let output = child.wait_with_output().expect("wait driver");
    assert!(output.status.success());

    let stdout = String::from_utf8_lossy(&output.stdout);
    let msgs: Vec<Value> = stdout
        .lines()
        .filter(|l| !l.trim().is_empty())
        .map(|l| serde_json::from_str(l).expect("valid json"))
        .collect();

    let expired = msgs
        .iter()
        .find(|m| m["type"] == "event" && m["event"] == "hold_expired")
        .expect("hold_expired missing");
    assert_eq!(expired["data"]["item"], "key:KeyW");

    let hits: Vec<&Value> = msgs
        .iter()
        .filter(|m| m["type"] == "event" && m["event"] == "watch_hit")
        .collect();
    assert_eq!(hits.len(), 1, "watch_until must be one-shot");
    assert_eq!(hits[0]["data"]["watch_id"], "stellaris_popup");
    assert_eq!(hits[0]["data"]["executed"], true);

    let frames: Vec<&Value> = msgs
        .iter()
        .filter(|m| m["type"] == "event" && m["event"] == "frame_ready")
        .collect();
    assert_eq!(
        frames.len(),
        1,
        "identical consecutive red frames within heartbeat must be skipped by FrameGate"
    );

    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("key_up:KeyW"));
    assert!(stderr.contains("key_down:Space"));
    assert!(stderr.contains("key_up:Space"));
}
