<p align="center">
  <img src="docs/assets/hero-banner.png" alt="OpenSpaceDive — Streaming Desktop Collaborator & Controller" width="100%" />
</p>

<h1 align="center">OpenSpaceDive</h1>

<p align="center">
  <strong>An open-source, cross-platform (macOS / Windows), low-latency streaming desktop collaborator and controller</strong><br />
  One real input pipeline · No "Office vs. Game" mode toggle · ~2 Hz default streaming · Instant human yield
</p>

<p align="center">
  <a href="https://github.com/xuhao1/OpenSpaceDive/actions/workflows/ci.yml"><img src="https://github.com/xuhao1/OpenSpaceDive/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0ea5e9.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-1e293b.svg" alt="macOS | Windows" />
  <img src="https://img.shields.io/badge/node-%3E%3D22-16a34a.svg" alt="Node >= 22" />
  <img src="https://img.shields.io/badge/rust-driver-f97316.svg" alt="Rust Driver" />
</p>

<p align="center">
  <a href="README.md">简体中文</a> ·
  <a href="#live-demos">Live Demos</a> ·
  <a href="#benchmarks--frequency">Benchmarks</a> ·
  <a href="#architecture">Architecture</a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="docs/DESIGN.md">Design (zh)</a> ·
  <a href="docs/PROTOCOL.md">Protocol (zh)</a>
</p>

---

Inspired by continuous streaming screen collaboration (such as Skydive), OpenSpaceDive is a standalone transparent desktop overlay. Type or speak instructions while watching your screen, interrupt or redirect mid-action, and take back control the instant you move your mouse or press a key.

There is **no separate "Office mode" vs. "Game mode" toggle**. A single system-level input pipeline and vision loop handles everything: single-shot tasks automatically run serially at **`1280 px`** for crisp small text and CAD UIs, while one-click continuous autopilot switches to an unbounded **`768 px` 2-frame overlapped pipeline** sustaining **~`2 Hz`** by default (up to **`5.27 Hz`** with `none` reasoning).

---

## Live Demos

> All three clips are recorded live on macOS at **`1×` real-time speed** (not sped up), with `OSD_RECORD_OVERLAY=1` so the floating pill and click ripples are visible while `ScreenCaptureKit` still hides the overlay from the vision model. The bottom-right UID in the Cloud Genshin clip is blurred for privacy.

### 1. Cloud Genshin Impact · Continuous `~2 Hz` Autopilot
Default `low` reasoning + 3-way overlapped pipeline (`440 ms` tick). The floating pill displays **`1.9–2.4 Hz · 按住 W`** while sprinting, smoothly turning the camera via `move_by`, and renewing held-key leases (`57/58` actions OK, `98.3%`).

<p align="center">
  <img src="docs/assets/demo-genshin.gif" alt="Cloud Genshin Impact 2 Hz live autopilot demo" width="88%" /><br />
  <sub><a href="https://github.com/xuhao1/OpenSpaceDive/releases/download/v0.1.0/demo-genshin-2hz.mp4">▶ Download 1280p 30 fps MP4 (2.1 MB)</a></sub>
</p>

### 2. Parametric 3D CAD (OpenSCAD) · Code, Render & Orbit
Single-shot task at `1280 px`: in **13.85 s**, clears the editor, types a parametric 6-bolt ribbed mechanical flange, hits `F5` to preview the 3D solid, and orbits the viewport twice via `drag` with zero errors.

<p align="center">
  <img src="docs/assets/demo-cad.gif" alt="OpenSCAD 3D CAD parametric flange demo" width="88%" /><br />
  <sub><a href="https://github.com/xuhao1/OpenSpaceDive/releases/download/v0.1.0/demo-cad-openscad.mp4">▶ Download 1280p 30 fps MP4 (418 KB)</a></sub>
</p>

### 3. Desktop / Web · Pixel Scroll & `1280 px` Table Reading
In **8.00 s**, scrolls down cleanly using pixel-unit deltas with macOS Natural Scrolling compensation, triggers `Cmd+F` to highlight the environment-variables section (`1/1`), and accurately reads exact default values (`OSD_PIPELINE_DEPTH=3`, `OSD_TARGET_TICK_MS=440`).

