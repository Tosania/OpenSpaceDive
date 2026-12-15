import { execFile, execFileSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { promisify } from "node:util";
import { shell } from "electron";
import type { SystemActionResult } from "@openspacedive/core";

const execFileAsync = promisify(execFile);

interface InstalledApp {
  name: string;
  norm: string;
  path: string;
}

const APP_ALIASES: Record<string, string[]> = {
  微信: ["WeChat", "微信"],
  企业微信: ["WeCom", "企业微信"],
  飞书: ["Lark", "Feishu", "飞书"],
  访达: ["Finder"],
  浏览器: ["Google Chrome", "Safari", "Microsoft Edge", "Arc"],
  谷歌浏览器: ["Google Chrome"],
  chrome: ["Google Chrome"],
  edge: ["Microsoft Edge"],
  设置: ["System Settings", "System Preferences"],
  系统设置: ["System Settings", "System Preferences"],
  终端: ["Terminal", "iTerm", "Warp"],
  群星: ["Stellaris"],
  网易云音乐: ["NeteaseMusic", "网易云音乐"],
  备忘录: ["Notes"],
  计算器: ["Calculator"],
  日历: ["Calendar"],
  提醒事项: ["Reminders"],
  信息: ["Messages"],
  邮件: ["Mail"],
  音乐: ["Music"],
  vscode: ["Visual Studio Code"],
  云原神: ["云原神", "Cloud Genshin"],
  原神: ["Genshin Impact", "原神"],
};

let cachedApps: { at: number; items: InstalledApp[] } | null = null;

function normalizeName(s: string): string {
  return s
    .trim()
    .replace(/\.(app|lnk|exe)$/i, "")
    .toLowerCase()
    .replace(/[\s_-]+/g, "");
}

function scanMacApps(): InstalledApp[] {
  const dirs = [
    "/Applications",
    join(homedir(), "Applications"),
    join(homedir(), "Applications", "Chrome Apps.localized"),
    "/System/Applications",
    "/System/Applications/Utilities",
  ];
  const seen = new Set<string>();
  const out: InstalledApp[] = [];
  for (const dir of dirs) {
    if (!existsSync(dir)) continue;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const ent of entries) {
      if (!ent.name.endsWith(".app")) continue;
      const name = ent.name.slice(0, -4);
      const norm = normalizeName(name);
      if (seen.has(norm)) continue;
      seen.add(norm);
      out.push({ name, norm, path: join(dir, ent.name) });
    }
  }
  return out;
}

function scanWindowsApps(): InstalledApp[] {
  const roots = [
    process.env.ProgramData ? join(process.env.ProgramData, "Microsoft", "Windows", "Start Menu", "Programs") : "",
    process.env.APPDATA ? join(process.env.APPDATA, "Microsoft", "Windows", "Start Menu", "Programs") : "",
  ].filter(Boolean);
  const seen = new Set<string>();
  const out: InstalledApp[] = [];
  const walk = (dir: string, depth: number) => {
    if (depth > 2 || !existsSync(dir)) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const ent of entries) {
      const full = join(dir, ent.name);
      if (ent.isDirectory()) {
        walk(full, depth + 1);
      } else if (ent.name.toLowerCase().endsWith(".lnk")) {
        const name = basename(ent.name, ".lnk");
        const norm = normalizeName(name);
        if (!norm || seen.has(norm)) continue;
        seen.add(norm);
        out.push({ name, norm, path: full });
      }
    }
  };
  for (const r of roots) walk(r, 0);
  return out;
}

function getInstalledApps(): InstalledApp[] {
  const now = Date.now();
  if (cachedApps && now - cachedApps.at < 30_000) {
    return cachedApps.items;
  }
  const items =
    process.platform === "darwin"
      ? scanMacApps()
      : process.platform === "win32"
        ? scanWindowsApps()
        : [];
  cachedApps = { at: now, items };
  return items;
}

function findMatchingApp(query: string, apps: InstalledApp[]): { match: InstalledApp | null; closest: string[] } {
  const qNorm = normalizeName(query);
  const aliasList = APP_ALIASES[query.trim()] ?? APP_ALIASES[qNorm] ?? [];
  const candidates = [query, ...aliasList].map(normalizeName).filter(Boolean);

  for (const c of candidates) {
    const exact = apps.find((a) => a.norm === c);
    if (exact) return { match: exact, closest: [] };
  }
  const partials: InstalledApp[] = [];
  for (const a of apps) {
    if (candidates.some((c) => c.length >= 2 && (a.norm.includes(c) || c.includes(a.norm)))) {
      partials.push(a);
    }
  }
  if (partials.length === 1) {
    return { match: partials[0]!, closest: [] };
  }
  if (partials.length > 1) {
    partials.sort((a, b) => a.name.length - b.name.length);
    return { match: partials[0]!, closest: partials.slice(1, 5).map((a) => a.name) };
  }
  // Soft single-char overlap for helpful suggestions when nothing matched.
  const chars = Array.from(new Set(qNorm.split(""))).filter((ch) => ch.length > 0);
  const scored = apps
    .map((a) => ({
      name: a.name,
      score: chars.filter((ch) => a.norm.includes(ch)).length,
    }))
    .filter((s) => s.score >= Math.min(2, chars.length) && s.score > 0)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map((s) => s.name);
  return { match: null, closest: scored };
}

