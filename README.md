# OpenSpaceDive

**开源、跨平台（macOS / Windows）、低延迟的流式桌面协作与操控工具。**

[English](README.en.md) · [架构设计](docs/DESIGN.md) · [驱动协议](docs/PROTOCOL.md)

OpenSpaceDive 受到连续流式屏幕协作形态（如 Skydive）的启发：它是一个独立的桌面悬浮工具，你可以一边看屏幕一边打字或说话让它操作电脑，随时插话改口，随时动一下鼠标键盘把它叫停接管。

它**不区分“办公模式 / 游戏模式”**——只保留一套系统级真实键鼠通道和视觉闭环，既能做打开应用、计算、输入中英文、浏览网页等日常任务，也能开启持续自动模式，以约 **2 Hz** 的节奏连续看图、转视角、按住按键跑图或交互。

---

## 核心特性

- **统一真实键鼠通道（无模式切换）**
  - macOS 使用 `CGEventPost(kCGHIDEventTap)`，并在注入方向键/功能键时保留非修饰标志位（如 `NumericPad` / `SecondaryFn`），避免 AppKit 文本框丢弃方向键。
  - Windows 使用 `SendInput`（Set-1 扫描码 + E0 扩展键 + 1 ms 定时 + Per-Monitor DPI v2 + UIPI 前台权限检测）。
  - 跨进程按键统一使用 W3C `KeyboardEvent.code`（如 `KeyW`、`ArrowUp`、`Space`），自由文本与中英文输入单独走逐字符 Unicode `type_text`。
- **持续流式控制与 ~2 Hz 重叠流水线**
  - **单次指令**（经「输入」框或语音下发）：串行逐步执行，确保打开应用、快捷键和输入文本之间不会抢跑。
  - **持续自动**（点「自动」按钮）：无步数上限，默认以 `440 ms` 节拍（约 `2.27 Hz`）发射重叠请求（平时约 2 路在途，最多 3 路吸收长尾抖动），在 `deepseek-flash` 默认 `reasoning_effort: "low"` + 双帧上下文（`768 px` 当前帧 + `400 px` 上一帧缩略图）下实测稳态可达 **1.7–2.0 Hz**（峰值 2.8 Hz）。
  - 新一帧先返回时自动中止并丢弃更旧的在途响应；动作经串行队列执行，并对重叠帧造成的重复点击、重复打开应用/网页、重复输入做拦截；画面静止且无长按时不重复并发同一帧。
  - 支持 `keep`、`release all`、长按按键 750 ms 自动续租（模型卡顿超过 3.5 s 停止续租，交由驱动 2 s TTL 自动松开）、`move_by` 平滑分步转视角、以及连续重复操作自动升级到 `medium` 思考的脱困机制。
- **人永远优先（安全与让权）**
  - 每个自产事件携带随机 64 位标记；驱动层全局只监听钩子（macOS `CGEventTap` / Windows `WH_*_LL`）一检测到真人移动鼠标（超过 12 px 抖动阈值）或按键，立即在驱动内让权并释放全部按住的键。
  - **`Esc` 原样透传**给当前应用和游戏，绝不劫持。
  - **`Ctrl + Alt + .`**（macOS 上为 `Control + Option + .`）全局急停，立即清队列、取消盯梢、逆序松开全部按键。
  - **独立 Rust 驱动进程**：主界面崩溃或被 `kill -9` 时，驱动读到 `stdin` 断开（EOF）后立刻逆序释放所有按住的键鼠。
  - **高危操作显式确认**：如 `Cmd/Ctrl+Enter`、`Cmd+Q`、`Alt+F4`、`Cmd+Backspace/Delete`、`Ctrl+Alt+Delete` 等不可逆快捷键，弹窗绑定 `(epoch, 动作, 目标, 内容摘要)`，**超时一律取消，绝不自动执行**；危险 Shell 文本（如 `rm -rf`、`sudo`、`curl | sh`）直接拒绝。
  - **明确边界**：仅支持窗口化与无边框全屏；不做内核级输入注入，不绕过反作弊，不尝试识别或绕过验证码。
