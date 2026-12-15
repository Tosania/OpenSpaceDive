# 同步频率、API 配额与多 Profile 管理

## 为什么禁止高频定时轮询 `sync_tasks.py`

飞书/Lark `task/v2` 的任务清单列表接口（`tasklists.tasks`）仅返回任务摘要（`guid`、`summary`、`completed_at`、`start`、`due`、`members`、`subtask_count`），不包含 `updated_at`、`dependencies`、`tasklists`（所属分组）与 `description`。因此每次全量运行 `sync_tasks.py` 需要执行：

1. `tasklists.tasks`（按 100 条分页拉取顶层任务）
2. **每个任务/子任务各一次 `task.tasks.get`（`O(N)`）**，以及每个带子任务的父任务一次 `subtasks.list`
3. `sections.list`（拉取领域分组）
4. `base +record-list` 读取全表 + `base +record-batch-update` 回写镜像列
5. `reconcile_sections.py` 拉取一次汇总页（`docs +fetch --detail full`）以校验「待办/已完成」分区（`render_overview.py` 已有本机 checksum 缓存，内容未变时会直接跳过文档读取与渲染）

这意味着在 ~150 个任务规模下，**单次同步至少触发 ~160+ 次调用**（含子任务列表与分页更高）。若配置为每 5 分钟轮询（约 280+ 次/天），即使任务完全无变化也会在短时间内消耗大量调用次数，极易触达飞书租户月度 API 配额上限（错误码 `99991403`）。

## 推荐同步策略

| 策略 | 适用场景 | 后台调用消耗 | 说明 |
| --- | --- | --- | --- |
| **按需同步（默认）** | 绝大多数项目（推荐） | **0** | 仅在新建、完成、改期、分组或依赖变更后的批次末尾，由当前 Agent 跑一次 `sync_tasks.py` |
| **每日 1 次兜底（可选）** | 经常在飞书客户端手工勾选/改期任务 | 约 `30 × 单次调用` / 月 | 最多配置**每日 1 次** `OnCalendar`（如 `03:00` + 随机抖动）；不要使用 `OnUnitActiveSec=5min` 或 `OnBootSec` |
| **事件驱动 / 被动同步（可选）** | 希望近实时同步手工修改且避免空转 | 仅在任务真变动时触发 | 依赖 `lark-cli >= 1.0.101` 的 `event consume task.task.update_user_access_v2 --as user`（需在开放平台启用并发布该事件），并配合防抖（如 60 秒合并多次事件）与每日兜底 |

### 可选：每日 1 次 `systemd --user` 兜底模板

`~/.config/systemd/user/project-task-sync.timer`：

```ini
[Unit]
Description=Refresh project Feishu development plan once daily at 03:00

[Timer]
OnCalendar=*-*-* 03:00:00
RandomizedDelaySec=2min
AccuracySec=1min
Unit=project-task-sync.service

[Install]
WantedBy=timers.target
```

启用与核验：

```bash
systemctl --user daemon-reload
systemctl --user enable --now project-task-sync.timer
systemctl --user list-timers project-task-sync.timer
```

> 切勿设置 `Persistent=true` 或 `OnUnitActiveSec=5min` / `1h` 等高频周期（除非任务数极少或已确认租户配额充足）。若在旧环境中发现分钟级同步 timer 或 `crontab`，请先降频或停用。

### 可选：被动事件驱动提示

- 检查前置条件（只读，不产生副作用）：
  ```bash
  lark-cli event consume task.task.update_user_access_v2 --as user --dry-run
  ```
- 在 `systemd` 等无终端环境中运行无界 `event consume` 时，须保持 stdin 持续打开（例如 `< <(tail -f /dev/null)`），否则进程会因 EOF 立即优雅退出；事件流下游应做 **30–60 秒防抖合并**再触发 `sync_tasks.py`，并保留每日 1 次兜底以防断连漏事件。
- 跨租户共享任务的事件推送行为需在目标环境实测确认。

## 遇到 `99991403`（月度 API 配额上限）时的处理

飞书/Lark 的 `99991403`（`This month's API call quota has been exceeded`）通常按**整个租户/企业**汇总统计所有企业自建应用的月度调用量（自然月 1 日重置）。遇到时按以下顺序排查：

1. **立即停止盲目重试**，排查本机 `systemctl --user list-timers`、`crontab -l` 及自动化脚本，先停用或降频高频轮询（尤其是分钟级 `sync_tasks.py`）。
2. 如为团队正式使用，在飞书管理后台 **费用中心 → 权益数据** 核对真实调用量与来源，必要时评估升级租户版本。
3. 未能写入远端时，保留任务未完成状态，把待补录的提交与验收摘要先记录给用户，待配额恢复后补录并跑一次 `sync_tasks.py`。

## 多 `lark-cli` Profile 与跨租户协作注意事项

- 账号凭据始终由本机 `lark-cli` 管理（`~/.lark-cli/`），**绝不提交进 Git**。可用 `lark-cli update` 保持 CLI 为新版，`lark-cli profile list` 查看本机已有 profile。
- **临时指定 profile**：`create_task.py`、`sync_tasks.py`、`init_feishu_project.py` 与 `init_feishu_docs.py` 均支持 `--profile <name>`（传入 `--profile ""` 时回退到 `lark-cli` 当前默认 profile），无需修改已提交的 `.soar-devflow/tasks.json`。
- **无缝切换默认 profile 名称**：若需整体切换而不改动仓库配置，可用 `lark-cli profile rename <old> <backup>` 与 `lark-cli profile rename <new> <old>` 对调（随时可逆）。
- **`notify_delivery.py` 的去重绑定**：`notify_delivery.py` 会将 `(profile, chat_id, tasklist_guid)` 一并写入本地状态文件的 `destination` 摘要；更换 `profile` 发群通知时须使用对应的 `notifications.json` 与独立 `state_path`。
- **跨租户外部协作（使用另一个租户的已授权 profile）的 3 项平台约束**：
  1. **权限需逐树/逐清单授予「可编辑」**：过程管理总览页（含子页面，覆盖任务文档与挂接其下的多维表格）、独立结果文档树（若启用 `feishu-wiki`）、以及飞书原生任务清单必须分别授权给该外部协作者账号；按单节点外部分享时 `wiki/v2/spaces/get` 返回无权属正常现象，不影响已授权节点读写。
  2. **通知群须为外部群**：原租户内部群 `chat_id` 对跨租户账号/机器人会返回 `232010`（`Operator and chat can NOT be in different tenants.`），需转为外部群或新建外部群后更新 `notifications.json`。
  3. **`open_id` 按应用隔离**：`tasks.json` 中的 `owner_open_id` 仅在原应用下有效；切换不同应用对应的 profile 执行 `create_task.py` 时，请用 `--assignee <open_id>` 显式传入目标应用视角下的 `open_id`（或留空后在飞书手动指派）。
