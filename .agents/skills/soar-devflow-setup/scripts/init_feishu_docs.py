#!/usr/bin/env python3
"""Bootstrap a standalone Feishu/Lark Wiki result-documentation tree + local Markdown config.

Use this mode (`mode: "feishu-wiki"`) for research or internal engineering projects where a
dedicated VitePress site is too heavy to maintain, while keeping durable technical docs
strictly separated from process-management task docs.

Always run with --dry-run first to inspect planned remote resources and isolation guards.
"""
import argparse
from html import escape
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
from urllib.parse import urlparse

DEFAULT_LOCAL_DOCS_DIRS = ["docs"]


def _extract_token(data: dict, *keys: str) -> str:
    for key in keys:
        cur = data
        for part in key.split("."):
            cur = cur.get(part) if isinstance(cur, dict) else None
        if isinstance(cur, str) and cur:
            return cur
    return ""


def _wiki_url(payload: dict, fallback_url: str, node_tok: str) -> str:
    direct = _extract_token(payload, "node.url", "url", "wiki_node.url")
    if direct:
        return direct
    if node_tok and fallback_url.startswith("https://"):
        host = urlparse(fallback_url).netloc
        if host:
            return f"https://{host}/wiki/{node_tok}"
    return fallback_url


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


def collect_process_tokens(tasks_cfg: dict | None, task_docs_raw: dict | None = None) -> set[str]:
    """Collect process-management node/doc tokens that must NEVER host result docs."""
    tokens: set[str] = set()
    if isinstance(tasks_cfg, dict):
        for key in (
            "document_node_token",
            "document_id",
            "overview_node_token",
            "overview_document_id",
        ):
            val = str(tasks_cfg.get(key) or "").strip()
            if val:
                tokens.add(val)
        for task in tasks_cfg.get("tasks") or []:
            if isinstance(task, dict):
                for key in ("node_token", "doc_id", "document_id"):
                    val = str(task.get(key) or "").strip()
                    if val:
                        tokens.add(val)
    if isinstance(task_docs_raw, dict):
        entries = task_docs_raw.get("tasks") if isinstance(task_docs_raw.get("tasks"), dict) else task_docs_raw
        if isinstance(entries, dict):
            for entry in entries.values():
                if isinstance(entry, dict):
                    for key in ("node_token", "doc_id", "document_id"):
                        val = str(entry.get(key) or "").strip()
                        if val:
                            tokens.add(val)
    return tokens


def assert_separate_from_process(
    candidate_token: str,
    disallowed_tokens: set[str],
    *,
    role: str = "results parent_node_token",
) -> None:
    tok = (candidate_token or "").strip()
    if tok and tok in disallowed_tokens:
        raise ValueError(
            f"Refusing to mix result docs into process management: {role} ({tok}) "
            "points to the process overview or a task document. Place the result-doc tree "
            "as a sibling under the project hub or in a separate Wiki space."
        )


