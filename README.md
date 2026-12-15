<p align="center">
  <img src="docs/assets/hero-banner.png" alt="OpenSpaceDive — Streaming Desktop Collaborator & Controller" width="100%" />
</p>

<h1 align="center">OpenSpaceDive</h1>

<p align="center">
  <strong>开源、跨平台（macOS / Windows）、低延迟的流式桌面协作与操控工具</strong><br />
  一套真实键鼠通道 · 不分“办公 / 游戏模式” · 默认 ~2 Hz 持续流式控制 · 动一下键鼠立即让权
</p>

<p align="center">
  <a href="https://github.com/xuhao1/OpenSpaceDive/actions/workflows/ci.yml"><img src="https://github.com/xuhao1/OpenSpaceDive/actions/workflows/ci.yml/badge.svg" alt="CI" /></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-0ea5e9.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-macOS%20%7C%20Windows-1e293b.svg" alt="macOS | Windows" />
  <img src="https://img.shields.io/badge/node-%3E%3D22-16a34a.svg" alt="Node >= 22" />
  <img src="https://img.shields.io/badge/rust-driver-f97316.svg" alt="Rust Driver" />
</p>

<p align="center">
  <a href="README.en.md">English</a> ·
  <a href="#实机-demo">实机 Demo</a> ·
  <a href="#操作频率与思考档位实测">频率与评测</a> ·
  <a href="#整体架构">整体架构</a> ·
  <a href="#快速开始">快速开始</a> ·
  <a href="docs/DESIGN.md">设计文档</a> ·
  <a href="docs/PROTOCOL.md">驱动协议</a>
</p>

---

OpenSpaceDive 受到连续流式屏幕协作（如 Skydive）的启发，是一个独立的透明悬浮桌面工具。你可以一边看屏幕一边打字或说话让它操作电脑，随时插话改口，随时动一下鼠标或键盘把控制权拿回来。

它**没有“办公模式 / 游戏模式”切换**——底层只有一套系统级真实键鼠注入与视觉闭环：单次任务自动以 **`1280 px`** 串行逐步执行（保证 CAD、代码、表格小字清晰不抢跑）；点击「自动」后切换为无步数上限的 **`768 px` 双帧重叠流水线**，默认以约 **`2 Hz`**（`none` 档最高可到 **`5.27 Hz`**）连续跑图、转视角与交互。

---

## 实机 Demo

> 以下 3 段均为 macOS 真机 **`1×` 实速录制**（未加速，开启 `OSD_RECORD_OVERLAY=1` 以展示顶部悬浮条与点击波纹；`ScreenCaptureKit` 仍对视觉模型隐藏自身窗口）。云原神录屏已对右下角 UID 做模糊处理。

### 1. 云原神 · 持续自动 `~2 Hz` 大世界操控
默认 `low` 档 + 3 路重叠流水线（`440 ms` 节拍），悬浮条实时显示 **`1.9–2.4 Hz · 按住 W`**，连续奔跑、平滑 `move_by` 转视角与自动续租长按；同场录制 `57/58` 动作成功（`98.3%`）。

<p align="center">
  <img src="docs/assets/demo-genshin.gif" alt="Cloud Genshin Impact 2 Hz live autopilot demo" width="88%" /><br />
  <sub><a href="https://github.com/xuhao1/OpenSpaceDive/releases/download/v0.1.0/demo-genshin-2hz.mp4">▶ 下载 1280p 30 fps 原画 MP4 (2.1 MB)</a></sub>
</p>

### 2. 3D 参数化 CAD（OpenSCAD）· 建模 + 渲染 + 拖拽旋转
单次任务自动切换 `1280 px` 高清截帧：**13.85 秒**内完成清空编辑区、一次性输入带 6 个螺栓孔与 3 条加强筋的机械法兰盘参数化代码、`F5` 预览渲染与两次 `drag` 3D 视口旋转，零报错自动结束。

<p align="center">
  <img src="docs/assets/demo-cad.gif" alt="OpenSCAD 3D CAD parametric flange demo" width="88%" /><br />
  <sub><a href="https://github.com/xuhao1/OpenSpaceDive/releases/download/v0.1.0/demo-cad-openscad.mp4">▶ 下载 1280p 30 fps 原画 MP4 (418 KB)</a></sub>
