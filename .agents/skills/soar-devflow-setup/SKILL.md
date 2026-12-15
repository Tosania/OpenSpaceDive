---
name: soar-devflow-setup
description: 交互式配置 SOAR DevFlow 大项目开发管理与文档工作流：检查环境、询问结果管理方式（独立 VitePress 文档站 vs 本地 Markdown + 飞书结果文档树）、安装技能、一键创建飞书任务清单/多维表格/看板甘特/汇总页及独立结果文档树或文档站并写入本地配置。
---

# SOAR DevFlow — 交互式安装与初始化

当用户希望在新仓库或已有项目中接入 SOAR DevFlow（或把 GitHub 链接发给 Agent 要求配置整套流程）时，按本流程执行。

## 基本原则

- **先自己查环境，再一次性问清楚**：不要逐题刷屏，也不要替用户瞎猜飞书知识库、群号、任务前缀或文档形态。
- **必问结果管理形态**：第一次配置时**必须明确询问**用户倾向用**独立文档站（VitePress，适合大型开源项目、对外发布、读者远大于作者）**还是**本地 Markdown + 飞书文档树（适合科研课题、内部研发、作者与读者规模相近且不愿维护独立站点）**来维护结果管理文档，不得默认强建文档站。
- **结果文档与过程文档严格分离**：即使过程管理与结果管理都在飞书，也必须建立**两棵平级独立、互不嵌套的飞书文档树**（过程树归「任务汇总与推进总览」，结果树归「技术文档与研究成果」），严禁把长期技术文档塞进任务单，也严禁把任务流水挂进结果树。
- **创建远端飞书资源前先跑 `--dry-run`**：把计划创建的清单、表格、过程汇总页与结果文档树列给用户确认后再正式执行。
- **项目配置存在目标仓库本地**：项目自己的飞书链接、表格 ID 和文档配置都写在目标仓库 `.soar-devflow/` 下；账号登录态由本机 `lark-cli` 管理，不写入 Git。

## 五步初始化剧本

### 第 1 步：环境与仓库预检

在目标项目根目录运行只读检查：
1. 检查目标目录是否为 Git 仓库，以及是否已有 `AGENTS.md` / `CLAUDE.md`、`docs/site/`、`docs/`、`.soar-devflow/` 或 `docs/development_management/`。
2. 检查运行时依赖：
   - `python3 --version`（需 >= 3.10）
   - `node -v` 与 `npm -v`（仅启用 VitePress 文档站或声明式网页截图时需 >= 18）
   - `which lark-cli && lark-cli --version`（启用飞书过程管理或飞书结果文档树时需要；旧版本可用 `lark-cli update` 升级）
   - 若已安装 `lark-cli`，运行 `lark-cli profile list` 检查可用 profile（不打印任何密钥/Token）。
   - 若启用飞书过程管理，顺手检查 `systemctl --user list-timers` 与 `crontab -l` 是否存在遗留的高频（如 5 分钟级）`sync_tasks.py` 定时任务；如有，提醒用户停用或降为每日 1 次兜底，避免耗尽租户月度 API 配额。

### 第 2 步：交互式访谈（一次问清关键偏好）

参考 [访谈问题清单](references/interview-questions.md)，根据预检结果只问尚未明确的问题：
1. **过程管理与结果管理选型（必问）**：
   - **是否启用飞书过程管理**：任务清单 + 多维表格 + HTML5 看板/双时间轴甘特图 + 交付通知？
   - **结果管理（技术文档 / 研究成果）倾向哪种方式**（必问，切勿跳过）：
     - `vitepress`（**独立文档站**）：适合**大型开源项目、对外产品或读者远大于作者**的场景（需要公开阅读、双语校验、全文检索、稳定锚点与自动网页截图），使用仓库 `docs/site/` 单源维护；
     - `feishu-wiki`（**本地 Markdown + 飞书结果文档树**）：适合**科研课题、内部研发或快速迭代项目**（独立文档站构建与维护成本过高），仓库保留本地 Markdown 源稿（如 `docs/`），在飞书知识库建立**独立于过程管理的结果文档树**承接图文阅读与评审；
     - `none`（**暂不启用结果文档模块**）：仅保留过程管理。
2. **项目标识**：项目名称、任务编号前缀（如 `CORE` / `APP` / `BOT`）、Skill 安装位置（当前仓库 `workspace` 或本机全局 `global`）、配置目录（默认 `.soar-devflow/`）。
3. **若启用飞书过程管理**：
   - 使用的 `lark-cli` profile（若尚未安装/登录，先指导用户执行 `npx @larksuite/cli@latest install` 并完成登录）
   - 是**一键新建**飞书全套资源，还是**接入已有**任务清单/多维表格/汇总页？
   - 领域分组名称（如 `架构与内核`、`核心算法`、`接口与工具`、`验证与发布`）与项目阶段列表
   - 知识空间 ID（`space_id`）及父节点 token：**默认自动归档到个人知识库（`my_library`）并自动创建唯一项目根目录文档「`<项目名> 研发统筹`」**，避免文档散落在个人云盘根目录；若要归入团队知识库或既有父节点下，再填写对应 `space_id` / `parent_node_token`；仅当明确不要树形目录时才传 `--personal-drive`
   - 可选交付通知群 `chat_id`（`oc_...`）
4. **若结果管理选择 `vitepress`（独立文档站）**：
   - 语言模式：仅中文还是中英双语（自动检查中英文小标题锚点对齐）？
   - 站点标题、部署路径前缀（如 `/docs/` 或 `/<repo>/`）、是否启用声明式截图工具（Playwright）？
