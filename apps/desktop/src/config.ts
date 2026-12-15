import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

export interface DesktopConfig {
  deepseekApiKey: string;
  deepseekBaseUrl: string;
  deepseekModel: string;
  disableThinking: boolean;
  dashscopeApiKey: string;
  qwenRealtimeModel: string;
  qwenVoice: string;
  realInput: boolean;
  fps: number;
  maxEdge: number;
  jpegQuality: number;
}

function parseDotEnv(filePath: string): Record<string, string> {
  if (!existsSync(filePath)) return {};
  const out: Record<string, string> = {};
  const lines = readFileSync(filePath, "utf8").split(/\r?\n/);
  for (const raw of lines) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let val = line.slice(eq + 1).trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    out[key] = val;
  }
  return out;
}

export function loadConfig(repoRoot: string, defaultRealInput = false): DesktopConfig {
  const userEnv = parseDotEnv(join(homedir(), ".config", "openspacedive", ".env"));
  const repoEnv = parseDotEnv(join(repoRoot, ".env"));
  const get = (k: string, fallback = ""): string =>
    process.env[k] ?? userEnv[k] ?? repoEnv[k] ?? fallback;
  const num = (k: string, fallback: number, min: number, max: number): number => {
    const v = Number(get(k, String(fallback)));
    if (!Number.isFinite(v)) return fallback;
    return Math.max(min, Math.min(max, Math.round(v)));
  };

  const model = get("DEEPSEEK_MODEL", "deepseek-flash");
  const thinkingRaw = get("OSD_DISABLE_THINKING", "");
  const disableThinking = thinkingRaw ? thinkingRaw === "1" : /deepseek/i.test(model);
  return {
    deepseekApiKey: get("DEEPSEEK_API_KEY"),
    deepseekBaseUrl: get("DEEPSEEK_BASE_URL", "https://api.deepseek.com/v1"),
    deepseekModel: model,
    disableThinking,
    dashscopeApiKey: get("DASHSCOPE_API_KEY"),
    qwenRealtimeModel: get("QWEN_REALTIME_MODEL", "qwen3.8-omni-flash-realtime"),
    qwenVoice: get("QWEN_VOICE", "Serena"),
    realInput: get("OSD_REAL_INPUT", defaultRealInput ? "1" : "0") === "1",
    fps: num("OSD_FPS", 15, 1, 60),
    maxEdge: num("OSD_MAX_EDGE", 768, 544, 2560),
    jpegQuality: num("OSD_JPEG_QUALITY", 60, 30, 95),
  };
}
