import {
  DEFAULT_HOLD_MS,
  DEFAULT_HOLD_TTL_MS,
  type DriverAction,
  type MouseButton,
  type Rect,
  type WatchPredicate,
} from "./protocol.js";

export type ParsedCommand =
  | { kind: "action"; action: DriverAction; raw: string; target?: { x: number; y: number } }
  | {
      kind: "watch";
      roi: Rect;
      predicate: WatchPredicate;
      ttlMs: number;
      onHit: "wake" | DriverAction;
      raw: string;
    }
  | { kind: "point"; x: number; y: number; label?: string; raw: string }
  | { kind: "open_app"; name: string; raw: string }
  | { kind: "open_url"; url: string; raw: string }
  | { kind: "release_all"; raw: string }
  | { kind: "keep"; raw: string }
  | { kind: "wait"; ms: number; raw: string }
  | { kind: "say"; text: string; raw: string }
  | { kind: "done"; summary: string; raw: string };

export interface CommandParseError {
  ok: false;
  raw: string;
  reason: string;
}

export interface CommandParseSuccess {
  ok: true;
  command: ParsedCommand;
}

export type CommandParseResult = CommandParseSuccess | CommandParseError;

function tokenize(line: string): string[] | null {
  const tokens: string[] = [];
  let i = 0;
  while (i < line.length) {
    while (i < line.length && /\s/.test(line[i] ?? "")) i++;
    if (i >= line.length) break;
    const ch = line[i];
    if (ch === '"') {
      i++;
      let buf = "";
      let closed = false;
      while (i < line.length) {
        const c = line[i];
        if (c === "\\" && i + 1 < line.length) {
          const next = line[i + 1];
          if (next === "n") buf += "\n";
          else if (next === "t") buf += "\t";
          else if (next === '"' || next === "\\") buf += next;
          else buf += next;
          i += 2;
          continue;
        }
        if (c === '"') {
          i++;
          closed = true;
          break;
        }
        buf += c;
        i++;
      }
      if (!closed) return null;
      tokens.push(buf);
    } else {
      let start = i;
      while (i < line.length && !/\s/.test(line[i] ?? "")) i++;
      tokens.push(line.slice(start, i));
    }
  }
  return tokens;
}

function parseIntArg(raw: string | undefined): number | null {
  if (raw === undefined || !/^-?\d+$/.test(raw)) return null;
  const n = Number(raw);
  return Number.isSafeInteger(n) ? n : null;
}

function parseButton(raw: string | undefined, fallback: MouseButton = "left"): MouseButton | null {
  if (raw === undefined) return fallback;
  if (raw === "left" || raw === "right" || raw === "middle") return raw;
  return null;
}

const KEY_ALIASES: Record<string, string> = {
  ctrl: "ControlLeft",
  control: "ControlLeft",
  rctrl: "ControlRight",
  alt: "AltLeft",
  option: "AltLeft",
  ralt: "AltRight",
  shift: "ShiftLeft",
  rshift: "ShiftRight",
  cmd: "MetaLeft",
  meta: "MetaLeft",
  win: "MetaLeft",
  super: "MetaLeft",
  rcmd: "MetaRight",
  enter: "Enter",
  return: "Enter",
  esc: "Escape",
  escape: "Escape",
  space: "Space",
  tab: "Tab",
  backspace: "Backspace",
  delete: "Delete",
  up: "ArrowUp",
  down: "ArrowDown",
  left: "ArrowLeft",
  right: "ArrowRight",
  home: "Home",
  end: "End",
  pageup: "PageUp",
  pagedown: "PageDown",
  dot: "Period",
  ".": "Period",
  ",": "Comma",
  "/": "Slash",
  "-": "Minus",
  "=": "Equal",
};

/**
 * Normalizes a human-friendly key token into a W3C KeyboardEvent.code.
 */
