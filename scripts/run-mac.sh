#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
APP="$REPO_ROOT/release/OpenSpaceDive.app"

if [[ ! -d "$APP" ]]; then
  echo "OpenSpaceDive.app not found; building it first..."
  bash "$REPO_ROOT/scripts/package-macos-app.sh"
fi

# Launch via macOS LaunchServices (`open`) instead of executing the binary directly
# from Terminal, so macOS attributes Accessibility / Input Monitoring / Screen Recording
# permissions to OpenSpaceDive.app itself rather than your terminal app.
OPEN_ARGS=(-n -a "$APP" --env "OSD_REAL_INPUT=${OSD_REAL_INPUT:-1}")
if [[ -n "${DEEPSEEK_API_KEY:-}" ]]; then
  OPEN_ARGS+=(--env "DEEPSEEK_API_KEY=${DEEPSEEK_API_KEY}")
fi
if [[ -n "${DEEPSEEK_BASE_URL:-}" ]]; then
  OPEN_ARGS+=(--env "DEEPSEEK_BASE_URL=${DEEPSEEK_BASE_URL}")
fi
if [[ -n "${DEEPSEEK_MODEL:-}" ]]; then
  OPEN_ARGS+=(--env "DEEPSEEK_MODEL=${DEEPSEEK_MODEL}")
fi
if [[ -n "${DASHSCOPE_API_KEY:-}" ]]; then
  OPEN_ARGS+=(--env "DASHSCOPE_API_KEY=${DASHSCOPE_API_KEY}")
fi
if [[ -n "${QWEN_REALTIME_MODEL:-}" ]]; then
  OPEN_ARGS+=(--env "QWEN_REALTIME_MODEL=${QWEN_REALTIME_MODEL}")
fi
if [[ -n "${QWEN_VOICE:-}" ]]; then
  OPEN_ARGS+=(--env "QWEN_VOICE=${QWEN_VOICE}")
fi
if [[ -n "${OSD_INITIAL_GOAL:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_INITIAL_GOAL=${OSD_INITIAL_GOAL}")
fi
if [[ -n "${OSD_CONTINUOUS:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_CONTINUOUS=${OSD_CONTINUOUS}")
fi
if [[ -n "${OSD_REASONING_EFFORT:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_REASONING_EFFORT=${OSD_REASONING_EFFORT}")
fi
if [[ -n "${OSD_DISABLE_THINKING:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_DISABLE_THINKING=${OSD_DISABLE_THINKING}")
fi
if [[ -n "${OSD_PIPELINE_DEPTH:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_PIPELINE_DEPTH=${OSD_PIPELINE_DEPTH}")
fi
if [[ -n "${OSD_TARGET_TICK_MS:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_TARGET_TICK_MS=${OSD_TARGET_TICK_MS}")
fi
if [[ -n "${OSD_MAX_EDGE:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_MAX_EDGE=${OSD_MAX_EDGE}")
fi
if [[ -n "${OSD_SINGLE_SHOT_MAX_EDGE:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_SINGLE_SHOT_MAX_EDGE=${OSD_SINGLE_SHOT_MAX_EDGE}")
fi
if [[ -n "${OSD_JPEG_QUALITY:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_JPEG_QUALITY=${OSD_JPEG_QUALITY}")
fi
if [[ -n "${OSD_RECORD_OVERLAY:-}" ]]; then
  OPEN_ARGS+=(--env "OSD_RECORD_OVERLAY=${OSD_RECORD_OVERLAY}")
fi

exec env -u ELECTRON_RUN_AS_NODE open "${OPEN_ARGS[@]}"
