---
name: soar-devflow-docs
description: 技术文档与结果管理工作流（支持 VitePress 独立文档站与本地 Markdown + 飞书结果文档树两种模式）。凡编写或更新技术教程 guide、原理说明 reference、接口规范 spec、研究报告、网页截图，或将本地 Markdown 成果同步至飞书结果文档树、执行文档门禁检查时加载本技能，确保单源维护、过程与结果严格隔离及对照源码核实。
---

# SOAR DevFlow — 技术文档与结果管理

面向大项目的技术文档、研究报告与教程写作规范。目标是写出**跟当前源码一致、能照着一步步跑通、配图清楚、没有断链废话**的工程文档。

项目文档配置保存在当前仓库 `.soar-devflow/docs.json`，通过 `mode` 字段区分两种结果管理形态（省略时默认 `"vitepress"`）。如果项目尚未配置，先用技能 `soar-devflow-setup` 询问用户偏好并完成初始化：

| 模式 (`mode`) | 适用项目类型 | 维护与发布方式 |
| --- | --- | --- |
| **`vitepress`**（独立文档站） | **大型开源项目、对外产品、读者远大于作者** | 仓库 `docs/site/` 单源维护 + VitePress 构建发布；精选文档可单源导入飞书阅读 |
| **`feishu-wiki`**（本地 Markdown + 飞书结果文档树） | **科研课题、内部研发、作者与读者规模接近**（维护独立文档站成本过高） | 仓库本地目录（如 `docs/`）维护 Markdown 源稿，在飞书知识库维护**独立的结果管理文档树**承载图文阅读与评审 |

## 两种模式共同遵守的核心原则

### 1. 过程管理与结果管理严格分离（铁律）

- **过程流水**（某天谁提了什么、哪轮改了范围、待办排期、提交与验收记录）只留在飞书过程管理树（见技能 `soar-devflow-tasks`），**绝不写进技术文档正文**。
- **技术成果**（教程、系统原理、参数/接口规范、基准评测与独立研究报告）只留在结果管理区（`vitepress` 模式的 `docs/site/`，或 `feishu-wiki` 模式的本地 Markdown + 独立飞书结果文档树）。
- **即使两者都在飞书（`feishu-wiki` 模式），也严禁混在一起**：结果文档树（`feishu_wiki.root_node_token`）必须与过程汇总页（`tasks.json` 的 `document_node_token`）保持**平级独立、互不嵌套**。严禁把长期技术文档挂到「任务汇总与推进总览」或某个 `[PREFIX-XX]` 任务文档下，也严禁把任务单、多维推进表或滚动小修塞进结果文档树。

### 2. 三类文档，三种读者

| 类别 | 目录 / 分组 | 核心问题 | 写作方式 | 模板 |
| --- | --- | --- | --- | --- |
| **教程** | `guide/` 或「上手指南」 | 我要做 X，一步步怎么操作？ | 任务导向、编号步骤、每步写清预期结果、配带编号标注截图 | [教程 7 段模板](references/tutorial-template.md) |
| **说明 / 报告** | `reference/` 或「原理与研究报告」 | 它是怎么设计的？逻辑对不对？评测指标与局限是什么？ | 设计边界、公式与坐标系、Mermaid/SVG 数据流或实测图表、参数表、源码路径、复现验证、已知局限 | [说明 8 段模板](references/reference-template.md) |
| **规范** | `spec/` 或「参数与接口规范」 | 接口、协议、字段约定是什么？ | 写准字段、状态流转与报错语义，小标题加固定 `{#id}` 锚点（文档站双语保持对齐） | [规范约定](references/spec-conventions.md) |

教程每节末尾链接“原理见 `reference/...`”，说明页给出“操作见 `guide/...`”，双向互链但不重复铺陈同一段内容。

### 3. 事实纪律与可读性

1. **逐项对照源码与配置核实**：每个参数默认值、CLI 标志、行为与限制必须对照当前代码核对并给出文件路径；旧文档与实现冲突时以当前代码为准，并在说明页“核查发现”中如实记录。
2. **诚实标注状态，润色不改原意**：未验收、近似实现、已知缺陷与实测失败记录必须完整保留，绝不把“已接通”写成“已验收”，也不在润色时加入无出处的夸大修饰（如“彻底”“完美”“零误差”“生产就绪”等）；无法核实的内容标“待核实”。
3. **结论先行、自然可读**：开篇第一段说清这是什么、谁用、当前状态；复杂机制先讲工程/物理直觉再给公式与源码位置，用平实连贯段落，拒绝电报式短句堆砌。
4. **去套话与生造词**：不在正文反复堆砌免责套话（如“XX 不能代表 YY，也不能说明 ZZ”）或过程日期批注，真实限制在对应处写清一次即可；专有名词遵循中文学界通行构词习惯，不逐字生造直译词，必要时首次出现括号附代码原名。
5. **宽表克制**：表格一般不超过 4–5 列，长解释与长代码路径移到表下方列表。