</p>

### 3. 桌面 / 网页 · 像素级平滑滚动 + `1280 px` 高清读字
**8.00 秒**内完成自然滚动方向补偿的像素级向下滚动、`Cmd+F` 查找并高亮「环境变量说明 `(1/1)`」，准确读出 `OSD_PIPELINE_DEPTH = 3 (1–4)` 与 `OSD_TARGET_TICK_MS = 440 (150–2000)`；画面可见青色定位波纹圆环。

<p align="center">
  <img src="docs/assets/demo-web.gif" alt="GitHub README scroll and 1280px OCR demo" width="88%" /><br />
  <sub><a href="https://github.com/xuhao1/OpenSpaceDive/releases/download/v0.1.0/demo-desktop-web.mp4">▶ 下载 1280p 30 fps 原画 MP4 (1.3 MB)</a></sub>
</p>

---

## 操作频率与思考档位实测

<p align="center">
  <img src="docs/assets/benchmark-chart.png" alt="deepseek-flash Operation Frequency by Reasoning Tier" width="100%" />
</p>

在 macOS 真机使用 **`deepseek-flash`** 对 3 张真实截取帧（含 1 次预热，**共 84 次请求，0 报错，全部通过命令解析与任务校验**）测试了 5 个思考档位：

### 持续自动：3 路重叠流水线频率（游戏 `768×496` + `400` 双帧，`depth=3`）

| 思考档位 | 发帧节拍 `targetTickMs` | TTFT p50 | **实测持续频率** | 推荐启动参数 |
| --- | :---: | :---: | :---: | --- |
| `none`（关闭思考） | `180 ms` | `311 ms` | **`5.27 Hz`** | `OSD_REASONING_EFFORT=none OSD_TARGET_TICK_MS=180` |
| `minimal` | `300 ms` | `573 ms` | **`3.40 Hz`** | `OSD_REASONING_EFFORT=minimal OSD_TARGET_TICK_MS=300` |
| **`low`（默认）** | **`440 ms`** | **`641 ms`** | **`2.24 Hz`** | 默认值（兼顾 ~2 Hz 流畅度与低重复率） |
| `medium` | `700 ms` | `853 ms` | **`1.43 Hz`** | `OSD_REASONING_EFFORT=medium OSD_TARGET_TICK_MS=700` |

> **为什么默认选 `low` 而不是 `none`？** `none` 虽然能跑到 `5.27 Hz`，但在长时剧情对话场景里更容易反复点同一位置；`low` 在 **3 分 35 秒云原神实机长跑**中稳态保持 **`1.7–2.0 Hz`**（峰值 **`2.8 Hz`**），执行 **`524 / 536` 动作成功（`97.8%`）**、0 报错、0 刷屏、自动拦下 9 次重叠重复点击，并在你动鼠标瞬间立刻松开 `W` 键。若确实连点同一动作 5 次，会自动单轮升级到 `medium` 脱困。

### 单次请求：5 档思考 × 3 类任务延迟（p50）与串行频率

| 思考档位 | 游戏（`768×496` + `400` 双帧） | 3D CAD（`1280×828` 单帧） | 网页读字（`1280×828` 单帧） |
| --- | --- | --- | --- |
| `none` | `354 / 488 ms` · **`2.05 Hz`** (`0 tok`) | `402 / 579 ms` · **`1.73 Hz`** (`0 tok`) | `431 / 563 ms` · **`1.78 Hz`** (`0 tok`) |
| `minimal` | `715 / 802 ms` · **`1.25 Hz`** (`66 tok`) | `870 / 939 ms` · **`1.06 Hz`** (`99 tok`) | `796 / 873 ms` · **`1.15 Hz`** (`73 tok`) |
| **`low`（默认）** | `702 / 720 ms` · **`1.39 Hz`** (`57 tok`) | `1344 / 1388 ms` · **`0.72 Hz`** (`261 tok`) | `611 / 773 ms` · **`1.29 Hz`** (`56 tok`) |
| `medium` | `794 / 828 ms` · **`1.21 Hz`** (`96 tok`) | `1621 / 1622 ms` · **`0.62 Hz`** (`333 tok`) | `667 / 798 ms` · **`1.25 Hz`** (`62 tok`) |
| `high` | `1076 / 1128 ms` · **`0.89 Hz`** (`161 tok`) | `1628 / 1653 ms` · **`0.60 Hz`** (`335 tok`) | `773 / 873 ms` · **`1.15 Hz`** (`99 tok`) |

