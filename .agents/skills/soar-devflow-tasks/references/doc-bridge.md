# 过程管理与结果文档的分工、双树隔离与同源桥接

写一份源稿，按读者和用途呈现，同时把**“每天变动的过程记录”**与**“长期沉淀的技术成果”**彻底分开，既避免两份正文不同步的腐烂，也防止过程单把正式技术文档淹没。

## 两种结果管理形态如何选？

在首次配置（`soar-devflow-setup`）时，应先结合项目读者规模与维护成本二选一（配置写入 `.soar-devflow/docs.json` 的 `mode` 字段）：

| 维度 | 模式 A：独立文档站（`vitepress`） | 模式 B：本地 Markdown + 飞书结果文档树（`feishu-wiki`） |
| --- | --- | --- |
| **适用项目** | **大型开源项目、对外产品、读者数量远大于作者** | **科研课题、内部研发、快速迭代项目（读者与作者规模相近）** |
| **结果文档维护方式** | 仓库 `docs/site/` 单源维护 + VitePress 构建发布（支持中英双语、全文检索与自动网页截图） | 仓库本地目录（如 `docs/`）保留简洁 Markdown 源稿，在飞书知识库维护**独立的结果管理文档树** |
| **飞书中的技术阅读** | 仅精选架构/算法文档由仓库源稿同源导入飞书 | 全部沉淀的架构说明、参数规范、基准评测与专题报告均归档在飞书独立结果树中 |
| **与过程管理的关系** | 过程在飞书任务树，结果在仓库文档站（物理分离） | **过程与结果都在飞书，但必须是平级并列、互不嵌套的两棵独立文档树（逻辑与节点强隔离）** |

## 三类内容的分工

1. **过程与讨论 → 飞书过程管理树（`任务汇总与推进总览` 下）**
   每任务唯一主文档集中需求、用户原话、进度、反馈、版本、提交与验收证据；日常小修记入滚动小修文档，不零碎建单。
2. **完整技术阅读与研究成果 → 结果管理区（按 `.soar-devflow/docs.json` 的 `mode`）**
   - `vitepress` 模式：教程（`guide/`）、原理与设计说明（`reference/`）、接口与协议规范（`spec/`）只以仓库 `docs/site/` 为唯一维护源（见技能 `soar-devflow-docs`）。任务编号和过程流水不塞进技术正文；任务主文档链接到对应技术页面或锚点。
   - `feishu-wiki` 模式：仓库本地目录（如 `docs/`）维护 Markdown 源稿，飞书独立结果文档树（`results_node_token`）作为在线图文阅读与批注入口。任务主文档只留过程证据与指向结果文档树的链接，不把长期报告埋进任务单。
3. **同源导出 / 同步，禁止手写两份同义稿**
   无论是 `vitepress` 模式的精选飞书阅读，还是 `feishu-wiki` 模式的常规结果文档发布，都以仓库 Markdown 为源稿导入或更新飞书在线文档，不在两处各写一套互相脱节的正文。

## Markdown 同源导入与更新飞书

1. **默认路径（整份导入 docx）**：
   ```bash
   lark-cli drive +import --file ./docs/architecture.md --type docx --name "系统架构设计" --as user --profile <profile>
   ```
   如需归档到知识库结果树，再执行 `lark-cli wiki +move --obj-type docx --obj-token <token> --target-space-id <space_id> --target-parent-token <results_parent_node>`。
2. **含 Mermaid 图表需要原生白板时**：
   使用配套脚本将纯净 Markdown 子集转为 Lark DocxXML（Mermaid 代码块自动转为 `<whiteboard type="mermaid">`）：
   ```bash
   python3 <skills_dir>/soar-devflow-tasks/scripts/export_feishu.py ./source.md --output /tmp/doc.xml
   lark-cli docs +create --doc-format xml --content @/tmp/doc.xml --as user --profile <profile>
   ```
   若文档包含本地高清图片，使用 `lark-cli docs +media-insert` 显式传入图片原始像素宽高，并在发布后回读核查无缩略图异常。
3. **更新已有在线文档**：
   导入命令会创建新文档；更新既有结果文档时应依据 `.soar-devflow/docs.json` 复用原 `doc_id` / `node_token` 定点更新差异，保护远端人工修改、评论区与固定 `/wiki/` 链接，不重复创建同名副本。在文档顶部注明仓库源路径（`vitepress` 模式还可附源提交哈希与在线文档站入口）。

