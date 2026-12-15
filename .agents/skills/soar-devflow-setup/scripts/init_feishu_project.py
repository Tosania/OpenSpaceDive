#!/usr/bin/env python3
"""Bootstrap a complete Feishu/Lark project setup for SOAR DevFlow.

Creates:
1. Native tasklist + domain sections
2. Structured Base table (21 standard columns) + 5 views (Status/Stage/Priority Kanban + AI/Delivery Gantt)
3. Overview document with active/completed H1 + category H2 sections (moved into Wiki if space_id given)
4. Rolling minor-fix task (<PREFIX>-00) + its unique task document
5. Local config files (.soar-devflow/tasks.json, task_documents.json, optional notifications.json)

Always run with --dry-run first to inspect planned resources before creating them.
"""
import argparse
from datetime import datetime, timedelta, timezone
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time

SCRIPT_DIR = Path(__file__).resolve().parent
if str(SCRIPT_DIR) not in sys.path:
    sys.path.insert(0, str(SCRIPT_DIR))

from init_feishu_docs import (
    DEFAULT_LOCAL_DOCS_DIRS,
    assert_separate_from_process,
    build_feishu_docs_config,
    build_results_root_xml,
)

DEFAULT_SECTIONS = ["架构与内核", "核心业务", "接口与工具", "验证与发布"]
DEFAULT_STAGES = [
    "阶段一·基线与架构",
    "阶段二·核心能力",
    "阶段三·集成与验收",
    "日常·滚动维护",
]
VALID_DOCS_MODES = ("vitepress", "feishu-wiki", "none")


def _normalize_local_docs_dirs(spec: dict) -> list[str]:
    raw = spec.get("local_docs_dirs")
    if isinstance(raw, list) and raw:
        cleaned = [str(x).strip().strip("/") for x in raw if str(x).strip()]
        if cleaned:
            return cleaned
    raw_str = spec.get("local_docs_dir")
    if isinstance(raw_str, str) and raw_str.strip():
        cleaned = [x.strip().strip("/") for x in raw_str.split(",") if x.strip()]
        if cleaned:
            return cleaned
    return list(DEFAULT_LOCAL_DOCS_DIRS)


def slugify(value: str) -> str:
    slug = re.sub(r"[^a-z0-9]+", "-", value.lower()).strip("-")
    return slug or "project"


def build_base_fields(stages: list[str]) -> tuple[list[dict], list[dict]]:
    """Return (initial_fields, link_fields) matching lark-cli +base-create / +field-create schema."""
    stage_options = [{"name": s} for s in stages]
    initial = [
        {"name": "任务", "type": "text"},
        {"name": "编号", "type": "text"},
        {"name": "Task GUID", "type": "text"},
        {"name": "任务已完成", "type": "checkbox"},
        {
            "name": "执行状态",
            "type": "select",
            "multiple": False,
            "default_value": ["未开始"],
            "options": [
                {"name": "未开始", "hue": "Gray", "lightness": "Lighter"},
                {"name": "进行中", "hue": "Blue", "lightness": "Light"},
                {"name": "待人工验收", "hue": "Orange", "lightness": "Light"},
                {"name": "阻塞", "hue": "Red", "lightness": "Light"},
                {"name": "已完成", "hue": "Green", "lightness": "Light"},
            ],
        },
        {
            "name": "阶段",
            "type": "select",
            "multiple": False,
            "options": stage_options,
        },
        {"name": "领域分类", "type": "text"},
        {
            "name": "优先级",
            "type": "select",
            "multiple": False,
            "options": [
                {"name": "P0·架构前置", "hue": "Purple", "lightness": "Light"},
                {"name": "P1·近期目标", "hue": "Orange", "lightness": "Light"},
                {"name": "P2·后续迭代", "hue": "Blue", "lightness": "Light"},
                {"name": "P3·外部依赖", "hue": "Gray", "lightness": "Lighter"},
            ],
        },
        {
            "name": "层级",
            "type": "select",
            "multiple": False,
            "options": [
                {"name": "主任务", "hue": "Blue", "lightness": "Lighter"},
                {"name": "子任务", "hue": "Turquoise", "lightness": "Lighter"},
            ],
        },
        {"name": "负责人", "type": "user", "multiple": False},
        {"name": "计划开始", "type": "datetime", "style": {"format": "yyyy-MM-dd"}},
        {"name": "计划截止", "type": "datetime", "style": {"format": "yyyy-MM-dd"}},
        {"name": "AI开发估算小时", "type": "number", "style": {"type": "plain", "precision": 1}},
        {"name": "AI工时范围", "type": "text"},
        {"name": "AI计划开始", "type": "datetime", "style": {"format": "yyyy-MM-dd HH:mm"}},
        {"name": "AI计划交付", "type": "datetime", "style": {"format": "yyyy-MM-dd HH:mm"}},
        {"name": "人工验收估算小时", "type": "number", "style": {"type": "plain", "precision": 1}},
        {"name": "验收与等待说明", "type": "text"},
        {"name": "交付与验收", "type": "text"},
        {"name": "日期依据", "type": "text"},
        {"name": "证据链接", "type": "text"},
        {"name": "代码库文档", "type": "text"},
        {"name": "任务链接", "type": "text", "style": {"type": "url"}},
        {"name": "飞书文档", "type": "text", "style": {"type": "url"}},
        {"name": "最近同步", "type": "datetime", "style": {"format": "yyyy-MM-dd HH:mm"}},
    ]
    link_fields = [
        {"name": "前置任务", "type": "link", "link_table": "__SELF__"},
        {"name": "父任务", "type": "link", "link_table": "__SELF__"},
    ]
    return initial, link_fields