- **零阻塞采集与轻量悬浮条**
  - macOS 使用原生 `ScreenCaptureKit` 连续抓屏（显式排除自身所有 PID），写入带 64 字节 seqlock 头的共享内存帧槽 + 网格局部变化过滤；空闲时画布停止刷新，GPU/渲染器 CPU 接近 0%。
  - 本地 `watch_until`（帧差基线比较 / 均色阈值 / 连续帧）直接在驱动像素缓冲中判定并触发预授权动作或唤醒模型。
  - 顶部悬浮条自动避开 MacBook 刘海与系统菜单栏（同时保持透明窗口全屏 `y=0`，不偏移点击与标注坐标），**按住状态圆点或文字可拖动，双击回到顶部居中**。
- **纯音频实时语音与三级打断（可选）**
  - Chromium `AudioWorklet` 开启回声消除 / 降噪 / 自动增益，并与同源 `GainNode` 播报共用音频环境。
  - 接入阿里云 DashScope Qwen Omni Realtime 纯音频接口（不传视频帧）；检测到人声约 20 ms 压低播报 → 80–100 ms 软暂停写操作 → 附和词或咳嗽静音自动恢复，停止词取消，新指令递增任务代数作废旧计划。

---

## 整体架构

```mermaid
flowchart TB
  subgraph Electron["OpenSpaceDive 桌面端 (Electron + Chromium)"]
    HUD["透明悬浮层 / AudioWorklet / 60-120 FPS 按需画布<br/>(避让刘海 · 可拖动 · 回声消除 · 高危确认卡)"]
    Core["核心调度 packages/core (纯 TypeScript，零平台分支)<br/>SessionActor · 流式命令解析 · 安全门禁 · 耗时追踪"]
    Sys["系统辅助 (open_app / open_url / 快捷键探测)"]
    HUD <--> Core
    Core --> Sys
  end

  subgraph Cloud["外部模型接口"]
    VLM["DeepSeek 视觉模型 (OpenAI 兼容)<br/>inline JPEG SSE · 双帧上下文"]
    Voice["Qwen Omni Realtime (可选)<br/>纯音频 WebSocket"]
  end

  subgraph Driver["独立 Rust 驱动 (openspacedive-driver)"]
    Safe["共享安全层<br/>写门禁 · 代数校验 · 长按 TTL 看门狗 · watch_until"]
    Mac["macOS: ScreenCaptureKit + CGEvent + CGEventTap"]
    Win["Windows: SendInput + WH_*_LL + UIPI 检测"]
    Safe --> Mac
    Safe --> Win
  end

  Core <-->|HTTPS SSE| VLM
  Core <-->|WebSocket| Voice
  Core -->|stdin NDJSON 控制指令| Safe
  Safe -->|stdout NDJSON 状态与让权事件| Core
  Driver -.->|共享内存帧槽 seqlock| Electron
```

---

## 平台支持现状

| 平台 | 屏幕采集 | 键鼠注入 | 全局让权监听 | 权限与打包 | 当前状态 |
| --- | --- | --- | --- | --- | --- |
| **macOS** | `ScreenCaptureKit`（原生排除自身） | `CGEventPost`（HID，保留功能键标志） | `CGEventTap` | `npm run build:mac` 签名 `.app` + 内置 4 项权限引导 | 已在真机通过桌面操作与云原神持续运行验证 |
| **Windows** | `desktopCapturer` 回退（原生 WGC 待补齐） | `SendInput`（扫描码 + DPI v2） | `WH_KEYBOARD_LL` / `WH_MOUSE_LL` | UIPI 前台权限检测（独立提权流程待补齐） | 已通过 `x86_64-pc-windows-msvc` 编译检查，Windows 真机实测待完成 |

---

## 快速开始

### 环境要求

