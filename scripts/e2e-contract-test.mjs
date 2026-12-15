/**
 * Cross-process end-to-end contract & fault-injection test:
 * Spawns the real compiled Rust `openspacedive-driver --stub --emit-stub-log`
 * and drives it through `@openspacedive/core` (`SessionActor` + `DriverProcess`).
 */
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import {
  SHM_HEADER_BYTES,
  SessionActor,
  parseFrameHeader,
} from "../packages/core/dist/src/index.js";
import { DriverProcess } from "../apps/desktop/dist/driver-process.js";

const repoRoot = process.cwd();
const exe = process.platform === "win32" ? "openspacedive-driver.exe" : "openspacedive-driver";
const bin = join(repoRoot, "driver", "target", "debug", exe);
assert.ok(existsSync(bin), `missing driver binary at ${bin}; run cargo build first`);

const stubLog = [];
const events = [];
let session;

const driver = new DriverProcess({
  binaryPath: bin,
  args: ["--stub", "--emit-stub-log"],
  onEvent: (ev) => {
    events.push(ev);
    void session?.onDriverEvent(ev);
  },
  onLog: (line) => stubLog.push(line),
});

const hello = await driver.hello();
assert.equal(hello.ok, true);
assert.equal(hello.result.backend, "stub");

// 1. Cross-process watch_until + shared frame file read from Node matching Rust header layout.
let shmPath = null;
const traces = [];
const handEvents = [];
let pendingConfirm = null;

const fakeModel = {
  name: "e2e-demo",
  async *streamTurn(input) {
    if (input.userText.includes("填表格")) {
      yield 'click 200 150\ntype "500"\npress ctrl+s\nwatch color 0 0 8 8 200-255 0-20 0-20 2 5000 press Space\n';
    } else if (input.userText.includes("发给张三")) {
      yield "press cmd+enter\n";
    } else {
      yield 'done "ok"\n';
    }
  },
};

session = new SessionActor(
  driver,
  fakeModel,
  async () => ({ seq: 2, width: 16, height: 16, jpegBase64: "AAAA", tsMs: Date.now() }),
  {
    onConfirmationRequired: (item) => {
      pendingConfirm = item;
    },
    onHandEvent: (s) => handEvents.push(s),
    onTrace: (t) => traces.push(t),
  },
  { sleepMs: async () => {}, confirmationTtlMs: 2000 },
);

await session.submitGoal("帮我填表格然后盯住群星弹窗");
assert.ok(stubLog.some((l) => l.includes("type_text:500")), "typed 500 into spreadsheet");
assert.ok(stubLog.some((l) => l.includes("key_down:ControlLeft")), "pressed Ctrl+S");
assert.ok(stubLog.some((l) => l.includes("key_up:ControlLeft")), "released Ctrl+S");

// Inject 2 consecutive red frames into Rust driver; confirm shared frame header parses in Node & Space fires once.
for (let i = 0; i < 2; i++) {
  const inj = await driver.request("test_inject_frame", {
    width: 16,
    height: 16,
    is_bgra: false,
    rgba_fill: [230, 5, 5, 255],
  });
  assert.equal(inj.ok, true);
  shmPath = inj.result.shm_path;
}

await new Promise((r) => setTimeout(r, 120));
assert.ok(shmPath && existsSync(shmPath), "shared frame file exists");
const raw = readFileSync(shmPath);
assert.ok(raw.byteLength >= SHM_HEADER_BYTES + 16 * 16 * 4);
const hdr = parseFrameHeader(new DataView(raw.buffer, raw.byteOffset, SHM_HEADER_BYTES));
assert.ok(hdr && hdr.width === 16 && hdr.height === 16 && hdr.format === "rgba8");
assert.equal(
  events.filter((e) => e.event === "watch_hit" && e.data.executed === true).length,
  1,
  "watch_until executed pre-authorized Space once",
);
assert.ok(stubLog.some((l) => l.includes("key_down:Space")), "Space tapped on watch_hit");
assert.ok(traces.length >= 3, "6-clock traces recorded");

// 2. High-risk action requires explicit confirmation and executes when approved with matching epoch.
const riskyPromise = session.submitGoal("发给张三");
await new Promise((r) => setTimeout(r, 80));
assert.ok(pendingConfirm, "confirmation required before cmd+enter");
assert.equal(
  stubLog.filter((l) => l.includes("key_down:MetaLeft")).length,
  0,
  "MetaLeft+Enter must not fire before approval",
);
session.approveConfirmation(pendingConfirm.id);
await riskyPromise;
assert.equal(
  stubLog.filter((l) => l.includes("key_down:MetaLeft")).length,
  1,
  "MetaLeft+Enter fired after explicit approval",
);

// 3. Emergency stop releases held KeyW and rejects gate_resume until yield_clear.
const epoch = session.interruption.snapshot().epoch;
await driver.clearYield(epoch);
await driver.act(epoch, { kind: "key_down", code: "KeyW", ttl_ms: 10000 });
await session.emergencyStop("test");
const badResume = await driver.resumeGate();
assert.equal(badResume.ok, false);
assert.equal(badResume.error.code, "GATE_STOPPED");
assert.ok(stubLog.some((l) => l.includes("key_up:KeyW")), "emergency stop released KeyW");

await driver.shutdown();

// 4. SIGKILL of a parent process holding KeyA forces driver stdin-EOF release.
if (process.platform !== "win32") {
  const killerLog = await new Promise((resolve, reject) => {
    const helper = spawn(
      process.execPath,
      [
        "-e",
        `
        const { spawn } = require("node:child_process");
        const d = spawn(${JSON.stringify(bin)}, ["--stub", "--emit-stub-log"], { stdio: ["pipe", "inherit", "inherit"] });
        d.stdin.write('{"id":1,"method":"act","params":{"epoch":1,"action":{"kind":"key_down","code":"KeyA","ttl_ms":15000}}}\\n');
        console.log("READY");
        setInterval(() => {}, 1000);
        `,
      ],
      { stdio: ["ignore", "pipe", "pipe"] },
    );
    let stderr = "";
    let stdout = "";
    helper.stderr.on("data", (c) => (stderr += c.toString()));
    helper.stdout.on("data", (c) => {
      stdout += c.toString();
      if (stdout.includes("READY")) {
        setTimeout(() => helper.kill("SIGKILL"), 60);
      }
    });
    helper.on("exit", () => {
      setTimeout(() => resolve({ stdout, stderr }), 150);
    });
    helper.on("error", reject);
  });
  assert.ok(killerLog.stderr.includes("key_down:KeyA"));
  assert.ok(killerLog.stderr.includes("key_up:KeyA"), "driver must release KeyA on parent SIGKILL");
}

console.log("OK: cross-process E2E contract & fault-injection test passed.");