def build_overview_xml(
    project: str,
    sections: list[str],
    minor_guid: str,
    minor_title: str,
    minor_url: str,
    minor_section: str,
    *,
    tasklist_url: str = "",
    base_url: str = "",
    table_id: str = "",
    stage_view_id: str = "",
    gantt_view_id: str = "",
    ai_view_id: str = "",
    kanban_view_id: str = "",
    priority_view_id: str = "",
    base_wiki_url: str = "",
    hub_url: str = "",
    minor_id: str = "",
    docs_mode: str = "vitepress",
    results_url: str = "",
    results_title: str = "",
    local_docs_dirs: list[str] | None = None,
) -> str:
    def esc(s: str) -> str:
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")

    lines: list[str] = []
    if tasklist_url:
        lines.append(
            f'<bookmark name="{esc(project)} · 研发任务 TODO（按领域分组）" href="{esc(tasklist_url)}"></bookmark>'
        )

    nav_links: list[str] = []
    base_prefix = f"{base_url}?table={table_id}" if (base_url and table_id) else ""
    for label, vid in (
        ("按阶段查看", stage_view_id),
        ("甘特排期", gantt_view_id),
        ("AI 甘特", ai_view_id),
        ("验收看板", kanban_view_id),
        ("优先级看板", priority_view_id),
    ):
        if base_prefix and vid:
            nav_links.append(f'<a href="{esc(base_prefix)}&amp;view={esc(vid)}">{esc(label)}</a>')
    if base_wiki_url or base_url:
        nav_links.append(f'<a href="{esc(base_wiki_url or base_url)}">推进仪表盘</a>')
    if minor_url:
        minor_link_label = f"小修小补记录（{minor_id}）" if minor_id else "小修小补记录"
        nav_links.append(f'<a href="{esc(minor_url)}">{esc(minor_link_label)}</a>')
    if nav_links:
        lines.append("<p>" + " · ".join(nav_links) + "</p>")

    hub_part = f'<a href="{esc(hub_url)}">研发统筹总入口</a> · ' if hub_url else ""
    if docs_mode == "feishu-wiki":
        dirs_html = "、".join(f"<code>{esc(d)}</code>" for d in (local_docs_dirs or DEFAULT_LOCAL_DOCS_DIRS))
        res_label = results_title or f"{project} 技术文档与研究成果"
        res_link = (
            f'<a href="{esc(results_url)}">{esc(res_label)}</a>'
            if results_url
            else f"<b>{esc(res_label)}</b>"
        )
        lines.append(
            f"<p>结果文档阅读：{hub_part}{res_link}（对应仓库 {dirs_html} 本地 Markdown 源稿）。"
            "本页及子节点仅用于<b>过程管理</b>（任务排期、进展与验收证据），"
            "沉淀后的技术说明与研究报告统一放在平级独立的结果管理文档树，二者严格隔离、不混放。</p>"
        )
    elif docs_mode == "none":
        lines.append(
            f"<p>过程管理说明：{hub_part}本页统一管理任务排期、进度与验收证据；"
            "每个独立需求维护唯一任务主文档，日常小修记入滚动小修记录。</p>"
        )
    else:
        lines.append(
            f"<p>技术资料阅读：{hub_part}仓库 <code>docs/site/</code> 单源维护。"
            "飞书用于过程管理、讨论笔记及架构/关键算法等精选技术阅读；技术正文维护一份仓库 Markdown，"
            "文档站和精选飞书资料从同源稿发布，不按每个任务重复写技术文档。</p>"
        )
    lines.append(
        "<p>待办区保留未开始、进行中和待人工验收任务；已完成任务移至下方，按领域分类并默认折叠。"
        "任务与详情链接一并保留，同步后自动归位。</p>"
    )
    lines.append("<h1>待办</h1>")
    minor_label = minor_id or minor_title
    for sec in sections:
        lines.append(f"<h2>{esc(sec)}</h2>")
        if sec == minor_section and minor_guid:
            lines.append(f'<task task-id="{esc(minor_guid)}"/>')
            lines.append(f'<p>任务文档：<a href="{esc(minor_url)}">{esc(minor_label)}</a></p>')
    lines.append("<h1>已完成</h1>")
    for sec in sections:
        lines.append(f"<h2>{esc(sec)}</h2>")
    return "\n".join(lines)