<p align="center">
  <img src="docs/assets/demo-web.gif" alt="GitHub README scroll and 1280px OCR demo" width="88%" /><br />
  <sub><a href="https://github.com/xuhao1/OpenSpaceDive/releases/download/v0.1.0/demo-desktop-web.mp4">▶ Download 1280p 30 fps MP4 (1.3 MB)</a></sub>
</p>

---

## Benchmarks & Frequency

<p align="center">
  <img src="docs/assets/benchmark-chart.png" alt="deepseek-flash Operation Frequency by Reasoning Tier" width="100%" />
</p>

Measured live on macOS against **`deepseek-flash`** using 3 real captured frames (1 warmup + **84 measured requests, 0 errors, 100% valid & passing commands**):

### Continuous Autopilot: 3-Way Overlapped Pipeline (Game `768×496` + `400` thumb, `depth=3`)

| Reasoning Tier | `targetTickMs` | TTFT p50 | **Sustained Hz** | Preset |
| --- | :---: | :---: | :---: | --- |
| `none` (`thinking: disabled`) | `180 ms` | `311 ms` | **`5.27 Hz`** | `OSD_REASONING_EFFORT=none OSD_TARGET_TICK_MS=180` |
| `minimal` | `300 ms` | `573 ms` | **`3.40 Hz`** | `OSD_REASONING_EFFORT=minimal OSD_TARGET_TICK_MS=300` |
| **`low` (default)** | **`440 ms`** | **`641 ms`** | **`2.24 Hz`** | Default (balances ~2 Hz cadence & reliability) |
| `medium` | `700 ms` | `853 ms` | **`1.43 Hz`** | `OSD_REASONING_EFFORT=medium OSD_TARGET_TICK_MS=700` |

> **Why default to `low` instead of `none`?** While `none` reaches `5.27 Hz`, disabling reasoning was more prone to repeating the same click during long dialogue scenes. In a live **3 min 35 s Cloud Genshin session**, `low` sustained **`1.7–2.0 Hz`** (**`2.8 Hz`** peak) with **`524 / 536` actions OK (`97.8%`)**, 0 errors, 9 overlapped duplicate clicks suppressed, and instant `KeyW` release on human mouse movement. If an action repeats 5× in a row, the stuck-breaker automatically escalates one tick to `medium`.

### Single-Request Latency (p50) & Serial Hz Across 3 Tasks

| Tier | Game (`768×496` + `400` 2-frame) | 3D CAD (`1280×828` 1-frame) | Web OCR (`1280×828` 1-frame) |
| --- | --- | --- | --- |
| `none` | `354 / 488 ms` · **`2.05 Hz`** (`0 tok`) | `402 / 579 ms` · **`1.73 Hz`** (`0 tok`) | `431 / 563 ms` · **`1.78 Hz`** (`0 tok`) |
| `minimal` | `715 / 802 ms` · **`1.25 Hz`** (`66 tok`) | `870 / 939 ms` · **`1.06 Hz`** (`99 tok`) | `796 / 873 ms` · **`1.15 Hz`** (`73 tok`) |
| **`low` (default)** | `702 / 720 ms` · **`1.39 Hz`** (`57 tok`) | `1344 / 1388 ms` · **`0.72 Hz`** (`261 tok`) | `611 / 773 ms` · **`1.29 Hz`** (`56 tok`) |
| `medium` | `794 / 828 ms` · **`1.21 Hz`** (`96 tok`) | `1621 / 1622 ms` · **`0.62 Hz`** (`333 tok`) | `667 / 798 ms` · **`1.25 Hz`** (`62 tok`) |
| `high` | `1076 / 1128 ms` · **`0.89 Hz`** (`161 tok`) | `1628 / 1653 ms` · **`0.60 Hz`** (`335 tok`) | `773 / 873 ms` · **`1.15 Hz`** (`99 tok`) |