<sub>注：单元格格式为 `首可见字 TTFT / 总耗时 · 等效串行频率 (推理 token 中位数)`；网页读字任务要求从 `1280×828` 截图中读出 `Node.js >= 22.0.0` 与第 1 步标题，5 个档位全部 100% 准确。更多细节见 <a href="docs/DESIGN.md#8-操作频率重叠流水线与思考档位实测">docs/DESIGN.md §8</a>。</sub>

<p align="center">
  <img src="docs/assets/pipeline-compare.png" alt="Traditional Serial Loop vs OpenSpaceDive Overlapped Pipeline" width="100%" />
</p>

---

## 整体架构

<p align="center">
  <img src="docs/assets/architecture-canvas.png" alt="OpenSpaceDive 3-column Architecture" width="100%" />
</p>

| 模块 | 路径 | 职责与硬约束 |
| --- | --- | --- |
| **核心调度** | [`packages/core/`](packages/core/) | 纯 TypeScript，**CI 强制零操作系统分支**；包含 `SessionActor` 重叠流水线、流式命令解析器（支持闭合引号粘连拆行与 `click X Y xN`）、局部画面过期检查、高危确认门禁与六段耗时追踪 |
| **桌面外壳** | [`apps/desktop/`](apps/desktop/) | Electron 全屏透明可点穿悬浮层（自动避让 MacBook 刘海并支持拖动/双击回正）、空闲 0% GPU 的按需 60/120 FPS 画布、`AudioWorklet` 回声消除音频引擎、系统级 `open_app`/`open_url` 与快捷键探测 |
| **独立驱动** | [`driver/`](driver/) | 独立 Rust 进程，持有写门禁、任务代数校验、2 s 长按 TTL 看门狗、`watch_until` 本地像素盯梢；**主进程崩溃或 `kill -9` 时读到 `stdin` EOF 立刻逆序松开全部按键** |

---

## 核心特性与安全边界

- **人永远优先**：每个自产事件带随机 64 位标记；驱动层只监听钩子（macOS `CGEventTap` / Windows `WH_*_LL`）检测到真人鼠标位移 `>= 12 px` 或任意按键，立即在驱动内让权并松开所有按键。
- **`Esc` 原样透传**：绝不拦截或劫持 `Esc`，游戏内菜单与取消操作完全交给当前应用。
- **全局急停**：`Ctrl + Alt + .`（macOS 为 `Control + Option + .`）立刻清队列、取消盯梢、释放全部按键。
- **高危操作显式确认**：`Cmd/Ctrl+Enter`、`Cmd+Q`、`Alt+F4`、`Cmd+Backspace/Delete`、`Ctrl+Alt+Delete` 等快捷键弹出确认卡片，绑定 `(epoch, 动作, 目标, 内容摘要)`，**超时一律取消，绝不自动执行**；`rm -rf`、`sudo`、`curl | sh` 等危险命令直接拒绝。
- **原生键鼠细节打磨**：macOS 注入方向键/功能键时保留 `NumericPad` / `SecondaryFn` 标志（AppKit 文本框方向键与 `F5` 等正常工作）；跨平台 `scroll` 统一像素单位（`-dy` 向下、`+dy` 向上，`±2400` 限幅）并自动补偿 macOS 自然滚动方向；自由文本走逐字符 Unicode。
- **可选纯音频实时语音**：接入阿里云 DashScope Qwen Omni Realtime（零视频帧）与 Chromium 同源 `GainNode` 播报；约 20 ms 压低播报 → 80–100 ms 软暂停写操作 → 附和/咳嗽恢复、停止词取消、新指令递增代数作废旧计划。
- **明确边界**：仅支持窗口化与无边框全屏；不做内核级输入注入，不绕过反作弊，不尝试识别或绕过验证码。

