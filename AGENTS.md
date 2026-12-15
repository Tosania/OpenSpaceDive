# OpenSpaceDive Agent Guidelines

## Project Rules

- **Plain language**: Keep docs, comments, and user updates clear and direct; avoid unexplained acronyms or internal shorthand.
- **No OS branches in `packages/core`**: `packages/core` must stay platform-independent (enforced by `npm run check:portable`) so it can also be reused or mounted inside DeepSeek Harness later. All macOS/Windows differences live inside `driver/src/platform/`.
- **Single unified control pipeline**: Never add an "Office mode" vs. "Game mode" toggle or background PID-posting path. Always use system-level mouse/keyboard injection with instant human yield on any untagged real input.
- **Safety & human priority**:
  - Leave `Esc` completely untouched (passed through to games and apps).
  - Global emergency stop is `Ctrl+Alt+.` (`Control+Option+.` on macOS).
  - High-risk actions (send, delete, pay, submit, destructive commands) **never** auto-execute on timeout; they require explicit user confirmation bound to `(epoch, action, target, contentDigest)`.
  - Every held key/button must have a renewable hold timeout (default 2000 ms) and be released immediately on yield, emergency stop, or parent stdin EOF / disconnect.
- **Boundaries**: Windowed and borderless fullscreen only. No kernel-level input injection and no anti-cheat bypass.
- **Key identifiers**: Cross-process protocol always uses W3C `KeyboardEvent.code` strings (e.g., `KeyW`, `ArrowUp`, `Space`). Free text uses `type` separately.
- **No secrets in Git**: Never commit API keys, tokens, or `lark-cli` profiles/credentials.

## Engineering Workflow (SOAR DevFlow)

This repository uses [SOAR DevFlow](https://github.com/NJU-SOARLAB/soar-devflow) for project tracking and technical documentation:

- **Pre-Work Task Gate (Required)**: Before starting any substantive feature, performance optimization, cross-module refactor, or non-trivial bugfix, load skill `soar-devflow-tasks` first—check remote tasks to avoid duplicates, register a task via `create_task.py` (or append to the configured rolling minor-fix doc for tiny fixes), and after delivery run `sync_tasks.py` and `notify_delivery.py`. Pure Q&A does not create tasks; recording a plan does not authorize implementation or deployment.
- **Project Configs**: Task settings live in `.soar-devflow/tasks.json` (or legacy `docs/development_management/registry.json`); notification settings live in `.soar-devflow/notifications.json`; technical documentation settings live in `.soar-devflow/docs.json` (`mode: "vitepress"` or `"feishu-wiki"`). In multi-repo workspaces, run scripts from the target sub-repo or pass `--config`.
- **Technical Docs & Result Management**: When editing technical guides, references, specs, or research reports, load skill `soar-devflow-docs` and follow `.soar-devflow/docs.json` (`vitepress` site under `docs/site/`, or local Markdown + a separate Feishu Wiki result tree). **Never mix result docs into the process task overview tree**; run `check_docs.py --check` before finishing.
- **Integrity Rules**: Never commit credentials. Native tasks track real completion—keep native tasks open (`待人工验收` / `review`) whenever human judgment, UI/UX feel, or hardware verification is still required.