export async function openAppViaOs(rawName: string): Promise<SystemActionResult> {
  const name = rawName.trim();
  if (!name || name.startsWith("-") || name.includes("..") || name.includes("/") || name.includes("\\")) {
    return { ok: false, message: `invalid app name: ${rawName}` };
  }
  const apps = getInstalledApps();
  const { match, closest } = findMatchingApp(name, apps);

  if (process.platform === "darwin") {
    const target = match ? match.path : name;
    try {
      await execFileAsync("open", ["-a", target], { timeout: 5000 });
      return { ok: true, message: `opened ${match ? match.name : name}` };
    } catch {
      const hint = closest.length > 0 ? ` (closest installed: ${closest.join(", ")})` : "";
      return { ok: false, message: `app not installed: ${name}${hint}` };
    }
  }

  if (process.platform === "win32") {
    if (match) {
      const err = await shell.openPath(match.path);
      return err ? { ok: false, message: err } : { ok: true, message: `opened ${match.name}` };
    }
    const safe = name.replace(/'/g, "''");
    try {
      await execFileAsync("powershell.exe", ["-NoProfile", "-Command", `Start-Process -FilePath '${safe}'`], {
        timeout: 5000,
      });
      return { ok: true, message: `opened ${name}` };
    } catch {
      const hint = closest.length > 0 ? ` (closest installed: ${closest.join(", ")})` : "";
      return { ok: false, message: `app not installed: ${name}${hint}` };
    }
  }

  return { ok: false, message: `open_app is unsupported on ${process.platform}` };
}

export async function openUrlViaOs(rawUrl: string): Promise<SystemActionResult> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return { ok: false, message: `invalid URL: ${rawUrl}` };
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    return { ok: false, message: `blocked non-http(s) URL scheme: ${parsed.protocol}` };
  }
  try {
    await shell.openExternal(parsed.toString());
    return { ok: true, message: `opened ${parsed.hostname} in default browser` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

const MAC_KEYCODE_NAMES: Record<number, string> = {
  0: "a", 1: "s", 2: "d", 3: "f", 4: "h", 5: "g", 6: "z", 7: "x", 8: "c", 9: "v",
  11: "b", 12: "q", 13: "w", 14: "e", 15: "r", 16: "y", 17: "t", 31: "o", 32: "u",
  34: "i", 35: "p", 37: "l", 38: "j", 40: "k", 45: "n", 46: "m", 49: "space",
};

function decodeMacSymbolicHotkey(entry: unknown): string | null {
  if (!entry || typeof entry !== "object") return null;
  const rec = entry as { enabled?: boolean; value?: { parameters?: number[] } };
  if (rec.enabled !== true) return null;
  const params = rec.value?.parameters;
  if (!Array.isArray(params) || params.length < 3) return null;
  const keyCode = Number(params[1]);
  const mods = Number(params[2]);
  const keyName = MAC_KEYCODE_NAMES[keyCode];
  if (!keyName) return null;
  const parts: string[] = [];
  if (mods & 0x40000) parts.push("ctrl");
  if (mods & 0x80000) parts.push("alt");
  if (mods & 0x20000) parts.push("shift");
  if (mods & 0x100000) parts.push("cmd");
  parts.push(keyName);
  return parts.join("+");
}

export function detectEnvironmentHint(): string {
  if (process.platform === "darwin") {
    let spotlight: string | null = "cmd+space";
    let inputSwitch: string | null = null;
    try {
      const plist = execFileSync("defaults", ["export", "com.apple.symbolichotkeys", "-"], {
        timeout: 2000,
        stdio: ["ignore", "pipe", "ignore"],
      });
      const jsonText = execFileSync("plutil", ["-convert", "json", "-o", "-", "-"], {
        input: plist,
        timeout: 2000,
        encoding: "utf8",
      });
      const parsed = JSON.parse(jsonText) as { AppleSymbolicHotKeys?: Record<string, unknown> };
      const hk = parsed.AppleSymbolicHotKeys ?? {};
      spotlight = decodeMacSymbolicHotkey(hk["64"]);
      inputSwitch = decodeMacSymbolicHotkey(hk["60"]);
    } catch {
      // Keep safe defaults if defaults/plutil is unavailable.
    }
    const parts = ["OS: macOS."];
    if (spotlight) {
      parts.push(`Spotlight shortcut is ${spotlight}.`);
    } else {
      parts.push("Spotlight shortcut is disabled.");
    }
    if (inputSwitch) {
      parts.push(`${inputSwitch} switches input source (do NOT use it for Spotlight).`);
    }
    parts.push("Prefer open_app / open_url over shortcuts; wait 350 ms after any launcher shortcut before typing.");
    return parts.join(" ");
  }
  if (process.platform === "win32") {
    return "OS: Windows. Start menu shortcut is win. Prefer open_app / open_url over shortcuts; wait 350 ms after opening Start before typing.";
  }
  return `OS: ${process.platform}. Prefer open_app / open_url over shortcuts.`;
}