export function normalizeKeyCode(token: string): string | null {
  const trimmed = token.trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (KEY_ALIASES[lower]) return KEY_ALIASES[lower]!;
  if (/^[a-z]$/.test(lower)) return `Key${lower.toUpperCase()}`;
  if (/^[0-9]$/.test(lower)) return `Digit${lower}`;
  if (/^f([1-9]|1[0-2])$/.test(lower)) return lower.toUpperCase();
  // Already looks like a W3C code (e.g. KeyW, ArrowUp, ControlLeft, Numpad0)
  if (/^(Key[A-Z]|Digit[0-9]|Arrow(Up|Down|Left|Right)|Control(Left|Right)|Alt(Left|Right)|Shift(Left|Right)|Meta(Left|Right)|Numpad[0-9A-Za-z]+|F([1-9]|1[0-2])|Enter|Escape|Space|Tab|Backspace|Delete|Home|End|PageUp|PageDown|Period|Comma|Slash|Backslash|Minus|Equal|Bracket(Left|Right)|Semicolon|Quote|Backquote)$/.test(trimmed)) {
    return trimmed;
  }
  return null;
}

export function parseCommandLine(line: string): CommandParseResult | null {
  const raw = line.trim();
  if (!raw || raw.startsWith("#") || raw.startsWith("//") || raw.startsWith("```")) {
    return null;
  }
  const tokens = tokenize(raw);
  if (!tokens || tokens.length === 0) {
    return { ok: false, raw, reason: "unterminated quote" };
  }
  const verb = tokens[0]!.toLowerCase();

  switch (verb) {
    case "move":
    case "hover": {
      const x = parseIntArg(tokens[1]);
      const y = parseIntArg(tokens[2]);
      if (x === null || y === null) return { ok: false, raw, reason: "move requires X Y" };
      return { ok: true, command: { kind: "action", action: { kind: "move_to", x, y }, target: { x, y }, raw } };
    }
    case "move_by": {
      const dx = parseIntArg(tokens[1]);
      const dy = parseIntArg(tokens[2]);
      if (dx === null || dy === null) return { ok: false, raw, reason: "move_by requires DX DY" };
      return { ok: true, command: { kind: "action", action: { kind: "move_by", dx, dy }, raw } };
    }
    case "click":
    case "double": {
      const x = parseIntArg(tokens[1]);
      const y = parseIntArg(tokens[2]);
      if (x === null || y === null) return { ok: false, raw, reason: `${verb} requires X Y` };
      let button: MouseButton | null = "left";
      let count = verb === "double" ? 2 : 1;
      if (verb === "click") {
        let nextIdx = 3;
        const tok3 = tokens[3];
        if (tok3 && !/^x\d+$/i.test(tok3)) {
          button = parseButton(tok3, "left");
          if (!button) return { ok: false, raw, reason: "invalid mouse button" };
          nextIdx = 4;
        }
        const repTok = tokens[nextIdx];
        if (repTok) {
          const match = /^x(\d+)$/i.exec(repTok);
          if (!match) return { ok: false, raw, reason: "invalid click repeat (use x2/x3)" };
          count = Math.max(1, Math.min(5, Number(match[1])));
        }
      }
      return {
        ok: true,
        command: {
          kind: "action",
          action: { kind: "click", x, y, button, count, hold_ms: DEFAULT_HOLD_MS },
          target: { x, y },
          raw,
        },
      };
    }
    case "drag": {
      const x1 = parseIntArg(tokens[1]);
      const y1 = parseIntArg(tokens[2]);
      const x2 = parseIntArg(tokens[3]);
      const y2 = parseIntArg(tokens[4]);
      if (x1 === null || y1 === null || x2 === null || y2 === null) {
        return { ok: false, raw, reason: "drag requires X1 Y1 X2 Y2" };
      }
      const button = parseButton(tokens[5], "left");
      if (!button) return { ok: false, raw, reason: "invalid mouse button" };
      return {
        ok: true,
        command: {
          kind: "action",
          action: { kind: "drag_to", x1, y1, x2, y2, button, steps: 8, step_ms: 12 },
          target: { x: x1, y: y1 },
          raw,
        },
      };
    }
    case "drag_by": {
      const dx = parseIntArg(tokens[1]);
      const dy = parseIntArg(tokens[2]);
      if (dx === null || dy === null) return { ok: false, raw, reason: "drag_by requires DX DY" };
      const button = parseButton(tokens[3], "left");
      if (!button) return { ok: false, raw, reason: "invalid mouse button" };
      return {
        ok: true,
        command: { kind: "action", action: { kind: "drag_by", dx, dy, button }, raw },
      };
    }
    case "scroll": {
      const rawDx = parseIntArg(tokens[1]);
      const rawDy = parseIntArg(tokens[2]);
      if (rawDx === null || rawDy === null) return { ok: false, raw, reason: "scroll requires DX DY [X Y]" };
      const dx = Math.max(-2400, Math.min(2400, rawDx));
      const dy = Math.max(-2400, Math.min(2400, rawDy));
      const x = tokens[3] !== undefined ? parseIntArg(tokens[3]) : null;
      const y = tokens[4] !== undefined ? parseIntArg(tokens[4]) : null;
      if ((tokens[3] !== undefined && x === null) || (tokens[4] !== undefined && y === null)) {
        return { ok: false, raw, reason: "invalid scroll coordinates" };
      }
      const action: DriverAction =
        x !== null && y !== null ? { kind: "scroll", dx, dy, x, y } : { kind: "scroll", dx, dy };
      return {
        ok: true,
        command: {
          kind: "action",
          action,
          ...(x !== null && y !== null ? { target: { x, y } } : {}),
          raw,
        },
      };
    }
    case "type": {
      if (tokens[1] === undefined) return { ok: false, raw, reason: 'type requires "text"' };
      return { ok: true, command: { kind: "action", action: { kind: "type_text", text: tokens[1] }, raw } };
    }
    case "press":
    case "key": {
      const spec = tokens[1];
      if (!spec) return { ok: false, raw, reason: "press requires KEY or KEY+KEY" };
      const parts = spec.split("+").filter(Boolean);
      const codes: string[] = [];
      for (const p of parts) {
        const code = normalizeKeyCode(p);
        if (!code) return { ok: false, raw, reason: `unknown key: ${p}` };
        codes.push(code);
      }
      const holdMs = tokens[2] !== undefined ? parseIntArg(tokens[2]) : DEFAULT_HOLD_MS;
      if (holdMs === null || holdMs < 0 || holdMs > 5000) {
        return { ok: false, raw, reason: "hold_ms must be 0..5000" };
      }
      if (codes.length === 1) {
        return {
          ok: true,
          command: { kind: "action", action: { kind: "key_tap", code: codes[0]!, hold_ms: holdMs }, raw },
        };
      }
      return {
        ok: true,
        command: { kind: "action", action: { kind: "key_chord", codes, hold_ms: holdMs }, raw },
      };
    }
    case "hold": {
      const target = tokens[1];
      if (!target) return { ok: false, raw, reason: "hold requires KEY or mouse [button]" };
      if (target.toLowerCase() === "mouse") {
        const button = parseButton(tokens[2], "left");
        if (!button) return { ok: false, raw, reason: "invalid mouse button" };
        const ttl = tokens[3] !== undefined ? parseIntArg(tokens[3]) : DEFAULT_HOLD_TTL_MS;
        if (ttl === null || ttl <= 0) return { ok: false, raw, reason: "invalid ttl_ms" };
        return { ok: true, command: { kind: "action", action: { kind: "mouse_down", button, ttl_ms: ttl }, raw } };
      }
      const code = normalizeKeyCode(target);
      if (!code) return { ok: false, raw, reason: `unknown key: ${target}` };
      const ttl = tokens[2] !== undefined ? parseIntArg(tokens[2]) : DEFAULT_HOLD_TTL_MS;
      if (ttl === null || ttl <= 0) return { ok: false, raw, reason: "invalid ttl_ms" };
      return { ok: true, command: { kind: "action", action: { kind: "key_down", code, ttl_ms: ttl }, raw } };
    }
    case "release": {
      const target = tokens[1];
      if (!target) return { ok: false, raw, reason: "release requires KEY, mouse [button], or all" };
      if (target.toLowerCase() === "all") {
        return { ok: true, command: { kind: "release_all", raw } };
      }
      if (target.toLowerCase() === "mouse") {
        const button = parseButton(tokens[2], "left");
        if (!button) return { ok: false, raw, reason: "invalid mouse button" };
        return { ok: true, command: { kind: "action", action: { kind: "mouse_up", button }, raw } };
      }
      const code = normalizeKeyCode(target);
      if (!code) return { ok: false, raw, reason: `unknown key: ${target}` };
      return { ok: true, command: { kind: "action", action: { kind: "key_up", code }, raw } };
    }
    case "point": {
      const x = parseIntArg(tokens[1]);
      const y = parseIntArg(tokens[2]);
      if (x === null || y === null) return { ok: false, raw, reason: "point requires X Y [label]" };
      return {
        ok: true,
        command: { kind: "point", x, y, ...(tokens[3] ? { label: tokens[3] } : {}), raw },
      };
    }
    case "watch": {
      const mode = tokens[1]?.toLowerCase();
      const x = parseIntArg(tokens[2]);
      const y = parseIntArg(tokens[3]);
      const w = parseIntArg(tokens[4]);
      const h = parseIntArg(tokens[5]);
      if ((mode !== "diff" && mode !== "color") || x === null || y === null || w === null || h === null || w <= 0 || h <= 0) {
        return { ok: false, raw, reason: "watch requires diff|color X Y W H ..." };
      }
      const roi: Rect = { x: Math.max(0, x), y: Math.max(0, y), w, h };
      let predicate: WatchPredicate;
      let cursor = 6;
      if (mode === "diff") {
        const thresh = Number(tokens[6]);
        if (!Number.isFinite(thresh) || thresh <= 0) {
          return { ok: false, raw, reason: "watch diff requires positive threshold" };
        }
        cursor = 7;
        const frames = tokens[cursor] && /^\d+$/.test(tokens[cursor]!) ? Number(tokens[cursor++]) : 2;
        predicate = { kind: "frame_diff", threshold: thresh, consecutive_frames: Math.max(1, Math.min(10, frames)) };
      } else {
        const parseRange = (s: string | undefined): [number, number] | null => {
          if (!s) return null;
          const m = /^(\d+)-(\d+)$/.exec(s);
          if (!m) return null;
          const a = Math.min(255, Number(m[1]));
          const b = Math.min(255, Number(m[2]));
          return a <= b ? [a, b] : [b, a];
        };
        const r = parseRange(tokens[6]);
        const g = parseRange(tokens[7]);
        const b = parseRange(tokens[8]);
        if (!r || !g || !b) {
          return { ok: false, raw, reason: "watch color requires R0-R1 G0-G1 B0-B1" };
        }
        cursor = 9;
        const frames = tokens[cursor] && /^\d+$/.test(tokens[cursor]!) ? Number(tokens[cursor++]) : 2;
        predicate = { kind: "mean_color", r, g, b, consecutive_frames: Math.max(1, Math.min(10, frames)) };
      }
      let ttlMs = 30000;
      if (tokens[cursor] && /^\d+$/.test(tokens[cursor]!)) {
        ttlMs = Math.max(100, Math.min(600000, Number(tokens[cursor++])));
      }
      let onHit: "wake" | DriverAction = "wake";
      if (tokens[cursor]?.toLowerCase() === "press" && tokens[cursor + 1]) {
        const code = normalizeKeyCode(tokens[cursor + 1]!);
        if (!code) return { ok: false, raw, reason: `unknown watch key: ${tokens[cursor + 1]}` };
        onHit = { kind: "key_tap", code, hold_ms: DEFAULT_HOLD_MS };
      }
      return { ok: true, command: { kind: "watch", roi, predicate, ttlMs, onHit, raw } };
    }
    case "open_app": {
      const name = tokens[1]?.trim();
      if (!name) return { ok: false, raw, reason: 'open_app requires "AppName"' };
      return { ok: true, command: { kind: "open_app", name, raw } };
    }
    case "open_url": {
      const url = tokens[1]?.trim();
      if (!url || !/^https?:\/\/\S+$/i.test(url)) {
        return { ok: false, raw, reason: 'open_url requires an http(s):// URL' };
      }
      return { ok: true, command: { kind: "open_url", url, raw } };
    }
    case "keep":
    case "noop": {
      return { ok: true, command: { kind: "keep", raw } };
    }
    case "wait": {
      const ms = parseIntArg(tokens[1]);
      if (ms === null || ms < 0 || ms > 60000) return { ok: false, raw, reason: "wait requires 0..60000 ms" };
      return { ok: true, command: { kind: "wait", ms, raw } };
    }
    case "say": {
      if (tokens[1] === undefined) return { ok: false, raw, reason: 'say requires "text"' };
      return { ok: true, command: { kind: "say", text: tokens[1], raw } };
    }
    case "done": {
      return { ok: true, command: { kind: "done", summary: tokens[1] ?? "", raw } };
    }
    default:
      return { ok: false, raw, reason: `unknown verb: ${verb}` };
  }
}