### 平台支持现状

| 平台 | 屏幕采集 | 键鼠注入 | 全局让权监听 | 当前状态 |
| --- | --- | --- | --- | --- |
| **macOS** | `ScreenCaptureKit`（原生排除自身 PID） | `CGEventPost`（HID，保留功能键标志 + 自然滚动补偿） | `CGEventTap` | CI 通过；已在真机通过云原神、OpenSCAD CAD 与多应用桌面任务验证 |
| **Windows** | `desktopCapturer` 回退（原生 WGC 待补齐） | `SendInput`（Set-1 扫描码 + E0 + DPI v2 + UIPI 检测） | `WH_KEYBOARD_LL` / `WH_MOUSE_LL` | CI（`windows-latest`）编译与 E2E 契约测试通过；真机实测与独立提权待完成 |

---

## 快速开始

### 环境要求

- Node.js `>= 22.0.0` 与 Rust 工具链（`cargo` / `rustc`）
- 一个 DeepSeek（或任意 OpenAI 兼容视觉模型）API Key；如需实时语音，再准备一个阿里云 DashScope API Key
- macOS 打包签名推荐安装 `Apple Development` 或 `Developer ID Application` 证书（无证书会退回 ad-hoc 签名，重打包后系统权限会重置）

### 1. 安装与配置

```bash
git clone https://github.com/xuhao1/OpenSpaceDive.git
cd OpenSpaceDive

# 安装依赖（仅跑检查与测试可加 ELECTRON_SKIP_BINARY_DOWNLOAD=1）
npm install

# 填入 DEEPSEEK_API_KEY（以及可选的 DASHSCOPE_API_KEY）
cp .env.example .env
```

> **macOS 持久化密钥提示**：也可放到 `~/.config/openspacedive/.env`（建议 `chmod 600`），打包后的 `.app` 从任意位置重启都会自动读取。

### 2. 运行检查与离线测试

```bash
cargo test --manifest-path driver/Cargo.toml
npm run check && npm run build:desktop && npm run test:e2e
```

### 3. 启动桌面悬浮层

```bash
# macOS（推荐：签名成独立 .app 并通过 LaunchServices 启动，稳定记住系统权限）
npm run build:mac
npm run run:mac

# 首次启动后点悬浮条上的「权限」，依次开启：辅助功能、输入监控、屏幕录制、麦克风（可选）

# 离线演练桩 / Windows 本地开发（默认 OSD_REAL_INPUT=0，不触发真实点击）
npm run dev:desktop
```

<details>
<summary><strong>悬浮条按钮说明与快捷操作</strong></summary>

- **拖动 / 回正**：按住左侧圆点或状态文字拖动到任意位置（自动避让刘海与屏幕边缘）；双击回到顶部居中。
- **自动 / 暂停**：一键开启或暂停无步数上限的持续流式控制（运行时显示实时 `Hz` 与当前按住的按键）。
- **输入**：打开文字输入框提交单次任务（自动串行 + `1280 px` 高清截帧）。
- **继续**：动键鼠接管或急停后点击恢复，恢复前重新截屏。
- **开麦 / 关麦**：开启或关闭 Chromium 回声消除麦克风与 Qwen 实时语音。
- **权限**（仅 macOS）：检测并跳转系统设置开启 4 项权限。
- **急停**：等价于 `Ctrl + Alt + .`（macOS 为 `Control + Option + .`）。
- **×**：退出并释放所有按键。

</details>

---

## 环境变量说明

