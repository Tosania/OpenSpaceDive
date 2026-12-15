import assert from "node:assert/strict";
import test from "node:test";
import {
  ConfirmationGate,
  FrameHistory,
  GuardedDispatcher,
  InputArbiter,
  InterruptionController,
  PROTOCOL_VERSION,
  RecordingDriver,
  SHM_HEADER_BYTES,
  SHM_MAGIC,
  StreamCommandParser,
  normalizeKeyCode,
  parseFrameHeader,
  redactSecrets,
} from "../src/index.js";

test("StreamCommandParser emits completed lines while buffering partial tail", () => {
  const parser = new StreamCommandParser();
  assert.deepEqual(parser.push("click 100 "), []);
  const first = parser.push('200\ntype "hello world"\npress ctrl+');
  assert.equal(first.length, 2);
  assert.equal(first[0]?.ok, true);
  if (first[0]?.ok) {
    assert.deepEqual(first[0].command, {
      kind: "action",
      action: { kind: "click", x: 100, y: 200, button: "left", count: 1, hold_ms: 50 },
      target: { x: 100, y: 200 },
      raw: "click 100 200",
    });
  }
  const rest = parser.push("s\n");
  assert.equal(rest.length, 1);
  if (rest[0]?.ok) {
    assert.deepEqual(rest[0].command, {
      kind: "action",
      action: { kind: "key_chord", codes: ["ControlLeft", "KeyS"], hold_ms: 50 },
      raw: "press ctrl+s",
    });
  }
  assert.equal(normalizeKeyCode("w"), "KeyW");
  assert.equal(normalizeKeyCode("up"), "ArrowUp");
  assert.equal(normalizeKeyCode("KeyW"), "KeyW");
});

test("InputArbiter ignores self events, passes Esc through, and yields on real input >= 12 px", () => {
  const arbiter = new InputArbiter();
  assert.equal(
    arbiter.observe({ kind: "mouse_down", isOurs: true, tsMs: 10, x: 50, y: 50 }, true),
    "ignore",
  );
  // Single or double Esc is NOT emergency_stop (yields normally when agent is active, never kills when idle).
  assert.equal(
    arbiter.observe({ kind: "key_down", isOurs: false, tsMs: 20, code: "Escape" }, false),
    "ignore",
  );
  assert.equal(
    arbiter.observe({ kind: "key_down", isOurs: false, tsMs: 30, code: "Escape" }, false),
    "ignore",
  );
  // Ctrl+Alt+. triggers emergency stop even when idle.
  assert.equal(
    arbiter.observe(
      { kind: "key_down", isOurs: false, tsMs: 40, code: "Period", ctrl: true, alt: true },
      false,
    ),
    "emergency_stop",
  );
  // Small 5 px jitter does not yield; 10 more px inside 150 ms yields.
  assert.equal(
    arbiter.observe({ kind: "mouse_move", isOurs: false, tsMs: 100, x: 100, y: 100 }, true),
    "ignore",
  );
  assert.equal(
    arbiter.observe({ kind: "mouse_move", isOurs: false, tsMs: 120, x: 105, y: 100 }, true),
    "ignore",
  );
  assert.equal(
    arbiter.observe({ kind: "mouse_move", isOurs: false, tsMs: 140, x: 115, y: 100 }, true),
    "yield",
  );
  assert.deepEqual(arbiter.lastUserAnchor, { x: 115, y: 100, tsMs: 140 });
});

test("FrameHistory only invalidates when change touches 48 px radius after 1500 ms", () => {
  const history = new FrameHistory();
  history.record({ seq: 1, tsMs: 0, changedRect: null });
  // Clock ticks in far corner (1800, 10)
  history.record({ seq: 2, tsMs: 2000, changedRect: { x: 1800, y: 10, w: 80, h: 20 } });
  // Heartbeat with no change
  history.record({ seq: 3, tsMs: 2500, changedRect: { x: 0, y: 0, w: 0, h: 0 } });
  assert.equal(history.isStale(1, 2600, { x: 500, y: 400 }), false);
  // Keyboard action with no target coordinate is not stale due to unrelated screen changes.
  assert.equal(history.isStale(1, 2600, undefined), false);
  // Popup hits near (520, 410)
  history.record({ seq: 4, tsMs: 2700, changedRect: { x: 520, y: 410, w: 100, h: 60 } });
  assert.equal(history.isStale(1, 2800, { x: 500, y: 400 }), true);
});

test("GuardedDispatcher surfaces driver PERMISSION_DENIED errors instead of reporting executed", async () => {
  const driver = new RecordingDriver();
  driver.act = async () => ({
    type: "response",
    id: 1,
    ok: false,
    error: { code: "PERMISSION_DENIED", message: "no accessibility" },
  });
  const interruption = new InterruptionController();
  const epoch = interruption.startTask();
  const dispatcher = new GuardedDispatcher(driver, interruption, new FrameHistory(), new ConfirmationGate());
  const out = await dispatcher.dispatch({
    epoch,
    action: { kind: "key_tap", code: "Enter", hold_ms: 50 },
    nowMs: 100,
  });
  assert.equal(out.status, "blocked");
  if (out.status === "blocked") {
    assert.ok(out.reason.startsWith("PERMISSION_DENIED"));
  }
});

