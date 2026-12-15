# OpenSpaceDive

开源、跨平台（macOS / Windows）、低延迟的流式桌面协作与操控工具。你可以一边看着屏幕一边说话让它干活，随时插话改口，随时动一下鼠标键盘把它叫停接管；**不区分“办公模式 / 游戏模式”**，同一套能力既能处理文档表格，也能辅助游玩策略、回合或挂机类游戏。

> 当前处于 **Day 0 / Day 1 基础骨架阶段**：TypeScript 核心调度与安全逻辑、Rust 独立驱动骨架及跨平台协议、Electron 桌面外壳与 CI 已搭好并可离线测试；真实屏幕采集、实时语音接入与 Windows 驱动叶子按计划分阶段补齐。

## 目录结构

```text
openspacedive/
├── docs/
│   ├── DESIGN.md          # 用大白话写清楚的整体设计方案与边界
│   └── PROTOCOL.md        # Electron 主进程与 Rust 驱动之间的通信协议
├── packages/
│   └── core/              # 纯 TypeScript 核心逻辑（禁止出现平台分支）
├── apps/
│   └── desktop/           # Electron 桌面外壳（悬浮提示、音频回声消除承载）
├── driver/                # 独立 Rust 驱动（openspacedive-driver：抓屏、键鼠、看门狗）
└── scripts/               # 仓库级检查脚本
```

## 快速检查

```bash
# TypeScript 检查与单元测试（核心包，无重型依赖）
npm run check

# Rust 驱动编译与测试（含“主进程断开自动松键”集成测试）
cargo test --manifest-path driver/Cargo.toml
```

## 设计文档

- 架构与交互方案：[docs/DESIGN.md](docs/DESIGN.md)
- 驱动通信与帧头协议：[docs/PROTOCOL.md](docs/PROTOCOL.md)

## License

[MIT](LICENSE)