完整模板见 [`.env.example`](.env.example)，以下为 [`apps/desktop/src/config.ts`](apps/desktop/src/config.ts) 中的实际默认值：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 空 | 视觉模型 API Key（必填） |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com/v1` | OpenAI 兼容接口地址 |
| `DEEPSEEK_MODEL` | `deepseek-flash` | 视觉模型名称 |
| `OSD_REASONING_EFFORT` | `low`（DeepSeek） | `none` / `minimal` / `low` / `medium` / `high`（`OSD_DISABLE_THINKING=1` 映射为 `none`） |
| `DASHSCOPE_API_KEY` | 空 | 阿里云 DashScope API Key（可选，实时语音） |
| `QWEN_REALTIME_MODEL` | `qwen3.8-omni-flash-realtime` | Qwen 实时语音模型 |
| `QWEN_VOICE` | `Serena` | 语音播报音色 |
| `OSD_REAL_INPUT` | 开发 `0` / 打包 `1` | `0` 为演练桩，`1` 为真实系统键鼠 |
| `OSD_FPS` | `15`（1–60） | 原生抓屏帧率 |
| `OSD_MAX_EDGE` | `768`（544–2560） | 持续自动模式发给模型的最长边像素 |
| `OSD_SINGLE_SHOT_MAX_EDGE` | `1280`（544–2560） | 单次任务发给模型的最长边像素（提升小字与 CAD 清晰度） |
| `OSD_JPEG_QUALITY` | `60`（30–95） | JPEG 压缩质量（单次高清自动 `+12`，上限 `82`） |
| `OSD_PIPELINE_DEPTH` | `3`（1–4） | 持续自动最大在途并发数（单次任务固定为 1） |
| `OSD_TARGET_TICK_MS` | `440`（150–2000） | 持续自动发帧节拍（毫秒） |
| `OSD_RECORD_OVERLAY` | `0` | 仅 macOS：设为 `1` 允许外部录屏拍到悬浮条与点击波纹（`SCStream` 仍对模型隐藏） |
| `OSD_INITIAL_GOAL` / `OSD_CONTINUOUS` | 空 | 可选：启动后自动提交一次目标 / 直接进入持续自动（读后即删） |

<details>
<summary><strong>模型输出命令速览与目录结构</strong></summary>

```text
click X Y [left|right|middle] [xN]     # 默认左键、按住 50 ms；支持省略 left 如 click 384 248 x2
double X Y                             # 双击
move X Y | move_by DX DY               # 绝对移动或相对平滑移动（转视角）
drag X1 Y1 X2 Y2 [button] | drag_by DX DY [button]
scroll DX DY [X Y]                     # 像素单位（-DY 向下、+DY 向上，±2400 限幅，macOS 自动补偿自然滚动）
type "文本"                             # 逐字符 Unicode 输入（支持中英文）
press KEY[+KEY] [HOLD_MS]              # 短按或组合键（如 press f、press F5、press cmd+n）
hold KEY [TTL_MS] | hold mouse [btn]   # 跨轮长按（默认 TTL 2000 ms，自动续租）
release KEY | release mouse [btn] | release all
keep                                   # 保持当前按住的键不变
open_app "应用名" | open_url "https://..."
watch diff X Y W H THRESHOLD [FRAMES] [TTL_MS] [press KEY]
watch color X Y W H R0-R1 G0-G1 B0-B1 [FRAMES] [TTL_MS] [press KEY]
point X Y ["标注"] | wait MS | say "简短播报" | done "总结"
```

```text
OpenSpaceDive/
├── docs/
│   ├── DESIGN.md          # 整体架构、取舍与频率评测（§8）
│   ├── PROTOCOL.md        # 主进程与 Rust 驱动通信及共享内存协议
│   └── assets/            # 视觉横幅与实机 Demo GIF
├── packages/core/         # 纯 TypeScript 核心（零平台分支）
├── apps/desktop/          # Electron 透明悬浮层、音频引擎与主进程
├── driver/                # 独立 Rust 驱动 + macOS ScreenCaptureKit 桥接
└── scripts/               # 便携检查、E2E 契约测试、macOS 打包签名与启动脚本
```

每次运行自动写入脱敏 JSONL 诊断日志：macOS 打包版位于 `~/Library/Application Support/openspacedive/runs/session-*.jsonl`，开发版位于 `./runs/session-*.jsonl`。

</details>

---

## 文档与协议

- 架构设计与频率实测：[docs/DESIGN.md](docs/DESIGN.md)
- 驱动通信与共享内存协议：[docs/PROTOCOL.md](docs/PROTOCOL.md)
- 开源协议：[MIT](LICENSE)
