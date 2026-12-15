# OpenSpaceDive

开源、跨平台（macOS / Windows）、低延迟的流式桌面协作与操控工具。你可以一边看着屏幕一边说话让它干活，随时插话改口，随时动一下鼠标键盘把它叫停接管；**不区分“办公模式 / 游戏模式”**，同一套能力既能处理文档表格，也能辅助游玩策略、回合或挂机类游戏。

## 核心能力

- **Electron 桌面外壳 + 独立 Rust 驱动**：主界面崩溃或被 `kill -9` 时，驱动监测到管道断开会立刻逆序松开全部按住的鼠标键和键盘键。
- **统一真实键鼠通道（无模式切换）**：macOS 使用 `CGEventPost(kCGHIDEventTap)`，Windows 使用 `SendInput`（Set-1 扫描码 + E0 扩展键 + 1 ms 定时 + Per-Monitor DPI v2 + UIPI 前台权限检测）。默认短按 50 ms，长按默认 2 秒可续租。
- **人永远优先**：每个自产事件带随机 64 位标记；`Esc` 原样透传；`Ctrl + Alt + .` 全局急停；驱动层全局监听钩子（macOS 只监听 `CGEventTap` / Windows `WH_*_LL`）在检测到真人输入时在驱动内直接让权并释放按键。
- **零阻塞流式体验**：macOS `ScreenCaptureKit` 连续抓屏（显式排除自身悬浮窗）写入无锁共享帧缓冲 + 局部变化过滤；DeepSeek 视觉接口走 inline JPEG SSE 逐行流式执行；本地 `watch_until`（帧差/均色/连续帧）直接在驱动像素缓冲里触发预授权动作；60/120 FPS 异步画布悬浮层。
- **纯音频实时语音 + 三级软暂停打断**：Chromium `AudioWorklet`（开启回声消除/降噪/自动增益）与同源 TTS `GainNode` 播放；Qwen Omni Realtime 纯音频接口（零视频帧）；20 ms 压低播报 → 80 ms 暂停写入 → 附和词/咳嗽静音恢复、停止词取消、新指令递增任务代数作废旧计划。
- **高危操作显式确认**：绑定 `(epoch, 动作, 目标, 内容摘要)`，**超时一律拒绝，绝不自动执行**。

## 目录结构

```text
openspacedive/
├── .env.example           # 环境变量模板（复制为 .env 填入 API Key，切勿提交）
├── docs/
│   ├── DESIGN.md          # 整体设计方案与边界
│   └── PROTOCOL.md        # 主进程与 Rust 驱动的通信与共享内存协议
├── packages/
│   └── core/              # 纯 TypeScript 核心逻辑（CI 强制禁止平台分支）
├── apps/
│   └── desktop/           # Electron 全屏透明悬浮层、AudioWorklet 音频引擎与调度
├── driver/                # 独立 Rust 驱动（openspacedive-driver）
│   └── native/            # macOS ScreenCaptureKit Objective-C 桥接
└── scripts/               # 可移植性检查与跨进程端到端契约测试
```

## 快速开始

```bash
# 1. 配置环境变量（可选，不配也能跑离线测试和演练桩）
cp .env.example .env
# 在 .env 中填入 DEEPSEEK_API_KEY（以及可选的 DASHSCOPE_API_KEY）
# 准备好让 AI 操作真实键鼠时，将 OSD_REAL_INPUT 改为 1

# 2. 安装依赖（若仅跑检查可加 ELECTRON_SKIP_BINARY_DOWNLOAD=1）
npm install

# 3. 编译 Rust 驱动并运行全部检查与跨进程测试
cargo test --manifest-path driver/Cargo.toml
npm run check && npm run build:desktop && npm run test:e2e

# 4. 启动桌面悬浮层
# macOS 实机操控请先打包并签名成独立 .app（固定应用身份，方便在系统设置里正确授权）：
npm run build:mac
npm run run:mac
# 若想让每次打开和重启都自动记住密钥，可放到 ~/.config/openspacedive/.env（chmod 600）
# 仅调试界面或 Windows 本地开发可直接运行：
npm run dev:desktop
```

## 设计文档

- 架构与交互方案：[docs/DESIGN.md](docs/DESIGN.md)
- 驱动通信与帧头协议：[docs/PROTOCOL.md](docs/PROTOCOL.md)

## License

[MIT](LICENSE)
