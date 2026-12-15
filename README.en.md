# OpenSpaceDive

**An open-source, cross-platform (macOS / Windows), low-latency streaming desktop collaborator and controller.**

[简体中文](README.md) · [Design Doc (zh)](docs/DESIGN.md) · [Driver Protocol (zh)](docs/PROTOCOL.md)

Inspired by continuous streaming screen collaboration (such as Skydive), OpenSpaceDive runs as a standalone transparent desktop overlay. You can type or speak instructions while watching your screen, interrupt or redirect mid-action, and take back control the instant you touch your mouse or keyboard.

There is **no separate "Office mode" vs. "Game mode" toggle** — a single system-level input pipeline and vision loop handles everyday desktop tasks (opening apps, typing, browsing, calculations) as well as continuous autopilot sessions (~**2 Hz**) for games.

---

## Key Features

- **Single unified control pipeline**:
  - **macOS**: `CGEventPost(kCGHIDEventTap)`, preserving non-modifier flags (such as `NumericPad` and `SecondaryFn`) so AppKit text views handle arrow, navigation, and function keys properly.
  - **Windows**: `SendInput` with Set-1 scan codes, E0 extended keys, 1 ms timer resolution, Per-Monitor DPI v2, and foreground UIPI elevation detection.
  - Cross-process key identifiers always use W3C `KeyboardEvent.code` strings (e.g., `KeyW`, `ArrowUp`, `Space`); free text uses per-character Unicode `type_text`.
- **Continuous streaming & ~2 Hz overlapped pipelining**:
  - **Single-shot goals** (from the text input or voice when autopilot is off) execute serially so app launches, shortcuts, and typing do not race each other.
  - **Continuous autopilot** (one-click `自动` button) runs without a fixed step cap, launching overlapped frames every `440 ms` (~`2.27 Hz`, typically 2 in flight, capped at `3` to absorb latency jitter) with `deepseek-flash` (`reasoning_effort: "low"`) and 2-frame context (`768 px` current frame + `400 px` previous thumbnail).
  - Newer frames automatically abort and supersede older in-flight responses. Actions execute serially, duplicate clicks / launches / typing from overlapped pre-commit frames are suppressed, and `type_text` or `Cmd/Ctrl` shortcuts abort stale speculative requests.
  - Supports `keep`, `release all`, renewable held-key leases (750 ms renewal while healthy; stops renewing if stalled > 3.5 s so the driver's 2 s TTL releases safely), smooth sub-stepped `move_by`, and automatic escalation to `medium` reasoning when stuck repeating the same action.
- **Safety & human priority**:
  - Every synthetic event carries a random 64-bit tag. Listen-only OS hooks (`CGEventTap` on macOS, `WH_*_LL` on Windows) immediately yield and release all held keys on any untagged human mouse movement (> 12 px) or key press.
  - **`Esc` is never intercepted** (passed straight through to apps and games).
  - **`Ctrl + Alt + .`** (`Control + Option + .` on macOS) is the global emergency stop.
  - **Out-of-process Rust driver**: if the Electron host crashes or receives `SIGKILL`, the driver detects `stdin` EOF and releases all held keys/buttons in reverse order before exiting.
  - **Explicit high-risk confirmation**: irreversible shortcuts (e.g., `Cmd/Ctrl+Enter`, `Cmd+Q`, `Alt+F4`, `Cmd+Backspace/Delete`, `Ctrl+Alt+Delete`) require explicit approval bound to `(epoch, action, target, contentDigest)` and **always reject on timeout**. Destructive shell strings are denied directly.
  - **Boundaries**: windowed and borderless fullscreen only. No kernel-level injection, no anti-cheat bypass, and no CAPTCHA solving.
- **Notch-safe, draggable overlay & low idle overhead**:
  - macOS captures via `ScreenCaptureKit` (excluding all own PIDs) into a 64-byte seqlock shared-memory slot with grid-based change filtering; the overlay canvas stops rendering while idle.
  - Local `watch_until` (baseline frame diff / mean color / consecutive frames) runs directly in the driver buffer.
  - The top HUD automatically clears the MacBook notch and menu bar while keeping the transparent window pinned to full `display.bounds` (`y = 0`) for 1:1 coordinates. Drag the status dot or label to reposition; double-click to snap back to top-center.
- **Optional audio-only live voice & 3-tier interruption**:
  - Chromium `AudioWorklet` with AEC/NS/AGC sharing the audio context with `GainNode` playback, connected to DashScope Qwen Omni Realtime (audio-only, zero video frames).

---

## Platform Status

| Platform | Capture | Input Injection | Human Yield Hook | Status |
| --- | --- | --- | --- | --- |
| **macOS** | `ScreenCaptureKit` (self-excluded) | `CGEventPost` (HID) | `CGEventTap` | Signed `.app` packaging + 4-item permission guide; verified live on desktop apps and Cloud Genshin |
| **Windows** | `desktopCapturer` fallback (native WGC pending) | `SendInput` (scan codes + DPI v2) | `WH_KEYBOARD_LL` / `WH_MOUSE_LL` | Cross-checked on `x86_64-pc-windows-msvc`; live Windows verification and elevated sidecar flow pending |

---

## Quick Start

**Requirements**: Node.js `>= 22`, Rust toolchain (`cargo`), and a DeepSeek (or OpenAI-compatible vision) API key. Optionally add a DashScope API key for live voice.

```bash
git clone https://github.com/xuhao1/OpenSpaceDive.git
cd OpenSpaceDive

npm install
cp .env.example .env
# Fill in DEEPSEEK_API_KEY (and optionally DASHSCOPE_API_KEY)

# Run driver tests, core portability check, core tests, desktop build, and E2E contract tests
cargo test --manifest-path driver/Cargo.toml
npm run check && npm run build:desktop && npm run test:e2e

# macOS: build a signed standalone .app and launch via LaunchServices for stable TCC permissions
npm run build:mac
npm run run:mac

# Dev mode (defaults to OSD_REAL_INPUT=0 offline stub; set OSD_REAL_INPUT=1 for real input)
npm run dev:desktop
```

On macOS, the packaged app also loads `~/.config/openspacedive/.env` (recommended `chmod 600`) so API keys persist across launches. See [`.env.example`](.env.example) and the [Chinese README](README.md) for the full configuration table and command DSL reference.

---

## License

[MIT](LICENSE)