def build_hub_xml(
    project: str,
    overview_url: str,
    base_url: str,
    tasklist_url: str,
    minor_url: str = "",
    *,
    docs_mode: str = "vitepress",
    results_url: str = "",
    results_title: str = "",
    local_docs_dirs: list[str] | None = None,
) -> str:
    def esc(s: str) -> str:
        return s.replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")

    lines = [
        f"<p><b>{esc(project)} 研发统筹总入口</b>：本页统一收纳本项目的过程管理与结果文档入口，避免文档散落在云盘根目录。</p>",
        "<h1>核心入口</h1>",
        f'<p><b>过程管理</b>：<a href="{esc(overview_url)}">任务汇总与推进总览</a>（交互式看板 + 双口径甘特图 + 原生任务块；全部任务文档挂载在其子节点下）</p>',
        f'<p><a href="{esc(base_url)}">研发推进表（多维表格）</a>（状态 / 阶段 / 优先级看板与甘特视图）</p>',
        f'<p><a href="{esc(tasklist_url)}">飞书原生任务清单</a>（个人待办强提醒、因果前置依赖与人工验收）</p>',
    ]
    if minor_url:
        lines.append(f'<p><a href="{esc(minor_url)}">滚动小修记录</a></p>')
    if docs_mode == "feishu-wiki" and results_url:
        dirs_html = "、".join(f"<code>{esc(d)}</code>" for d in (local_docs_dirs or DEFAULT_LOCAL_DOCS_DIRS))
        res_label = results_title or f"{project} 技术文档与研究成果"
        lines.append(
            f'<p><b>结果管理（独立文档树）</b>：<a href="{esc(results_url)}">{esc(res_label)}</a>'
            f"（与仓库 {dirs_html} 本地 Markdown 源稿同步，与过程管理树严格分离）</p>"
        )
    lines.append("<h1>文档组织约定</h1>")
    if docs_mode == "feishu-wiki":
        dirs_html = "、".join(f"<code>{esc(d)}</code>" for d in (local_docs_dirs or DEFAULT_LOCAL_DOCS_DIRS))
        lines.append(
            f"<p>本项目采用<b>本地 Markdown（{dirs_html}）+ 飞书独立结果文档树</b>维护技术成果，"
            "与「任务汇总与推进总览」（过程管理）作为本页下<b>平级独立的两棵子树</b>严格隔离："
            "结果树只放架构、教程、规范与研究报告；过程树只放多维推进表、滚动小修与任务主/子文档，严禁混放。</p>"
        )
    elif docs_mode == "none":
        lines.append(
            "<p>所有任务主文档与多维推进表统一归档在「任务汇总与推进总览」子节点下，"
            "后续 <code>create_task.py</code> 新建任务将自动归位。</p>"
        )
    else:
        lines.append(
            "<p>架构设计、关键算法等精选技术文档由仓库 <code>docs/site/</code> 单源导出后作为本页同级子文档挂载；"
            "所有任务主文档与多维推进表统一归档在「任务汇总与推进总览」子节点下，后续 <code>create_task.py</code> 新建任务将自动归位。</p>"
        )
    return "\n".join(lines)


def _extract_table_id(base_data: dict) -> str:
    direct = _extract_token(base_data, "table_id", "default_table_id", "app.default_table_id")
    if direct:
        return direct
    tables = base_data.get("tables")
    if isinstance(tables, list) and tables and isinstance(tables[0], dict):
        return _extract_token(tables[0], "id", "table_id")
    return ""


def run_cli(profile: str | None, args: list[str], cwd: str | None = None) -> dict:
    cmd = ["lark-cli", *args, "--as", "user"]
    if profile:
        cmd.extend(["--profile", profile])
    with tempfile.TemporaryDirectory() as scratch:
        proc = subprocess.run(
            cmd,
            cwd=cwd or scratch,
            capture_output=True,
            text=True,
            timeout=90,
            env={
                **os.environ,
                "LARKSUITE_CLI_NO_UPDATE_NOTIFIER": "1",
                "LARKSUITE_CLI_NO_SKILLS_NOTIFIER": "1",
            },
        )
    if proc.returncode:
        raise RuntimeError(f"lark-cli {args[:2]} failed: {proc.stderr or proc.stdout}")
    payload = json.loads(proc.stdout)
    if payload.get("ok") is not True:
        raise RuntimeError(f"Unexpected lark-cli response for {args[:2]}: {payload}")
    return payload["data"]


def _extract_token(data: dict, *keys: str) -> str:
    for key in keys:
        cur = data
        for part in key.split("."):
            if isinstance(cur, dict):
                cur = cur.get(part)
            else:
                cur = None
                break
        if isinstance(cur, str) and cur:
            return cur
    return ""


def load_spec(args: argparse.Namespace) -> dict:
    spec = json.loads(args.spec.read_text(encoding="utf-8")) if args.spec else {}
    if args.project:
        spec["project"] = args.project
    if args.prefix:
        spec["task_prefix"] = args.prefix
    if args.profile is not None:
        spec["profile"] = args.profile
    if args.space_id is not None:
        spec["space_id"] = args.space_id
    if args.parent_node_token is not None:
        spec["parent_node_token"] = args.parent_node_token
    if getattr(args, "personal_drive", False):
        spec["personal_drive"] = True
    if getattr(args, "no_hub", False):
        spec["no_hub"] = True
    if args.chat_id is not None:
        spec["chat_id"] = args.chat_id
    if args.sections:
        spec["sections"] = [s.strip() for s in args.sections.split(",") if s.strip()]
    if args.stages:
        spec["stages"] = [s.strip() for s in args.stages.split(",") if s.strip()]
    if args.owner_open_id is not None:
        spec["owner_open_id"] = args.owner_open_id
    if args.owner_name is not None:
        spec["owner_name"] = args.owner_name
    if args.timezone:
        spec["timezone"] = args.timezone
    if args.output_dir:
        spec["output_dir"] = str(args.output_dir)
    if getattr(args, "docs_mode", None):
        spec["docs_mode"] = args.docs_mode
    if getattr(args, "docs_root_title", None):
        spec["docs_root_title"] = args.docs_root_title
    if getattr(args, "docs_space_id", None) is not None:
        spec["docs_space_id"] = args.docs_space_id
    if getattr(args, "docs_parent_node_token", None) is not None:
        spec["docs_parent_node_token"] = args.docs_parent_node_token
    if getattr(args, "local_docs_dir", None):
        spec["local_docs_dirs"] = [d.strip().strip("/") for d in args.local_docs_dir.split(",") if d.strip()]

    if not spec.get("project"):
        raise ValueError("Project name is required (--project or spec.project)")
    docs_mode = str(spec.get("docs_mode") or "vitepress").strip().lower()
    if docs_mode not in VALID_DOCS_MODES:
        raise ValueError(f"Unsupported docs_mode {docs_mode!r}; expected one of {', '.join(VALID_DOCS_MODES)}")
    spec["docs_mode"] = docs_mode
    spec["local_docs_dirs"] = _normalize_local_docs_dirs(spec)
    spec.setdefault("task_prefix", re.sub(r"[^A-Z0-9]", "", spec["project"].upper())[:4] or "PRJ")
    spec.setdefault("sections", list(DEFAULT_SECTIONS))
    spec.setdefault("stages", list(DEFAULT_STAGES))
    spec.setdefault("timezone", "Asia/Shanghai")
    spec.setdefault("timezone_offset_hours", 8)
    spec.setdefault("output_dir", ".soar-devflow")
    return spec