5. **若结果管理选择 `feishu-wiki`（本地 Markdown + 飞书结果文档树）**：
   - 本地 Markdown 源稿目录（默认 `docs`，可按需填多个目录）
   - 飞书结果文档树根节点标题（默认 `<项目名> 技术文档与研究成果`）
   - 归档位置：默认作为「`<项目名> 研发统筹`」下与「任务汇总与推进总览」**平级并列**的子树（或在指定 `docs_space_id` / `docs_parent_node_token` 下独立建树），**严禁**挂在过程汇总页或任何任务文档节点之下。

### 第 3 步：安装 Skills 到目标工作区或全局

```bash
python3 <soar-devflow-repo>/skills/soar-devflow-setup/scripts/install_skills.py \
  --target <target-repo-or-home> \
  --scope workspace   # 或 global
```
脚本会自动把 `soar-devflow-setup`、`soar-devflow-tasks`、`soar-devflow-docs` 安装到 `.agents/skills/` 并为 `.claude/skills/` 创建相对软链接（或安装到全局 `~/.agents/skills/`），避免不同 Agent 宿主重复维护副本。

### 第 4 步：执行一键脚手架与远端初始化

1. **初始化飞书过程管理**（若启用且选择新建）：
   - 先运行 `--dry-run` 展示计划创建的项目总入口文档（`<项目名> 研发统筹`）、任务清单、sections、21+ 列多维表格、5 个看板/甘特视图、含书签卡与快捷导航栏的汇总页、滚动小修任务，以及（当 `--docs-mode feishu-wiki` 时）平级独立的**结果管理文档树根节点**：
     ```bash
     python3 <skills_dir>/soar-devflow-setup/scripts/init_feishu_project.py \
       --spec /tmp/soar-devflow-init.json --dry-run
     ```
     在 spec 中设置 `"docs_mode": "vitepress"`、`"feishu-wiki"` 或 `"none"`（也可通过命令行 `--docs-mode feishu-wiki --local-docs-dir docs` 指定）。
   - 经用户确认后去掉 `--dry-run` 执行：自动在知识库（默认个人知识库 `my_library`）内按树形组织所有文档，写出标准 schema 的 `.soar-devflow/tasks.json`、`.soar-devflow/task_documents.json`、可选的 `.soar-devflow/notifications.json`，并在 `docs_mode="feishu-wiki"` 时同步生成 `.soar-devflow/docs.json`（含过程/结果隔离防线配置），自动完成首轮建行 + 次轮回填，确保书签卡下方立即可见 HTML5 互动总览块（TODO 看板 + 双时间轴甘特图）。**严禁**手工拼写缺字段或自创键名的半成品 `tasks.json`，若接入已有飞书资源须严格对照 [config-schema.md](references/config-schema.md)。
2. **初始化结果文档模块（二选一，如启用）**：
   - **选项 A：`vitepress` 独立文档站**：
     ```bash
     python3 <skills_dir>/soar-devflow-setup/scripts/init_docs_site.py \
       --target <target-repo> \
       --title "<项目名>" \
       --languages zh,en \
       --base /docs/
     ```
     自动生成 `docs/site/`（含中文 MiniSearch、Mermaid、KaTeX、图片灯箱、`coverage.json`、样例教程与说明页）以及 `"mode": "vitepress"` 的 `.soar-devflow/docs.json`。
   - **选项 B：`feishu-wiki` 本地 Markdown + 飞书结果文档树**（若未在步骤 1 中随 `init_feishu_project.py --docs-mode feishu-wiki` 一并创建，或为已有项目单独补建/迁移）：
     ```bash
     python3 <skills_dir>/soar-devflow-setup/scripts/init_feishu_docs.py \
       --target <target-repo> \
       --project "<项目名>" \
       --local-docs-dir docs \
       --dry-run
     ```
     确认预览后去掉 `--dry-run` 执行。脚本会自动读取已有 `.soar-devflow/tasks.json`（若存在），自动把结果树建在与过程汇总页平级的位置并**强校验禁止挂在过程汇总页或任务文档之下**，写出 `"mode": "feishu-wiki"` 的 `.soar-devflow/docs.json`。
3. **写入 `AGENTS.md` / `CLAUDE.md` 极简入口**：
   将 `templates/AGENTS.snippet.md` 的工作流声明追加到目标仓库的 `AGENTS.md`（若已存在则不覆盖既有内容，只追加或更新 SOAR DevFlow 段落）。

### 第 5 步：端到端验收与交付摘要

全部落地后必须真实执行检查并向用户汇报结果：
- 若启用飞书过程管理：`python3 <skills_dir>/soar-devflow-tasks/scripts/sync_tasks.py --dry-run`（以及 `notify_delivery.py --dry-run` 若配置了群通知）
- 若启用结果管理（`vitepress` 或 `feishu-wiki`）：
  - 统一运行 `python3 <skills_dir>/soar-devflow-docs/scripts/check_docs.py --check`（`vitepress` 模式校验单源、链接、锚点与双语一致；`feishu-wiki` 模式校验本地源稿/配图存在性，并强校验结果树与过程管理树严格隔离）
  - 仅在 `vitepress` 模式下再运行 `cd docs/site && npm install && npm run build`
- 输出清晰清单：本地生成的文件路径、飞书清单/多维表格/过程汇总页链接、独立结果文档树链接（或文档站构建状态），以及下一步如何建第一个任务或发布第一篇技术文档。
- **不要为 `sync_tasks.py` 配置分钟级后台定时轮询**：默认采用批次末按需同步；若用户明确希望自动对齐飞书客户端内的手工修改，最多提供每日 1 次 `OnCalendar`（如 `03:00`）兜底或 `lark-cli event consume task.task.update_user_access_v2 --as user` + 防抖方案（见 `soar-devflow-tasks/references/sync-and-quota.md`）。