- Node.js `>= 22.0.0`
- Rust 工具链（`cargo` / `rustc`）
- 一个 DeepSeek（或任意 OpenAI 兼容视觉模型）API Key；如需实时语音，再准备一个阿里云 DashScope API Key
- macOS 打包签名推荐本机安装 `Apple Development` 或 `Developer ID Application` 证书（若无证书会退回 ad-hoc 签名，每次重新打包后系统权限会重置）

### 1. 克隆与安装依赖

```bash
git clone https://github.com/xuhao1/OpenSpaceDive.git
cd OpenSpaceDive

# 完整安装（包含 Electron 二进制）
npm install

# 若仅运行离线测试与编译检查，可跳过 Electron 下载：
# ELECTRON_SKIP_BINARY_DOWNLOAD=1 npm install
```

### 2. 配置密钥

```bash
cp .env.example .env
# 编辑 .env，填入 DEEPSEEK_API_KEY（以及可选的 DASHSCOPE_API_KEY）
```

> **macOS 提示**：打包成 `.app` 后，除了项目根目录 `.env`，程序也会自动读取 `~/.config/openspacedive/.env`（建议 `chmod 600`），这样从任意位置重启都能记住密钥。

### 3. 运行检查与离线测试

```bash
cargo test --manifest-path driver/Cargo.toml
npm run check && npm run build:desktop && npm run test:e2e
```

其中 `npm run check` 会依次执行：
1. `check:portable`：确保 `packages/core/src` 不含任何 Node 平台模块或操作系统分支。
2. `build:core`：编译核心 TypeScript。
3. `test:core`：运行核心单元测试（含流水线并发/乱序/去重、软暂停、高危确认超时、让权状态等）。

### 4. 启动应用

**macOS（推荐：打包签名后通过 LaunchServices 启动）**

```bash
npm run build:mac
npm run run:mac
```

> 直接从终端执行裸 `Electron.app` 会导致 macOS 把权限挂到终端应用而不是 OpenSpaceDive。首次使用 `npm run run:mac` 后，点悬浮条上的「**权限**」即可依次开启：**辅助功能**、**输入监控**、**屏幕录制**、**麦克风（可选）**。修改屏幕录制权限后点卡片里的「重启应用」生效。

**仅调试界面 / 离线演练桩 / Windows 本地开发**

```bash
# 默认 OSD_REAL_INPUT=0，驱动以 --stub 模式运行，不会产生真实点击
npm run dev:desktop

# 需要真实键鼠操作时设为 1
OSD_REAL_INPUT=1 npm run dev:desktop
```

---

## 悬浮条操作说明

- **拖动与回正**：按住左侧圆点或状态文字即可拖动到屏幕任意安全位置（不会被拖进刘海或拖出屏幕）；双击回到顶部居中。
- **自动 / 暂停**：一键开启或暂停无步数上限的持续流式控制（运行时显示实时 `Hz` 与当前按住的按键）。
- **输入**：打开文字输入框，提交单次任务指令（如「打开计算器算 128 乘以 64，再把结果写到文本编辑里」）。
- **继续**：当你动了键鼠接管或急停后，点击恢复继续执行（恢复前会重新观察最新画面）。
- **开麦 / 关麦**：开启或关闭 Chromium 回声消除麦克风与 Qwen 实时语音。
- **权限**（仅 macOS）：查看并跳转系统设置开启 4 项权限。
- **急停**：等价于 `Ctrl + Alt + .`（macOS 为 `Control + Option + .`），立即停止并松开全部按键。
- **×**：退出程序并释放所有按键。

---

## 环境变量说明

完整模板见 [`.env.example`](.env.example)，以下为 `apps/desktop/src/config.ts` 中的实际默认值与范围：