<sub>Cells show `visible TTFT / total latency · implied serial Hz (median reasoning tokens)`. All 5 tiers read `Node.js >= 22.0.0` accurately at `1280×828`. See <a href="docs/DESIGN.md#8-操作频率重叠流水线与思考档位实测">docs/DESIGN.md §8</a> for full details.</sub>

<p align="center">
  <img src="docs/assets/pipeline-compare.png" alt="Traditional Serial Loop vs OpenSpaceDive Overlapped Pipeline" width="100%" />
</p>

---

## Architecture

<p align="center">
  <img src="docs/assets/architecture-canvas.png" alt="OpenSpaceDive 3-column Architecture" width="100%" />
</p>

| Component | Path | Responsibility |
| --- | --- | --- |
| **Core** | [`packages/core/`](packages/core/) | Pure TypeScript (**CI-enforced zero OS branches**): `SessionActor` overlapped pipeline, streaming command parser (auto-splits glued commands after closing quotes & parses `click X Y xN`), local staleness check, confirmation gate, telemetry |
| **Desktop** | [`apps/desktop/`](apps/desktop/) | Electron full-screen click-through overlay (notch-safe, draggable, double-click to recenter), demand-driven 60/120 FPS canvas (~0% idle GPU), `AudioWorklet` AEC3 audio engine, `open_app`/`open_url` OS helpers |
| **Driver** | [`driver/`](driver/) | Out-of-process Rust binary owning the write gate, epoch check, 2 s hold TTL watchdog, and local `watch_until`; releases all held keys/buttons in reverse order on `stdin` EOF |

---

## Safety & Platform Status

- **Human priority**: random 64-bit tags on all synthetic events; listen-only OS hooks (`CGEventTap` / `WH_*_LL`) yield immediately and release all held keys on any untagged mouse move (`>= 12 px`) or key press.
- **`Esc` untouched** · **`Ctrl + Alt + .`** (`Control + Option + .` on macOS) global emergency stop.
- **Explicit high-risk confirmation**: `Cmd/Ctrl+Enter`, `Cmd+Q`, `Alt+F4`, `Cmd+Backspace/Delete`, `Ctrl+Alt+Delete` require explicit approval bound to `(epoch, action, target, contentDigest)` and **always reject on timeout**. Destructive shell strings are denied directly.
- **Boundaries**: windowed and borderless fullscreen only. No kernel-level injection, no anti-cheat bypass, and no CAPTCHA solving.

| Platform | Capture | Input Injection | Yield Hook | Status |
| --- | --- | --- | --- | --- |
| **macOS** | `ScreenCaptureKit` (self-excluded) | `CGEventPost` (HID + function-key flags + natural-scroll compensation) | `CGEventTap` | CI passing; verified live on Cloud Genshin, OpenSCAD CAD, and desktop apps |
| **Windows** | `desktopCapturer` fallback (native WGC pending) | `SendInput` (Set-1 scan codes + E0 + DPI v2 + UIPI check) | `WH_KEYBOARD_LL` / `WH_MOUSE_LL` | CI (`windows-latest`) passing; live Windows testing & elevated sidecar pending |

---

## Quick Start

**Requirements**: Node.js `>= 22.0.0`, Rust (`cargo`), and a DeepSeek (or OpenAI-compatible vision) API key. Optionally add a DashScope API key for live audio-only voice.

```bash
git clone https://github.com/xuhao1/OpenSpaceDive.git
cd OpenSpaceDive

npm install
cp .env.example .env
# Fill in DEEPSEEK_API_KEY (and optionally DASHSCOPE_API_KEY)

# Run Rust tests, portability check, core tests, desktop build, and E2E contract tests
cargo test --manifest-path driver/Cargo.toml
npm run check && npm run build:desktop && npm run test:e2e

# macOS: build a signed standalone .app and launch via LaunchServices for stable permissions
npm run build:mac
npm run run:mac

# Dev mode / Windows (defaults to OSD_REAL_INPUT=0 offline stub)
npm run dev:desktop
```

On macOS, the packaged app also reads `~/.config/openspacedive/.env` (recommended `chmod 600`). See [`.env.example`](.env.example) and the [Chinese README](README.md) for the full environment variable table and command DSL reference.

---

## License

[MIT](LICENSE)