---

## 模式一：独立文档站（`mode: "vitepress"`）

- **单一事实源**：教程、系统说明、接口/协议与配置定义**只在 `site_dir`（默认 `docs/site/`）维护一次**；双语页面互为完整译文，不算重复，严禁用 `@include` 引用另一语言文件充数。站外只保留目录 `README.md`、仓库社区文件、过程/验证证据目录以及 1–3 行旧路径指针；站点正文不得直接复制粘贴 README 段落。
- **避开 Vue 模板陷阱**：VitePress 将 Markdown 编译为 Vue 模板，正文中类似 `<stage>`、`<store>余量` 的裸尖括号占位符会导致构建失败，务必写成行内代码 `` `<stage>` `` 或 `&lt;stage&gt;`。
- **自动页面截图与编号标注**：在 `shots/*.json` 中配置目标页面、裁剪区域与编号标注，运行脚本用无头浏览器自动生成到 `public/shots/<id>.png`（只读代理自动拦截写请求，不改后端状态）。用法见 [截图清单规范](references/shot-manifest.md)。
- **提交前强制门禁**：
  ```bash
  python3 <skills_dir>/soar-devflow-docs/scripts/check_docs.py --check
  cd <site_dir> && npm run build
  ```
  检查内容包括：单源规则、README 防抄袭、Vue 未闭合标签、中英 `translationKey`/`sourceRevision` 与显式锚点 `{#id}` 完全一致、正文最小字数、教程/说明必有配图或 Mermaid/SVG、图片与站内链接有效性、以及可选的 `help-map.json` 校验。

---

## 模式二：本地 Markdown + 飞书结果文档树（`mode: "feishu-wiki"`）

当项目为科研课题或内部研发、读者与作者规模接近、独立文档站维护成本过高时采用本模式：

1. **本地源稿 + 飞书结果树双形态协同**：
   - 本地仓库目录（`.soar-devflow/docs.json` 的 `local_docs_dirs`，如 `docs/`）保存纯净、可 diff、随代码提交的 Markdown 源稿与本地配图；
   - 飞书知识库中独立的结果文档树（`feishu_wiki.root_node_token`）保存同步发布后的图文在线文档，供团队阅读、评论与跨部门共享。
2. **禁止与过程管理树混放**：
   - 结果文档树的子节点只能挂在 `feishu_wiki.root_node_token`（或其下的专题分组节点）之下；
   - **严禁**挂到 `tasks.json` 的 `document_node_token`（过程汇总页）或任何 `[PREFIX-XX]` 任务文档之下；
   - 任务单文档只需记录任务过程、改动提交与验证证据，并在文档中链接到结果文档树中的正式页面及本地 Markdown 路径。
3. **发布与更新规范**：
   - 首次发布可在结果树下建节点后通过 `lark-cli drive +import` 或 `export_feishu.py` + `lark-cli docs +update` 写入，并在文首注明仓库源路径；含本地图片时通过 `lark-cli docs +media-insert` 显式传入图片原始像素宽高，发布后回读核查无缩略图异常；
   - 更新已有结果文档时**必须复用原文档**（依据 `.soar-devflow/docs.json` 的 `documents` 索引定位原 `doc_id` / `node_token`），保护远端人工批注与固定 `/wiki/` 链接，禁止每次改稿新建同名副本；
   - 每次新增或更新结果文档后，把 `{ local_path, title, category, node_token, doc_id, parent_node_token, url }` 登记到 `.soar-devflow/docs.json` 的 `documents` 列表，并在结果树根目录维护清晰的专题导航索引。
4. **提交前强制门禁**：
   ```bash
   python3 <skills_dir>/soar-devflow-docs/scripts/check_docs.py --check
   ```
   在 `feishu-wiki` 模式下，脚本会自动校验：结果树坐标完整、与同仓 `tasks.json` / `task_documents.json` 的过程管理树**零重叠/零错挂**、所有已登记的本地 Markdown 源稿及文内相对路径图片真实存在且非空（无需 Node.js 与 VitePress 构建）。