def plan_summary(spec: dict) -> dict:
    initial_fields, link_fields = build_base_fields(spec["stages"])
    slug = slugify(spec["project"])
    prefix = spec["task_prefix"]
    docs_mode = str(spec.get("docs_mode") or "vitepress").strip().lower()
    local_docs_dirs = _normalize_local_docs_dirs(spec)
    planned_remote: dict = {
        "tasklist_name": f"{spec['project']} 研发任务",
        "sections": spec["sections"],
        "base_name": f"{spec['project']} 研发推进表",
        "table_name": "研发任务总表",
        "field_count": len(initial_fields) + len(link_fields),
        "views": [
            {"name": "全部任务", "type": "grid"},
            {"name": "按执行状态看板", "type": "kanban", "group": "执行状态"},
            {"name": "按项目阶段看板", "type": "kanban", "group": "阶段"},
            {"name": "按优先级看板", "type": "kanban", "group": "优先级"},
            {"name": "交付与验收甘特", "type": "gantt", "timebar": ["计划开始", "计划截止"]},
            {"name": "AI 实施窗口甘特", "type": "gantt", "timebar": ["AI计划开始", "AI计划交付"]},
        ],
        "hub_doc_title": None if (spec.get("personal_drive") or spec.get("parent_node_token") or spec.get("no_hub")) else f"{spec['project']} 研发统筹",
        "overview_doc_title": f"{spec['project']} 任务汇总与推进总览",
        "minor_fix_task": f"[{prefix}-00] 小修小补与日常维护滚动记录",
        "wiki_destination": {
            "space_id": "(personal drive)" if spec.get("personal_drive") else (spec.get("space_id") or "my_library (auto-resolved personal wiki)"),
            "parent_node_token": spec.get("parent_node_token") or ("(personal drive)" if spec.get("personal_drive") else ("(space root)" if spec.get("no_hub") else f"(auto-created hub: {spec['project']} 研发统筹)")),
        },
    }
    planned_local = [
        f"{spec['output_dir']}/tasks.json",
        f"{spec['output_dir']}/task_documents.json",
        *([f"{spec['output_dir']}/notifications.json"] if spec.get("chat_id") else []),
    ]
    if docs_mode == "feishu-wiki":
        results_title = spec.get("docs_root_title") or f"{spec['project']} 技术文档与研究成果"
        results_space = "(personal drive)" if spec.get("personal_drive") else (
            spec.get("docs_space_id") or spec.get("space_id") or "my_library (auto-resolved personal wiki)"
        )
        same_space = not spec.get("docs_space_id") or spec.get("docs_space_id") == spec.get("space_id")
        results_parent = spec.get("docs_parent_node_token") or (
            "(personal drive)"
            if spec.get("personal_drive")
            else (
                planned_remote["wiki_destination"]["parent_node_token"]
                if same_space
                else "(docs space root)"
            )
        )
        planned_remote["results_doc_tree"] = {
            "title": results_title,
            "space_id": results_space,
            "parent_node_token": results_parent,
            "local_docs_dirs": local_docs_dirs,
            "isolated_from_process_overview": True,
        }
        planned_local.append(f"{spec['output_dir']}/docs.json")
    return {
        "dry_run": True,
        "project": spec["project"],
        "task_prefix": prefix,
        "docs_mode": docs_mode,
        "profile": spec.get("profile") or "(default)",
        "planned_remote_resources": planned_remote,
        "planned_local_files": planned_local,
        "overview_marker": f"{slug}-overview-v1",
    }