| 变量名 | 默认值 | 说明 |
| --- | --- | --- |
| `DEEPSEEK_API_KEY` | 空 | 视觉模型 API Key（必填） |
| `DEEPSEEK_BASE_URL` | `https://api.deepseek.com/v1` | OpenAI 兼容接口地址 |
| `DEEPSEEK_MODEL` | `deepseek-flash` | 视觉模型名称 |
| `OSD_REASONING_EFFORT` | `low`（DeepSeek 模型） | 推理强度：`none` / `minimal` / `low` / `medium` / `high`（`OSD_DISABLE_THINKING=1` 兼容映射为 `none`） |
| `DASHSCOPE_API_KEY` | 空 | 阿里云 DashScope API Key（可选，用于实时语音） |
| `QWEN_REALTIME_MODEL` | `qwen3.8-omni-flash-realtime` | Qwen 实时语音模型 |
| `QWEN_VOICE` | `Serena` | 语音播报音色 |
| `OSD_REAL_INPUT` | 开发 `0` / 打包 `1` | `0` 为演练桩（不操作真实键鼠），`1` 为真实操控 |
| `OSD_FPS` | `15`（1–60） | 原生抓屏帧率 |
| `OSD_MAX_EDGE` | `768`（544–2560） | 发给模型的当前帧最长边像素 |
| `OSD_JPEG_QUALITY` | `60`（30–95） | JPEG 压缩质量 |
| `OSD_PIPELINE_DEPTH` | `3`（1–4） | 持续自动模式最大在途并发数（单次任务固定为 1） |
| `OSD_TARGET_TICK_MS` | `440`（150–2000） | 持续自动模式发帧节拍（毫秒） |
| `OSD_INITIAL_GOAL` | 空 | 可选：启动后自动提交一次该指令（读后即删） |
| `OSD_CONTINUOUS` | 空 | 可选：设为 `1` 时启动后直接进入持续自动模式（读后即删） |

---

## 模型输出命令速览

模型每行输出一条纯文本命令（坐标基于当前发给模型的截图像素，由桌面端自动换算到系统输入与悬浮画布坐标）：

```text
click X Y [left|right|middle] [xN]     # 默认左键、按住 50 ms；支持省略 left 如 click 384 248 x2
double X Y                             # 双击
move X Y | move_by DX DY               # 绝对移动或相对平滑移动（转视角）
drag X1 Y1 X2 Y2 [button] | drag_by DX DY [button]
scroll DX DY [X Y]                     # 滚轮滚动
type "文本"                             # 逐字符 Unicode 输入（支持中英文）
press KEY[+KEY] [HOLD_MS]              # 短按或组合键（如 press f、press cmd+n）
hold KEY [TTL_MS] | hold mouse [btn]   # 跨轮长按（默认 TTL 2000 ms，自动续租）
release KEY | release mouse [btn] | release all
keep                                   # 保持当前按住的键不变
open_app "应用名" | open_url "https://..."
watch diff X Y W H THRESHOLD [FRAMES] [TTL_MS] [press KEY]
watch color X Y W H R0-R1 G0-G1 B0-B1 [FRAMES] [TTL_MS] [press KEY]
point X Y ["标注"]                      # 仅高亮提示，不点击
wait MS | say "简短播报" | done "总结"
```

---

## 目录结构

```text
OpenSpaceDive/
├── .env.example                 # 环境变量模板（切勿提交 .env）
├── docs/
│   ├── DESIGN.md                # 整体架构、取舍与边界
│   └── PROTOCOL.md              # 主进程与 Rust 驱动通信及共享内存协议
├── packages/core/               # 纯 TypeScript 核心（CI 强制零平台分支）
├── apps/desktop/                # Electron 全屏透明悬浮层、音频引擎与主进程
├── driver/                      # 独立 Rust 驱动（openspacedive-driver）
│   └── native/                  # macOS ScreenCaptureKit Objective-C 桥接
└── scripts/                     # 可移植性检查、E2E 契约测试、macOS 打包签名与启动脚本
```

### 运行日志

每次运行会自动写入 JSONL 诊断日志（不记录 API Key），包含启动参数、权限状态、每条动作的结果与六段耗时（`observeMs`、`transportMs`、`inferMs`、`dispatchMs` 等）以及让权/急停事件：

- macOS 打包版：`~/Library/Application Support/openspacedive/runs/session-*.jsonl`
- 本地开发版：`./runs/session-*.jsonl`

---

## License

[MIT](LICENSE)