def build_results_root_xml(
    project: str,
    local_docs_dirs: list[str],
    *,
    overview_url: str = "",
    hub_url: str = "",
) -> str:
    dirs_html = "、".join(f"<code>{escape(d)}</code>" for d in (local_docs_dirs or DEFAULT_LOCAL_DOCS_DIRS))
    lines = [
        f"<p><b>{escape(project)} 技术文档与研究成果（结果管理文档树）</b>：本目录树承接本项目沉淀后的技术文档、系统架构、参数/接口规范与专题研究报告，源稿同步版本化保存在仓库 {dirs_html} 目录。</p>",
        "<h1>边界约定（结果管理 ≠ 过程管理）</h1>",
        "<p>本树仅存放稳定、可复用的技术成果文档，不放日常任务排期、待办清单与开发流水账。</p>",
    ]
    nav_parts = []
    if hub_url:
        nav_parts.append(f'<a href="{escape(hub_url, quote=True)}">项目研发统筹总入口</a>')
    if overview_url:
        nav_parts.append(f'<a href="{escape(overview_url, quote=True)}">任务汇总与推进总览（过程管理）</a>')
    if nav_parts:
        lines.append("<p>相关入口：" + " · ".join(nav_parts) + "</p>")
    lines.extend([
        "<h1>推荐目录分组</h1>",
        "<ul>"
        "<li><b>1. 上手指南与环境配置</b>（面向新成员与操作者）</li>"
        "<li><b>2. 系统架构、算法原理与参数规范</b>（对照源码与配置文件核实）</li>"
        "<li><b>3. 基准评测与专题研究报告</b>（含实测数据、图表与已知局限）</li>"
        "</ul>",
        "<h1>维护说明</h1>",
        "<p>更新已有文档时请复用原节点（参见仓库 <code>.soar-devflow/docs.json</code>），保护远端评论与固定链接；每次改动后运行 <code>check_docs.py --check</code> 校验源稿完整性与过程树隔离。</p>",
    ])
    return "\n".join(lines)


def build_feishu_docs_config(
    *,
    local_docs_dirs: list[str],
    profile: str,
    space_id: str,
    parent_node_token: str,
    root_node_token: str,
    root_doc_id: str,
    root_url: str,
    root_title: str,
    process_overview_node_token: str = "",
    process_overview_doc_id: str = "",
) -> dict:
    disallowed = [tok for tok in (process_overview_node_token, process_overview_doc_id) if tok]
    return {
        "mode": "feishu-wiki",
        "local_docs_dirs": list(local_docs_dirs or DEFAULT_LOCAL_DOCS_DIRS),
        "feishu_wiki": {
            "profile": profile or "",
            "space_id": space_id or "",
            "parent_node_token": parent_node_token or "",
            "root_node_token": root_node_token or "",
            "root_doc_id": root_doc_id or "",
            "root_url": root_url or "",
            "root_title": root_title,
            "process_overview_node_token": process_overview_node_token or "",
            "process_overview_doc_id": process_overview_doc_id or "",
        },
        "separation": {
            "enforce_separate_from_process": True,
            "disallowed_parent_tokens": disallowed,
        },
        "documents": [],
    }


def _load_optional_json(path: Path | None) -> dict:
    if path and path.is_file():
        return json.loads(path.read_text(encoding="utf-8"))
    return {}


def resolve_spec(args: argparse.Namespace) -> dict:
    target = args.target.resolve()
    config_path = (target / args.config_path).resolve()
    tasks_cfg_path = args.tasks_config.resolve() if args.tasks_config else (config_path.parent / "tasks.json")
    tasks_cfg = _load_optional_json(tasks_cfg_path)
    task_docs_raw = _load_optional_json(tasks_cfg_path.parent / "task_documents.json")

    project = (args.project or tasks_cfg.get("project") or "").strip()
    if not project:
        raise ValueError("Project name is required (--project or sibling .soar-devflow/tasks.json)")

    local_docs_dirs = [
        d.strip().strip("/")
        for d in (args.local_docs_dir or "docs").split(",")
        if d.strip()
    ] or list(DEFAULT_LOCAL_DOCS_DIRS)

    profile = args.profile if args.profile is not None else str(tasks_cfg.get("profile") or "")
    space_id = args.space_id if args.space_id is not None else str(tasks_cfg.get("space_id") or "")
    # Default parent is the project hub (sibling of overview doc), NEVER overview_node_token.
    if args.parent_node_token is not None:
        parent_node_token = args.parent_node_token.strip()
    elif not args.space_id or args.space_id == tasks_cfg.get("space_id"):
        parent_node_token = str(tasks_cfg.get("hub_node_token") or tasks_cfg.get("parent_node_token") or "").strip()
    else:
        parent_node_token = ""

    disallowed = collect_process_tokens(tasks_cfg, task_docs_raw)
    assert_separate_from_process(parent_node_token, disallowed, role="results parent_node_token")

    title = (args.title or f"{project} 技术文档与研究成果").strip()
    return {
        "target": str(target),
        "config_path": str(config_path),
        "tasks_config_path": str(tasks_cfg_path) if tasks_cfg_path.is_file() else "",
        "project": project,
        "title": title,
        "profile": profile,
        "space_id": space_id,
        "parent_node_token": parent_node_token,
        "personal_drive": bool(args.personal_drive),
        "local_docs_dirs": local_docs_dirs,
        "overview_node_token": str(tasks_cfg.get("document_node_token") or tasks_cfg.get("overview_node_token") or "").strip(),
        "overview_doc_id": str(tasks_cfg.get("document_id") or tasks_cfg.get("overview_document_id") or "").strip(),
        "overview_url": str(tasks_cfg.get("document_url") or tasks_cfg.get("overview_url") or "").strip(),
        "hub_url": str(tasks_cfg.get("hub_url") or "").strip(),
        "disallowed_process_tokens": sorted(disallowed),
        "force": bool(args.force),
        "link_tasks_config": bool(args.link_tasks_config),
    }