def bootstrap(spec: dict, cli_fn=run_cli, sync_fn=None, *, retry_delay: float = 2.0) -> dict:
    profile = spec.get("profile") or None
    project = spec["project"]
    prefix = spec["task_prefix"]
    docs_mode = str(spec.get("docs_mode") or "vitepress").strip().lower()
    if docs_mode not in VALID_DOCS_MODES:
        raise ValueError(f"Unsupported docs_mode {docs_mode!r}; expected one of {', '.join(VALID_DOCS_MODES)}")
    local_docs_dirs = _normalize_local_docs_dirs(spec)
    results_title = str(spec.get("docs_root_title") or f"{project} 技术文档与研究成果").strip()
    sections_list = list(spec["sections"])
    stages_list = list(spec["stages"])
    slug = slugify(project)
    out_dir = Path(spec["output_dir"]).resolve()
    out_dir.mkdir(parents=True, exist_ok=True)

    # 1. Create native tasklist
    tl_data = cli_fn(profile, ["task", "+tasklist-create", "--name", f"{project} 研发任务"])
    tasklist_guid = _extract_token(tl_data, "tasklist.guid", "guid", "tasklist_guid")
    tasklist_url = _extract_token(tl_data, "tasklist.url", "url") or f"https://applink.feishu.cn/client/todo/task_list?guid={tasklist_guid}"

    # 2. Create sections
    sections_map = {}
    for name in sections_list:
        sec_data = cli_fn(profile, [
            "task", "sections", "create",
            "--data", json.dumps({"name": name, "resource_type": "tasklist", "resource_id": tasklist_guid}, ensure_ascii=False),
        ])
        sections_map[name] = _extract_token(sec_data, "section.guid", "guid")

    # 3. Create Base + primary table schema
    initial_fields, link_fields = build_base_fields(stages_list)
    base_data = cli_fn(profile, [
        "base", "+base-create",
        "--name", f"{project} 研发推进表",
        "--table-name", "研发任务总表",
        "--time-zone", spec["timezone"],
        "--fields", json.dumps(initial_fields, ensure_ascii=False),
    ])
    base_token = _extract_token(base_data, "base_token", "app_token", "app.app_token")
    base_url = _extract_token(base_data, "url", "app.url")
    table_id = _extract_table_id(base_data)

    # Add self-referencing link fields (前置任务, 父任务)
    resolved_links = [{**f, "link_table": table_id} for f in link_fields]
    cli_fn(profile, [
        "base", "+field-create",
        "--base-token", base_token,
        "--table-id", table_id,
        "--json", json.dumps(resolved_links, ensure_ascii=False),
    ])

    # 4. Create Kanban & Gantt views
    def create_view(name: str, vtype: str, group_field: str | None = None, timebar: tuple[str, str] | None = None) -> str:
        res = cli_fn(profile, [
            "base", "+view-create",
            "--base-token", base_token,
            "--table-id", table_id,
            "--json", json.dumps({"name": name, "type": vtype}, ensure_ascii=False),
        ])
        vid = _extract_token(res, "view_id", "view.view_id") or name
        if group_field:
            cli_fn(profile, [
                "base", "+view-set-group",
                "--base-token", base_token,
                "--table-id", table_id,
                "--view-id", vid,
                "--json", json.dumps({"group_config": [{"field": group_field, "desc": False}]}, ensure_ascii=False),
            ])
        if timebar:
            cli_fn(profile, [
                "base", "+view-set-timebar",
                "--base-token", base_token,
                "--table-id", table_id,
                "--view-id", vid,
                "--json", json.dumps({"start_time": timebar[0], "end_time": timebar[1], "title": "任务"}, ensure_ascii=False),
            ])
        return vid

    kanban_view_id = create_view("按执行状态看板", "kanban", group_field="执行状态")
    stage_view_id = create_view("按项目阶段看板", "kanban", group_field="阶段")
    priority_view_id = create_view("按优先级看板", "kanban", group_field="优先级")
    gantt_view_id = create_view("交付与验收甘特", "gantt", timebar=("计划开始", "计划截止"))
    ai_view_id = create_view("AI 实施窗口甘特", "gantt", timebar=("AI计划开始", "AI计划交付"))

    # 5. Create rolling minor-fix doc + overview skeleton, move into Wiki FIRST so URLs are final
    minor_id = f"{prefix}-00"
    minor_title = f"[{minor_id}] 小修小补与日常维护滚动记录"
    minor_doc_body = (
        "<p>承接本项目日常一般性 bug 修复、小范围文案或参数微调；每次小修追加一条「日期 / 问题 / 修改提交 / 验证结果」。</p>"
        "<h1>滚动记录</h1>"
        "<p>（按时间倒序追加）</p>"
    )
    minor_doc = cli_fn(profile, [
        "docs", "+create",
        "--title", minor_title,
        "--doc-format", "xml",
        "--content", minor_doc_body,
    ])
    minor_doc_id = _extract_token(minor_doc, "document.document_id", "document_id", "doc_token", "obj_token")
    minor_doc_url = _extract_token(minor_doc, "document.url", "url", "doc_url")

    space_id = (spec.get("space_id") or "").strip()
    if not spec.get("personal_drive") and (not space_id or space_id == "my_library"):
        lib_data = cli_fn(profile, ["wiki", "spaces", "get", "--params", json.dumps({"space_id": "my_library"})])
        space_id = _extract_token(lib_data, "space.space_id", "space_id")
    parent_node_token = (spec.get("parent_node_token") or "").strip()
    hub_doc_id = ""
    hub_node_token = ""
    hub_url = ""
    base_node_token = ""
    base_wiki_url = base_url
    overview_node_token = ""
    minor_node_token = ""
    minor_section_name = sections_list[-1]
    minor_section_guid = sections_map[minor_section_name]

    def _wiki_url(moved_payload: dict, fallback_url: str, node_tok: str) -> str:
        direct = _extract_token(moved_payload, "node.url", "url", "wiki_node.url")
        if direct:
            return direct
        if node_tok and fallback_url.startswith("https://"):
            from urllib.parse import urlparse
            host = urlparse(fallback_url).netloc
            if host:
                return f"https://{host}/wiki/{node_tok}"
        return fallback_url

    if space_id:
        # Ensure all project docs hang under ONE project root Wiki document (never scattered flat in Drive)
        if not parent_node_token and not spec.get("no_hub"):
            hub_res = cli_fn(profile, [
                "wiki", "+node-create",
                "--space-id", space_id,
                "--title", f"{project} 研发统筹",
            ])
            hub_node_token = _extract_token(hub_res, "node_token", "node.node_token")
            hub_doc_id = _extract_token(hub_res, "obj_token", "node.obj_token")
            hub_url = _wiki_url(hub_res, base_url or minor_doc_url, hub_node_token)
            parent_node_token = hub_node_token

        # Create overview doc skeleton, move into Wiki FIRST so Base & minor_doc can nest beneath it
        # and minor_task receives the final /wiki/... URL in its native description & overview links.
        overview_skeleton = build_overview_xml(
            project,
            sections_list,
            "",
            "",
            "",
            minor_section_name,
            tasklist_url=tasklist_url,
            base_url=base_url,
            table_id=table_id,
            stage_view_id=stage_view_id,
            gantt_view_id=gantt_view_id,
            ai_view_id=ai_view_id,
            kanban_view_id=kanban_view_id,
            priority_view_id=priority_view_id,
            hub_url=hub_url,
            minor_id=minor_id,
        )
        overview_doc = cli_fn(profile, [
            "docs", "+create",
            "--title", f"{project} 任务汇总与推进总览",
            "--doc-format", "xml",
            "--content", overview_skeleton,
        ])
        overview_doc_id = _extract_token(overview_doc, "document.document_id", "document_id", "doc_token", "obj_token")
        overview_doc_url = _extract_token(overview_doc, "document.url", "url", "doc_url")

        move_args = ["wiki", "+move", "--obj-type", "docx", "--obj-token", overview_doc_id, "--target-space-id", space_id]
        if parent_node_token:
            move_args += ["--target-parent-token", parent_node_token]
        moved_ov = cli_fn(profile, move_args)
        overview_node_token = _extract_token(moved_ov, "node.node_token", "node_token", "wiki_node.node_token")
        overview_doc_url = _wiki_url(moved_ov, overview_doc_url, overview_node_token)

        if base_token:
            b_move = ["wiki", "+move", "--obj-type", "bitable", "--obj-token", base_token, "--target-space-id", space_id]
            if overview_node_token or parent_node_token:
                b_move += ["--target-parent-token", overview_node_token or parent_node_token]
            moved_b = cli_fn(profile, b_move)
            base_node_token = _extract_token(moved_b, "node.node_token", "node_token", "wiki_node.node_token")
            base_wiki_url = _wiki_url(moved_b, base_url or overview_doc_url, base_node_token)

        m_move = ["wiki", "+move", "--obj-type", "docx", "--obj-token", minor_doc_id, "--target-space-id", space_id]
        if overview_node_token or parent_node_token:
            m_move += ["--target-parent-token", overview_node_token or parent_node_token]
        moved_m = cli_fn(profile, m_move)
        minor_node_token = _extract_token(moved_m, "node.node_token", "node_token", "wiki_node.node_token")
        minor_doc_url = _wiki_url(moved_m, minor_doc_url, minor_node_token)

    # 6. Create rolling minor-fix native task with final doc URL
    minor_task_data = cli_fn(profile, [
        "task", "tasks", "create",
        "--data", json.dumps({
            "summary": minor_title,
            "description": f"详情、进度与验收记录见任务文档：{minor_doc_url}",
            "tasklists": [{"tasklist_guid": tasklist_guid, "section_guid": minor_section_guid}],
        }, ensure_ascii=False),
    ])
    minor_guid = _extract_token(minor_task_data, "task.guid", "guid")
    minor_task_url = _extract_token(minor_task_data, "task.url", "url") or f"https://applink.feishu.cn/client/todo/detail?guid={minor_guid}"

    # 6b. When docs_mode == "feishu-wiki", create a strictly isolated sibling result-doc tree
    results_doc_id = ""
    results_node_token = ""
    results_url = ""
    docs_config_path = None
    if docs_mode == "feishu-wiki":
        results_space_id = (spec.get("docs_space_id") or "").strip() or space_id
        if not spec.get("personal_drive") and results_space_id == "my_library":
            lib_data2 = cli_fn(profile, ["wiki", "spaces", "get", "--params", json.dumps({"space_id": "my_library"})])
            results_space_id = _extract_token(lib_data2, "space.space_id", "space_id")
        if spec.get("docs_parent_node_token"):
            results_parent_token = str(spec["docs_parent_node_token"]).strip()
        elif results_space_id == space_id:
            results_parent_token = parent_node_token
        else:
            results_parent_token = ""

        process_guard_tokens = {
            tok for tok in (overview_node_token, overview_doc_id if space_id else "", minor_node_token, minor_doc_id) if tok
        }
        assert_separate_from_process(results_parent_token, process_guard_tokens, role="results parent_node_token")

        results_body_xml = build_results_root_xml(
            project,
            local_docs_dirs,
            overview_url=overview_doc_url if space_id else "",
            hub_url=hub_url,
        )
        if results_space_id and not spec.get("personal_drive"):
            r_args = ["wiki", "+node-create", "--space-id", results_space_id, "--title", results_title]
            if results_parent_token:
                r_args += ["--parent-node-token", results_parent_token]
            r_created = cli_fn(profile, r_args)
            results_node_token = _extract_token(r_created, "node_token", "node.node_token")
            results_doc_id = _extract_token(r_created, "obj_token", "node.obj_token")
            results_url = _wiki_url(r_created, hub_url or base_url or minor_doc_url, results_node_token)
            if results_doc_id:
                cli_fn(profile, [
                    "docs", "+update",
                    "--doc", results_doc_id,
                    "--doc-format", "xml",
                    "--command", "overwrite",
                    "--content", results_body_xml,
                ])
        else:
            r_created = cli_fn(profile, [
                "docs", "+create",
                "--title", results_title,
                "--doc-format", "xml",
                "--content", results_body_xml,
            ])
            results_doc_id = _extract_token(r_created, "document.document_id", "document_id", "doc_token", "obj_token")
            results_url = _extract_token(r_created, "document.url", "url", "doc_url")

        assert_separate_from_process(results_node_token, process_guard_tokens, role="results root_node_token")
        assert_separate_from_process(results_doc_id, process_guard_tokens, role="results root_doc_id")

    overview_xml = build_overview_xml(
        project,
        sections_list,
        minor_guid,
        minor_title,
        minor_doc_url,
        minor_section_name,
        tasklist_url=tasklist_url,
        base_url=base_url,
        table_id=table_id,
        stage_view_id=stage_view_id,
        gantt_view_id=gantt_view_id,
        ai_view_id=ai_view_id,
        kanban_view_id=kanban_view_id,
        priority_view_id=priority_view_id,
        base_wiki_url=base_wiki_url,
        hub_url=hub_url,
        minor_id=minor_id,
        docs_mode=docs_mode,
        results_url=results_url,
        results_title=results_title,
        local_docs_dirs=local_docs_dirs,
    )
    if space_id:
        cli_fn(profile, [
            "docs", "+update",
            "--doc", overview_doc_id,
            "--doc-format", "xml",
            "--command", "overwrite",
            "--content", overview_xml,
        ])
        if hub_doc_id:
            cli_fn(profile, [
                "docs", "+update",
                "--doc", hub_doc_id,
                "--doc-format", "xml",
                "--command", "overwrite",
                "--content", build_hub_xml(
                    project,
                    overview_doc_url,
                    base_wiki_url or base_url,
                    tasklist_url,
                    minor_url=minor_doc_url,
                    docs_mode=docs_mode,
                    results_url=results_url,
                    results_title=results_title,
                    local_docs_dirs=local_docs_dirs,
                ),
            ])
    else:
        overview_doc = cli_fn(profile, [
            "docs", "+create",
            "--title", f"{project} 任务汇总与推进总览",
            "--doc-format", "xml",
            "--content", overview_xml,
        ])
        overview_doc_id = _extract_token(overview_doc, "document.document_id", "document_id", "doc_token", "obj_token")
        overview_doc_url = _extract_token(overview_doc, "document.url", "url", "doc_url")

    # 7. Write local configuration files
    today = datetime.now(timezone(timedelta(hours=float(spec["timezone_offset_hours"])))).strftime("%Y-%m-%d")
    tasks_config = {
        "version": 1,
        "project": project,
        "task_prefix": prefix,
        "created_date": today,
        "profile": profile or "",
        "timezone": spec["timezone"],
        "timezone_offset_hours": spec["timezone_offset_hours"],
        "owner_open_id": spec.get("owner_open_id") or "",
        "owner_name": spec.get("owner_name") or "",
        "docs_mode": docs_mode,
        "space_id": space_id,
        "parent_node_token": parent_node_token,
        "hub_doc_id": hub_doc_id,
        "hub_node_token": hub_node_token,
        "hub_url": hub_url,
        "document_id": overview_doc_id,
        "document_node_token": overview_node_token,
        "document_url": overview_doc_url,
        "results_doc_id": results_doc_id,
        "results_node_token": results_node_token,
        "results_url": results_url,
        "minor_fixes_task_id": minor_id,
        "minor_fixes_guid": minor_guid,
        "minor_fixes_url": minor_doc_url,
        "tasklist_guid": tasklist_guid,
        "tasklist_url": tasklist_url,
        "base_token": base_token,
        "base_url": base_url,
        "base_node_token": base_node_token,
        "base_wiki_url": base_wiki_url,
        "table_id": table_id,
        "kanban_view_id": kanban_view_id,
        "stage_view_id": stage_view_id,
        "priority_view_id": priority_view_id,
        "gantt_view_id": gantt_view_id,
        "ai_view_id": ai_view_id,
        "sections": sections_map,
        "stages": stages_list,
        "document_visualization": {
            "enabled": True,
            "kind": "html5-linked-overview",
            "title": f"{project} 项目推进总览",
            "eyebrow": f"{project.upper()} / DEVELOPMENT",
            "marker": f"{slug}-overview-v1",
            "default_group": "stage",
            "stage_order": stages_list,
        },
        "document_task_sections": {
            "enabled": True,
            "active_heading": "待办",
            "completed_heading": "已完成",
            "link_prefix": "任务文档：",
            "completed_default_folded": True,
        },
        "tasks": [
            {
                "id": minor_id,
                "title": "小修小补与日常维护滚动记录",
                "category": minor_section_name,
                "priority": "P2·后续迭代",
                "stage": stages_list[-1],
                "ai_hours": 0.5,
                "ai_range": "滚动累计",
                "human_hours": 0.5,
                "accept": "滚动留档",
                "guid": minor_guid,
                "url": minor_task_url,
                "doc_url": minor_doc_url,
                "doc_id": minor_doc_id,
                "node_token": minor_node_token,
            }
        ],
    }
    tasks_path = out_dir / "tasks.json"
    tasks_path.write_text(json.dumps(tasks_config, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    task_docs = {
        minor_guid: {
            "id": minor_id,
            "doc_id": minor_doc_id,
            "node_token": minor_node_token,
            "url": minor_doc_url,
        }
    }
    docs_map_path = out_dir / "task_documents.json"
    docs_map_path.write_text(json.dumps(task_docs, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    if docs_mode == "feishu-wiki":
        feishu_docs_cfg = build_feishu_docs_config(
            local_docs_dirs=local_docs_dirs,
            profile=profile or "",
            space_id=results_space_id if not spec.get("personal_drive") else "",
            parent_node_token=results_parent_token if not spec.get("personal_drive") else "",
            root_node_token=results_node_token,
            root_doc_id=results_doc_id,
            root_url=results_url,
            root_title=results_title,
            process_overview_node_token=overview_node_token,
            process_overview_doc_id=overview_doc_id,
        )
        docs_config_path = out_dir / "docs.json"
        docs_config_path.write_text(json.dumps(feishu_docs_cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    notify_path = None
    if spec.get("chat_id"):
        notify_cfg = {
            "profile": profile or "",
            "chat_id": spec["chat_id"],
            "tasklist_guid": tasklist_guid,
            "state_path": f"~/.local/state/soar-devflow/{slug}-notify.json",
            "mode": "agent",
            "send_as": "bot",
        }
        notify_path = out_dir / "notifications.json"
        notify_path.write_text(json.dumps(notify_cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    sync_result = None
    if sync_fn is not None:
        sync_result = sync_fn(tasks_config)
        # First sync creates missing Base rows and exits early for async visibility; run follow-up
        # passes so links, HTML5 Kanban+Gantt overview block, and section folding complete immediately.
        for attempt in range(3):
            if not (isinstance(sync_result, dict) and sync_result.get("next_run_updates_links")):
                break
            if retry_delay > 0:
                time.sleep(retry_delay * (attempt + 1))
            sync_result = sync_fn(tasks_config)

    return {
        "dry_run": False,
        "project": project,
        "docs_mode": docs_mode,
        "tasks_config": str(tasks_path),
        "task_documents": str(docs_map_path),
        "docs_config": str(docs_config_path) if docs_config_path else None,
        "notifications_config": str(notify_path) if notify_path else None,
        "tasklist_guid": tasklist_guid,
        "base_token": base_token,
        "table_id": table_id,
        "hub_document_id": hub_doc_id or None,
        "hub_node_token": hub_node_token or None,
        "hub_url": hub_url or None,
        "overview_document_id": overview_doc_id,
        "overview_url": overview_doc_url,
        "results_document_id": results_doc_id or None,
        "results_node_token": results_node_token or None,
        "results_url": results_url or None,
        "minor_fix_guid": minor_guid,
        "sync_result": sync_result,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--spec", type=Path, help="JSON spec file with project settings")
    parser.add_argument("--project", help="Project name")
    parser.add_argument("--prefix", help="Task ID prefix, e.g. PRJ")
    parser.add_argument("--profile", default=None, help="lark-cli profile name")
    parser.add_argument("--space-id", default=None, help="Feishu Wiki space ID (defaults to personal my_library)")
    parser.add_argument("--parent-node-token", default=None, help="Existing Wiki parent node token (skips auto-creating hub doc)")
    parser.add_argument("--personal-drive", action="store_true", help="Opt out of Wiki nesting and keep docs in personal Drive root")
    parser.add_argument("--no-hub", action="store_true", help="Do not create a top-level '<project> 研发统筹' hub Wiki doc")
    parser.add_argument("--docs-mode", choices=VALID_DOCS_MODES, default=None, help="Result-doc mode: vitepress (docs site), feishu-wiki (local md + separate Feishu Wiki tree), or none")
    parser.add_argument("--docs-root-title", default=None, help="Feishu result-doc root title when --docs-mode feishu-wiki")
    parser.add_argument("--docs-space-id", default=None, help="Optional separate Wiki space ID for result-doc tree")
    parser.add_argument("--docs-parent-node-token", default=None, help="Optional Wiki parent node token for result-doc tree (never process overview)")
    parser.add_argument("--local-docs-dir", default=None, help="Comma-separated local Markdown dirs when --docs-mode feishu-wiki (default: docs)")
    parser.add_argument("--chat-id", default=None, help="Optional Feishu group chat_id (oc_...) for delivery notifications")
    parser.add_argument("--sections", help="Comma-separated domain section names")
    parser.add_argument("--stages", help="Comma-separated project stage names")
    parser.add_argument("--owner-open-id", default=None)
    parser.add_argument("--owner-name", default=None)
    parser.add_argument("--timezone", default=None)
    parser.add_argument("--output-dir", type=Path, default=None, help="Local config output dir (default .soar-devflow)")
    parser.add_argument("--dry-run", action="store_true", help="Print planned remote & local resources without mutating")
    parser.add_argument("--skip-initial-sync", action="store_true", help="Skip running sync_tasks after creation")
    args = parser.parse_args()

    spec = load_spec(args)
    if args.dry_run:
        print(json.dumps(plan_summary(spec), ensure_ascii=False, indent=2))
        return

    sync_fn = None
    if not args.skip_initial_sync:
        tasks_scripts = str(Path(__file__).resolve().parents[2] / "soar-devflow-tasks/scripts")
        if tasks_scripts not in sys.path:
            sys.path.insert(0, tasks_scripts)
        from sync_tasks import sync as run_sync
        sync_fn = lambda cfg: run_sync(
            cfg,
            dry_run=False,
            allow_create_overview=True,
            seed_process_fields=True,
            task_docs={
                t["guid"]: {
                    "id": t["id"],
                    "doc_id": t.get("doc_id", ""),
                    "node_token": t.get("node_token", ""),
                    "url": t.get("doc_url", ""),
                }
                for t in cfg.get("tasks", [])
                if t.get("guid")
            },
        )

    result = bootstrap(spec, cli_fn=run_cli, sync_fn=sync_fn)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
