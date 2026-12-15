# 驱动通信与共享内存协议（v0.1）

这份文档定义了 Electron 主进程（`packages/core`）与独立 Rust 驱动（`openspacedive-driver`）之间的唯一契约。

- **控制与事件通道**：通过标准输入/输出（`stdin` / `stdout`）传输 **NDJSON**（每行一个合法 UTF-8 JSON 对象，以 `\n` 结尾）。日志统一输出到 `stderr`，禁止污染 `stdout`。
  - *Windows 单独提权模式（后续阶段）*：使用同一套 NDJSON 帧格式，底层传输改为带随机校验令牌的 Named Pipe，并通过监听父进程句柄退出触发全键释放。
- **画面帧通道**：共享内存（最新帧槽），避免把大图片反复序列化进 JSON。
- **断连兜底**：只要驱动在 `stdin` 读到 EOF（或父进程退出），必须在退出进程前调用 `release_all()` 释放全部已按住的鼠标键和键盘键。

---

## 1. 请求（主进程 → 驱动）

每条请求都是一行 JSON：

```json
{ "id": 1, "method": "hello", "params": {} }
```

### 方法清单

| 方法 | 说明 | 关键参数 |
|---|---|---|
| `hello` | 握手并获取能力 | `{}` |
| `set_epoch` | 递增或设置任务代数；所有低于当前 `epoch` 的写动作都会被拒绝 | `{ "epoch": number }` |
| `gate_pause` | 软暂停写操作（保留计划，不递增 `epoch`） | `{ "reason": string }` |
| `gate_resume` | 恢复写操作（仅允许从软暂停恢复；若已被让权或急停需明确调用 `yield_clear`） | `{}` |
| `yield_clear` | 人工接管或急停后，明确恢复写入前先校验并清除锁定 | `{ "epoch": number }` |
| `emergency_stop` | 立即硬停：递增内部锁定、取消所有 `watch_until`、释放全部按住的键 | `{ "reason": string }` |
| `release_all` | 立即释放全部已按住的鼠标键与键盘键 | `{}` |
| `act` | 执行单个键鼠动作（受 `epoch`、门禁、前台权限保护） | `{ "epoch": number, "action": DriverAction }` |
| `renew_hold` | 延长指定已按住按键的超时时间 | `{ "code"?: string, "button"?: "left"|"right"|"middle", "ttl_ms": number }` |
| `watch_add` | 注册一次性区域盯梢（`watch_until`） | `{ "watch_id": string, "epoch": number, "roi": Rect, "predicate": WatchPredicate, "ttl_ms": number, "on_hit"?: "wake" | DriverAction }` |
| `watch_cancel` | 取消指定盯梢 | `{ "watch_id": string }` |
| `capture_start` | 启动原生抓屏（写入共享帧文件，排除自身悬浮窗 PID/WindowID） | `{ "fps"?: number, "max_edge"?: number, "heartbeat_ms"?: number, "exclude_pids"?: number[], "exclude_wids"?: number[] }` |
| `capture_stop` | 停止原生抓屏 | `{}` |
| `capture_info` | 查询抓屏状态与共享帧文件路径 | `{}` |
| `request_permissions` | 触发系统官方权限请求并将应用注册到系统设置列表（macOS：`accessibility`/`input_monitoring`/`screen`/`all`） | `{ "kind"?: string }` |
| `held_state` | 查询当前按住的键与门禁状态 | `{}` |
| `shutdown` | 释放所有按键并优雅退出 | `{}` |

### `DriverAction`

所有物理按键 `code` 统一采用 W3C `KeyboardEvent.code`（如 `"KeyW"`、`"Space"`、`"ArrowUp"`、`"ControlLeft"`）。
坐标单位统一为**物理像素**（`x`, `y`）；默认点击与短按时长 `hold_ms = 50`。

