# 本地项目配置 Schema 参考

SOAR DevFlow 把全部项目私有信息保存在目标业务仓库本地，推荐集中放在 `.soar-devflow/` 目录（同时兼容 `docs/development_management/` 旧目录结构）。所有文件均不含凭据，可安全提交进业务仓库 Git。

## 1. `.soar-devflow/tasks.json`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `project` | 是 | 项目标识名（用于总览标题与眉标） |
| `task_prefix` | 是 | 任务编号前缀，如 `PRJ`、`CORE`、`APP` |
| `profile` | 否 | `lark-cli --profile` 名称；省略时使用 `lark-cli` 默认 profile。`create_task.py` / `sync_tasks.py` 可用 `--profile <name>` 临时覆盖（`--profile ""` 回退默认） |
| `owner_open_id` / `owner_name` | 否 | 默认负责人 `open_id` 与显示名；注意 `open_id` 按飞书应用隔离，切换不同应用对应的 `profile` 建单时须通过 `--assignee` 显式覆盖 |
| `timezone` / `timezone_offset_hours` | 否 | 默认 `Asia/Shanghai` / `8` |
| `tasklist_guid` / `tasklist_url` | 是 | 飞书原生任务清单 GUID 与跳转链接 |
| `base_token` / `base_url` / `table_id` | 是 | 飞书多维表格坐标 |
| `base_node_token` / `base_wiki_url` | 否 | 多维表格迁入知识库后的 Wiki 节点 token 与直达链接 |
| `grid_view_id` / `kanban_view_id` / `stage_view_id` / `priority_view_id` / `gantt_view_id` / `ai_view_id` | 否 | Base 各视图 ID，用于在 HTML5 总览页与顶部视图入口生成直达按钮（兼容旧键名 `ai_gantt_view_id`） |
| `space_id` / `parent_node_token` | 否 | 飞书知识库归档位置（默认个人知识库 `my_library` + 项目总入口节点，避免文档散落云盘根目录） |
| `hub_doc_id` / `hub_node_token` / `hub_url` | 否 | 项目统筹主文档（`<项目名> 研发统筹`）坐标；结果管理文档树（或精选架构文档）与过程任务汇总页作为**平级独立子树**挂载在其子节点下 |
| `document_id` / `document_node_token` / `document_url` | 否 | 项目**过程管理**汇总页文档坐标；多维表格（`base_node_token`）与主任务文档挂在其子节点下，子任务文档自动挂在对应父任务文档 Wiki 节点下（兼容旧键名 `overview_document_id` / `overview_node_token` / `overview_url`） |
| `docs_mode` | 否 | 结果管理文档模式：`"vitepress"`（独立文档站）、`"feishu-wiki"`（本地 Markdown + 飞书结果文档树）或 `"none"` |
| `results_doc_id` / `results_node_token` / `results_url` | 否 | 当 `docs_mode="feishu-wiki"` 时，独立**结果管理文档树**根节点坐标（与 `document_node_token` 严格隔离，严禁混放） |
| `minor_fixes_task_id` / `minor_fixes_guid` / `minor_fixes_url` | 否 | 滚动小修唯一任务与文档坐标 |
| `sections` | 否 | `{ "领域名": "section_guid" }` 映射缓存 |
| `stages` | 否 | 项目阶段有序数组，用于看板排序与配色 |
| `document_visualization` | 否 | `{ enabled, title, eyebrow, marker, default_group, stage_order, stage_colors }` |
| `document_task_sections` | 否 | `{ enabled, active_heading, completed_heading, link_prefix, completed_default_folded }` |
| `allow_multiple_assignees` | 否 | 默认 `false`（发现多人负责人时 fail-closed 报错提醒） |

## 2. `.soar-devflow/notifications.json`

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `mode` | 是 | 必须固定为 `"agent"`（不支持后台定时轮询） |
| `profile` | 否 | `lark-cli` profile（参与本机 `state_path` 的 `destination` 摘要校验；更换 profile 发群通知须配独立 `state_path`） |
| `chat_id` | 是 | 目标飞书/Lark 群 ID（`oc_...`） |
| `tasklist_guid` | 是 | 授权校验用的项目任务清单 GUID |
| `state_path` | 否 | 本机去重状态文件（默认 `~/.local/state/soar-devflow/<prefix>-notify.json`，绝不进 Git） |
| `send_as` | 否 | 默认 `"bot"` |
| `allowed_doc_hosts` | 否 | 允许的任务文档域名白名单，默认包含 `feishu.cn`、`larkoffice.com`、`larksuite.com` |
| `footer_note` | 否 | 群消息底部提示语 |

## 3. `.soar-devflow/docs.json`

结果管理文档配置通过顶层 `mode` 字段区分两种形态（省略 `mode` 时默认 `"vitepress"`，向后兼容旧配置）：

### 3.1 独立文档站模式（`mode: "vitepress"`）

适合大型开源项目或读者远大于作者的场景：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `mode` | 否 | `"vitepress"`（默认值） |
| `site_dir` | 是 | VitePress 源目录（相对项目根，如 `docs/site` 或 `site`） |
| `languages` | 是 | 语言列表，如 `["zh"]` 或 `["zh", "en"]` |
| `root_language` | 否 | 若默认语言直接放在 `site_dir/` 根目录而非 `site_dir/zh/`，填 `"zh"`（与 VitePress `locales.root` 一致） |
| `single_source` | 否 | `{ enabled, allowed_prefixes, allowed_files, check_readme_duplication }` |
| `quality` | 否 | `{ min_chars: { zh: 2500, en: 4000 }, min_stub_chars: 250, require_visual_in: ["guide", "reference"] }` |
| `coverage_file` | 否 | 页面清单路径（相对 `site_dir`，默认 `coverage.json`） |
| `help_map_file` | 否 | 可选 UI 帮助锚点映射路径（如 `help-map.json`） |
| `release_catalog_file` | 否 | 可选发布说明数据源路径（如 `release-catalog.json`） |
| `shots` | 否 | 声明式截图配置 `{ manifest_dir, output_dir, upstream_url, static_dir, routes, theme_storage_key }` |

### 3.2 本地 Markdown + 飞书结果文档树模式（`mode: "feishu-wiki"`）

适合科研课题、内部研发或独立文档站维护成本过高的项目（完整示例见 `skills/soar-devflow-docs/assets/docs.feishu-wiki.example.json`）：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `mode` | 是 | 固定填 `"feishu-wiki"` |
| `local_docs_dirs` | 是 | 仓库内本地 Markdown 源稿目录列表（相对项目根，如 `["docs"]`） |
| `feishu_wiki` | 是 | 飞书结果文档树坐标：`{ profile, space_id, parent_node_token, root_node_token, root_doc_id, root_url, root_title, process_overview_node_token, process_overview_doc_id }` |
| `separation` | 否 | 过程/结果强隔离规则：`{ enforce_separate_from_process: true, disallowed_parent_tokens: ["<过程汇总页 node_token>"] }`；`check_docs.py --check` 会联合 `.soar-devflow/tasks.json` 与 `task_documents.json` 校验结果文档绝不与过程管理树混放 |
| `documents` | 否 | 已同步/登记的结果文档清单数组，每项 `{ local_path, title, category, node_token, doc_id, parent_node_token, url }`，用于定点更新原飞书文档（保护评论区与固定链接）与本地源稿/配图完整性校验 |