const KNOWN_VERBS_RE =
  /^(click|double|move_by|move|drag_by|drag|scroll|type|press|hold|release|keep|open_app|open_url|watch|point|wait|say|done)(?=\s|$)/i;

/**
 * Splits lines where a model omitted a newline right after a closing quote, e.g.
 * `open_app "Finder"keep` or `type "hi"click 100 200`, while ignoring escaped quotes inside strings.
 */
export function splitGluedCommandLine(line: string): string[] {
  const parts: string[] = [];
  let segStart = 0;
  let inQuote = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (inQuote) {
      if (ch === "\\" && i + 1 < line.length) {
        i++;
        continue;
      }
      if (ch === '"') {
        inQuote = false;
        const tail = line.slice(i + 1);
        if (tail.length > 0 && !/^\s/.test(tail) && KNOWN_VERBS_RE.test(tail)) {
          parts.push(line.slice(segStart, i + 1));
          segStart = i + 1;
        }
      }
    } else if (ch === '"') {
      inQuote = true;
    }
  }
  const rest = line.slice(segStart);
  if (rest.trim().length > 0 || parts.length === 0) {
    parts.push(rest);
  }
  return parts;
}

/**
 * Feeds streamed text chunks from a model and emits completed commands line by line,
 * so earlier actions can start before the model finishes generating.
 */
export class StreamCommandParser {
  private buffer = "";

  push(chunk: string): CommandParseResult[] {
    this.buffer += chunk;
    const results: CommandParseResult[] = [];
    let newlineIdx = this.buffer.indexOf("\n");
    while (newlineIdx !== -1) {
      const line = this.buffer.slice(0, newlineIdx);
      this.buffer = this.buffer.slice(newlineIdx + 1);
      for (const sub of splitGluedCommandLine(line)) {
        const parsed = parseCommandLine(sub);
        if (parsed) results.push(parsed);
      }
      newlineIdx = this.buffer.indexOf("\n");
    }
    return results;
  }

  flush(): CommandParseResult[] {
    const rest = this.buffer;
    this.buffer = "";
    const results: CommandParseResult[] = [];
    for (const sub of splitGluedCommandLine(rest)) {
      const parsed = parseCommandLine(sub);
      if (parsed) results.push(parsed);
    }
    return results;
  }

  reset(): void {
    this.buffer = "";
  }
}