- `{ "kind": "move_to", "x": number, "y": number }`
- `{ "kind": "move_by", "dx": number, "dy": number }`
- `{ "kind": "click", "x"?: number, "y"?: number, "button": "left"|"right"|"middle", "count"?: number, "hold_ms"?: number }`
- `{ "kind": "drag_to", "x1": number, "y1": number, "x2": number, "y2": number, "button"?: "left"|"right"|"middle", "steps"?: number, "step_ms"?: number }`
- `{ "kind": "drag_by", "dx": number, "dy": number, "button"?: "left"|"right"|"middle" }`
- `{ "kind": "scroll", "dx": number, "dy": number, "x"?: number, "y"?: number }`（单位为**像素**，范围 `[-2400, 2400]`；`dy < 0` 向下滚动、`dy > 0` 向上滚动，`dx < 0` 向左、`dx > 0` 向右；macOS 使用 `kCGScrollEventUnitPixel` 并自动补偿系统自然滚动方向，Windows 按 `120 WHEEL_DELTA ≈ 100 px` 换算）
- `{ "kind": "mouse_down", "button": "left"|"right"|"middle", "x"?: number, "y"?: number, "ttl_ms"?: number }`
- `{ "kind": "mouse_up", "button": "left"|"right"|"middle", "x"?: number, "y"?: number }`
- `{ "kind": "key_tap", "code": string, "hold_ms"?: number }`
- `{ "kind": "key_chord", "codes": string[], "hold_ms"?: number }`
- `{ "kind": "key_down", "code": string, "ttl_ms"?: number }`
- `{ "kind": "key_up", "code": string }`
- `{ "kind": "type_text", "text": string }`

---

## 2. 响应（驱动 → 主进程）

成功：

```json
{ "type": "response", "id": 1, "ok": true, "result": { ... } }
```

失败：

```json
{ "type": "response", "id": 1, "ok": false, "error": { "code": "STALE_EPOCH", "message": "..." } }
```

### 标准错误码

- `STALE_EPOCH`：请求的 `epoch` 小于驱动当前 `epoch`（旧模型结果到达，已安全丢弃）。
- `GATE_PAUSED`：写操作门禁处于软暂停状态。
- `GATE_YIELDED`：用户已接管输入，必须等用户恢复。
- `GATE_STOPPED`：处于急停锁定状态。
- `PERMISSION_DENIED`：缺少系统输入权限（如 macOS 未授予辅助功能），驱动拒绝静默丢弃事件。
- `ELEVATION_REQUIRED`：Windows 前台窗口权限高于驱动，拒绝注入。
- `INVALID_PARAMS`：参数缺失、越界或未知键码。
- `UNSUPPORTED`：当前平台尚未实现该能力。
- `BACKEND_ERROR`：底层系统 API 调用失败。

---

## 3. 主动事件（驱动 → 主进程）

```json
{ "type": "event", "event": "user_yield", "ts_ms": 12345, "data": { ... } }
```

| 事件名 | 说明 |
|---|---|
| `user_yield` | 检测到真人无标记输入，驱动已自动锁闸并释放全部按键 |
| `emergency_stop` | 检测到 `Ctrl+Alt+.`，驱动已硬停并释放全部按键 |
| `hold_expired` | 某按键超过 `ttl_ms` 未续租，驱动已自动松开 |
| `released_all` | 批量释放完成，附带已释放的键名列表 |
| `watch_hit` | `watch_until` 命中（并说明是否已触发预授权动作） |
| `watch_expired` | `watch_until` 超时结束 |
| `frame_ready` | 共享内存已写入新帧，附带 `seq`、`width`、`height`、`changed_rect` |

---

## 4. 共享内存帧头布局（小端序，64 字节）

| 偏移 | 大小 | 类型 | 说明 |
|---:|---:|---|---|
| 0 | 4 | `u32` | 魔数 `0x4F534446`（`"OSDF"`） |
| 4 | 4 | `u32` | 协议版本号（`1`） |
| 8 | 8 | `u64` | 帧序号 `seq`（奇数表示正在写入，偶数表示稳定可读，无锁双读校验） |
| 16 | 8 | `u64` | 单调时间戳（微秒） |
| 24 | 4 | `u32` | 宽度（像素） |
| 28 | 4 | `u32` | 高度（像素） |
| 32 | 4 | `u32` | 像素格式（`1 = BGRA8`, `2 = RGBA8`） |
| 36 | 4 | `u32` | 变化区域 `changed_x` |
| 40 | 4 | `u32` | 变化区域 `changed_y` |
| 44 | 4 | `u32` | 变化区域 `changed_w`（`0` 表示心跳帧/无变化） |
| 48 | 4 | `u32` | 变化区域 `changed_h` |
| 52 | 4 | `u32` | 每行字节数 `stride` |
| 56 | 8 | `u64` | 保留字段（置 `0`） |

偏移 `64` 起为连续像素数据。