## 飞书知识库树形归档与双树隔离规范（防散落 & 防混放）

严禁把汇总页、多维表格、技术文档与任务主文档平铺散落在个人云盘根目录；更严禁把**结果管理文档**塞进**过程管理任务树**。

### 结构一：`feishu-wiki` 模式（本地 Markdown + 飞书结果文档树）

项目根目录文档下**显式分叉为两棵平级独立、互不嵌套的子树**（若结果文档希望放进团队共享知识库，也可将右侧结果树独立挂到团队 `docs_space_id` 下，与过程树通过链接互通）：

```text
📄 <项目名> 研发统筹（项目总入口父节点：hub_node_token）
├── 📚 <项目名> 技术文档与研究成果（结果管理树：results_node_token，对应仓库 docs/ 本地 md）
│   ├── 1. 上手指南与环境配置
│   ├── 2. 系统架构、算法原理与参数规范
│   └── 3. 基准评测与专题研究报告（图文/实验结论，不含任务流水）
└── 📊 <项目名> 任务汇总与推进总览（过程管理树：document_node_token，含书签卡 + HTML5 看板/甘特 + 原生任务块）
    ├── 📋 <项目名> 研发推进表（Base 多维表格，base_node_token）
    ├── [<PREFIX>-00] 小修小补与日常维护滚动记录
    └── [<PREFIX>-01] ~ [<PREFIX>-NN] 主任务唯一文档（只放过程证据，链接到上方结果树）
        └── [<PREFIX>-01A] ~ [<PREFIX>-01Z] 对应子任务唯一文档（挂在父任务文档节点下）
```

### 结构二：`vitepress` 模式（独立文档站 + 精选导入飞书）

```text
📄 <项目名> 研发统筹（项目总入口父节点：hub_node_token）
├── 📐 <项目名> 系统架构与设计（从 docs/site/ 单源导出的精选技术文档，与过程汇总页平级）
└── 📊 <项目名> 任务汇总与推进总览（过程管理树：document_node_token）
    ├── 📋 <项目名> 研发推进表（Base 多维表格，base_node_token）
    ├── [<PREFIX>-00] 小修小补与日常维护滚动记录
    └── [<PREFIX>-01] ~ [<PREFIX>-NN] 主任务唯一文档
        └── [<PREFIX>-01A] ~ [<PREFIX>-01Z] 对应子任务唯一文档
```

### 隔离铁律与自动校验

- **禁止跨树混挂**：
  - 过程汇总页 `document_node_token` 下**只允许**挂载多维推进表、滚动小修与 `[PREFIX-XX]` 任务文档；
  - 结果文档树 `results_node_token` 下**只允许**挂载沉淀后的技术文档、规范与研究报告；
  - `init_feishu_project.py` / `init_feishu_docs.py` 与 `check_docs.py --check` 均会自动阻断将 `results_node_token` 设成或挂入 `document_node_token`（及 `task_documents.json` 中任一任务文档）的错误配置。
- **汇总页标准头部结构**：顶部放置指向原生任务清单的 `<bookmark>` 卡片 → 紧随唯一一块 HTML5 互动总览（`render_overview.py` 优先锚定 `<bookmark>` 下方插入） → 快捷导航行 → 结果文档入口说明（`vitepress` 模式指向 `docs/site/`，`feishu-wiki` 模式指向平级独立的飞书结果树与本地 `docs/`） → 待办/已完成自动折叠说明 → `待办` / `已完成` 分区。
- **自动归位**：`.soar-devflow/tasks.json` 写齐 `space_id`、`parent_node_token` 与 `document_node_token` 后，`create_task.py` 每次新建主任务都会把任务主文档挂到「任务汇总与推进总览」子节点下，新建子任务（`--parent-guid`）自动挂到对应父任务文档的 Wiki 节点下，绝不会污染结果管理树。
- **存量散落文档整理**：若既有项目文档曾建在个人云盘根目录，先解析目标知识库 `space_id`（个人库查 `wiki spaces get --params '{"space_id":"my_library"}'`），创建 `<项目名> 研发统筹` 根节点，再用 `lark-cli wiki +move` 把结果文档树与过程汇总页平级挂到根节点下、把多维表格与主任务文档挂到汇总页子节点下（或执行 `sync_tasks.py --reconcile-wiki-tree --dry-run` 审计归位任务树），最后回写 `.soar-devflow/tasks.json`、`task_documents.json` 与 `docs.json`。