def plan_summary(spec: dict) -> dict:
    return {
        "dry_run": True,
        "mode": "feishu-wiki",
        "project": spec["project"],
        "profile": spec.get("profile") or "(default)",
        "planned_remote_resources": {
            "results_root_title": spec["title"],
            "space_id": "(personal drive)" if spec.get("personal_drive") else (spec.get("space_id") or "my_library (auto-resolved personal wiki)"),
            "parent_node_token": "(personal drive)" if spec.get("personal_drive") else (spec.get("parent_node_token") or "(space root)"),
            "isolated_from_process_overview": True,
            "guarded_process_tokens_count": len(spec.get("disallowed_process_tokens") or []),
        },
        "planned_local_files": [spec["config_path"]],
        "local_docs_dirs": spec["local_docs_dirs"],
    }


def bootstrap(spec: dict, cli_fn=run_cli) -> dict:
    config_path = Path(spec["config_path"]).resolve()
    if config_path.exists() and not spec.get("force"):
        raise FileExistsError(f"{config_path} already exists; pass --force to overwrite")

    disallowed = set(spec.get("disallowed_process_tokens") or [])
    assert_separate_from_process(spec.get("parent_node_token") or "", disallowed, role="results parent_node_token")

    profile = spec.get("profile") or None
    space_id = (spec.get("space_id") or "").strip()
    parent_node_token = (spec.get("parent_node_token") or "").strip()
    if not spec.get("personal_drive") and (not space_id or space_id == "my_library"):
        lib_data = cli_fn(profile, ["wiki", "spaces", "get", "--params", json.dumps({"space_id": "my_library"})])
        space_id = _extract_token(lib_data, "space.space_id", "space_id")

    body_xml = build_results_root_xml(
        spec["project"],
        spec["local_docs_dirs"],
        overview_url=spec.get("overview_url") or "",
        hub_url=spec.get("hub_url") or "",
    )

    root_node_token = ""
    root_doc_id = ""
    root_url = ""
    if space_id and not spec.get("personal_drive"):
        create_args = ["wiki", "+node-create", "--space-id", space_id, "--title", spec["title"]]
        if parent_node_token:
            create_args += ["--parent-node-token", parent_node_token]
        created = cli_fn(profile, create_args)
        root_node_token = _extract_token(created, "node_token", "node.node_token")
        root_doc_id = _extract_token(created, "obj_token", "node.obj_token")
        fallback_url = spec.get("hub_url") or spec.get("overview_url") or ""
        root_url = _wiki_url(created, fallback_url, root_node_token)
        if root_doc_id:
            cli_fn(profile, [
                "docs", "+update",
                "--doc", root_doc_id,
                "--doc-format", "xml",
                "--command", "overwrite",
                "--content", body_xml,
            ])
    else:
        created = cli_fn(profile, [
            "docs", "+create",
            "--title", spec["title"],
            "--doc-format", "xml",
            "--content", body_xml,
        ])
        root_doc_id = _extract_token(created, "document.document_id", "document_id", "doc_token", "obj_token")
        root_url = _extract_token(created, "document.url", "url", "doc_url")

    assert_separate_from_process(root_node_token, disallowed, role="results root_node_token")
    assert_separate_from_process(root_doc_id, disallowed, role="results root_doc_id")

    docs_cfg = build_feishu_docs_config(
        local_docs_dirs=spec["local_docs_dirs"],
        profile=spec.get("profile") or "",
        space_id=space_id,
        parent_node_token=parent_node_token,
        root_node_token=root_node_token,
        root_doc_id=root_doc_id,
        root_url=root_url,
        root_title=spec["title"],
        process_overview_node_token=spec.get("overview_node_token") or "",
        process_overview_doc_id=spec.get("overview_doc_id") or "",
    )
    config_path.parent.mkdir(parents=True, exist_ok=True)
    config_path.write_text(json.dumps(docs_cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")

    # Optionally record results coordinates back into sibling tasks.json when explicitly requested
    tasks_updated = False
    tasks_path_str = spec.get("tasks_config_path") or ""
    if spec.get("link_tasks_config") and tasks_path_str:
        tasks_path = Path(tasks_path_str)
        if tasks_path.is_file():
            tasks_cfg = json.loads(tasks_path.read_text(encoding="utf-8"))
            tasks_cfg["docs_mode"] = "feishu-wiki"
            tasks_cfg["results_doc_id"] = root_doc_id
            tasks_cfg["results_node_token"] = root_node_token
            tasks_cfg["results_url"] = root_url
            tasks_path.write_text(json.dumps(tasks_cfg, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
            tasks_updated = True

    return {
        "dry_run": False,
        "mode": "feishu-wiki",
        "project": spec["project"],
        "docs_config": str(config_path),
        "space_id": space_id,
        "parent_node_token": parent_node_token,
        "results_document_id": root_doc_id,
        "results_node_token": root_node_token,
        "results_url": root_url,
        "tasks_config_updated": tasks_updated,
    }


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--target", type=Path, default=Path.cwd(), help="Target repository root")
    parser.add_argument("--project", default=None, help="Project name (defaults to sibling tasks.json)")
    parser.add_argument("--title", default=None, help="Feishu result-doc root title (default '<project> 技术文档与研究成果')")
    parser.add_argument("--profile", default=None, help="lark-cli profile name")
    parser.add_argument("--space-id", default=None, help="Feishu Wiki space ID (defaults to tasks.json space_id or my_library)")
    parser.add_argument("--parent-node-token", default=None, help="Wiki parent node token (defaults to project hub; never process overview)")
    parser.add_argument("--personal-drive", action="store_true", help="Create a standalone personal Drive doc instead of Wiki tree")
    parser.add_argument("--local-docs-dir", default="docs", help="Comma-separated local Markdown source dirs relative to target")
    parser.add_argument("--config-path", default=".soar-devflow/docs.json", help="Docs config path relative to target")
    parser.add_argument("--tasks-config", type=Path, default=None, help="Optional explicit path to tasks.json for isolation checks")
    parser.add_argument("--link-tasks-config", action="store_true", help="Also write docs_mode & results_* links into sibling tasks.json")
    parser.add_argument("--force", action="store_true", help="Overwrite existing docs.json")
    parser.add_argument("--dry-run", action="store_true", help="Print planned remote & local resources without mutating")
    args = parser.parse_args()

    spec = resolve_spec(args)
    if args.dry_run:
        print(json.dumps(plan_summary(spec), ensure_ascii=False, indent=2))
        return
    result = bootstrap(spec, cli_fn=run_cli)
    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