test("Fault injection: old model action arriving after speech onset and before final transcript is blocked", async () => {
  const driver = new RecordingDriver();
  const interruption = new InterruptionController();
  const frames = new FrameHistory();
  const confirmations = new ConfirmationGate();
  const dispatcher = new GuardedDispatcher(driver, interruption, frames, confirmations);

  const epoch1 = interruption.startTask();
  // User starts saying "发给李四" (no stop word!).
  interruption.onSpeechFrame(true, 100);
  const pauseEffect = interruption.onSpeechFrame(true, 190);
  assert.equal(pauseEffect.type, "pause_writes");

  // Old high-risk send shortcut arrives mid-speech, before final transcript!
  const mid = await dispatcher.dispatch({
    epoch: epoch1,
    action: { kind: "key_chord", codes: ["MetaLeft", "Enter"], hold_ms: 50 },
    nowMs: 210,
  });
  assert.equal(mid.status, "blocked");
  assert.equal(driver.calls.length, 0);

  // Final transcript arrives -> epoch bumps -> old epoch still blocked.
  const rev = interruption.onFinalTranscript("改发给李四");
  assert.equal(rev.type, "revise_goal");
  if (rev.type === "revise_goal") {
    assert.ok(rev.newEpoch > epoch1);
    confirmations.invalidateBeforeEpoch(rev.newEpoch);
  }
  const late = await dispatcher.dispatch({
    epoch: epoch1,
    action: { kind: "click", x: 10, y: 10, button: "left", count: 1, hold_ms: 50 },
    nowMs: 400,
  });
  assert.equal(late.status, "blocked");
  assert.equal(driver.calls.length, 0);
});

test("InterruptionController resumes on backchannel or silent cough", () => {
  const ctrl = new InterruptionController();
  const epoch = ctrl.startTask();
  ctrl.onSpeechFrame(true, 0);
  ctrl.onSpeechFrame(true, 90);
  assert.equal(ctrl.snapshot().phase, "soft_paused");
  const resume = ctrl.onPartialTranscript("嗯，继续");
  assert.equal(resume.type, "none"); // combined phrase stays paused until final or single backchannel
  const single = new InterruptionController();
  const e2 = single.startTask();
  single.onSpeechFrame(true, 0);
  single.onSpeechFrame(true, 90);
  assert.equal(single.onPartialTranscript("嗯").type, "resume_writes");
  assert.equal(single.snapshot().epoch, e2);

  // Cough with no transcript resumes after 600 ms silence.
  const cough = new InterruptionController();
  cough.startTask();
  cough.onSpeechFrame(true, 0);
  cough.onSpeechFrame(true, 90);
  cough.onSpeechFrame(false, 200);
  assert.equal(cough.onSpeechFrame(false, 500).type, "none");
  assert.equal(cough.onSpeechFrame(false, 850).type, "resume_writes");
  assert.equal(ctrl.snapshot().epoch, epoch);
});

test("ConfirmationGate never auto-approves expired or epoch-mismatched requests", () => {
  const gate = new ConfirmationGate();
  const c1 = gate.request({
    epoch: 2,
    summary: "press MetaLeft+Enter",
    contentDigest: "abc",
    reason: "send",
    nowMs: 1000,
    ttlMs: 500,
  });
  assert.equal(gate.approve(c1.id, { epoch: 2, contentDigest: "abc" }, 1600).ok, false);

  const c2 = gate.request({
    epoch: 2,
    summary: "press MetaLeft+Enter",
    contentDigest: "abc",
    reason: "send",
    nowMs: 2000,
  });
  assert.equal(gate.invalidateBeforeEpoch(3), 1);
  assert.equal(gate.approve(c2.id, { epoch: 3, contentDigest: "abc" }, 2100).ok, false);
});

test("parseFrameHeader rejects odd (in-flight) seq and decodes valid header", () => {
  const buf = new ArrayBuffer(SHM_HEADER_BYTES);
  const view = new DataView(buf);
  view.setUint32(0, SHM_MAGIC, true);
  view.setUint32(4, PROTOCOL_VERSION, true);
  view.setBigUint64(8, 3n, true);
  view.setUint32(32, 1, true);
  assert.equal(parseFrameHeader(view), null);

  view.setBigUint64(8, 4n, true);
  view.setBigUint64(16, 123456n, true);
  view.setUint32(24, 1280, true);
  view.setUint32(28, 720, true);
  view.setUint32(36, 10, true);
  view.setUint32(40, 20, true);
  view.setUint32(44, 30, true);
  view.setUint32(48, 40, true);
  view.setUint32(52, 5120, true);
  const parsed = parseFrameHeader(view);
  assert.ok(parsed);
  assert.equal(parsed.format, "bgra8");
  assert.deepEqual(parsed.changedRect, { x: 10, y: 20, w: 30, h: 40 });
});

test("redactSecrets scrubs bearer tokens and API keys", () => {
  const cleaned = redactSecrets("Authorization: Bearer tok_1234567890 key=sk-secret1234567890");
  assert.equal(cleaned.includes("tok_1234567890"), false);
  assert.equal(cleaned.includes("sk-secret1234567890"), false);
});
