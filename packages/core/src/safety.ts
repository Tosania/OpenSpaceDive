import type { DriverAction, Point, Rect } from "./protocol.js";

export type ObservedInputKind =
  | "key_down"
  | "key_up"
  | "mouse_down"
  | "mouse_up"
  | "mouse_move"
  | "mouse_drag"
  | "scroll";

export interface ObservedInput {
  kind: ObservedInputKind;
  isOurs: boolean;
  tsMs: number;
  code?: string;
  ctrl?: boolean;
  alt?: boolean;
  x?: number;
  y?: number;
}

export type ArbiterDecision = "ignore" | "yield" | "emergency_stop";

export interface PointerAnchor {
  x: number;
  y: number;
  tsMs: number;
}

interface MoveSample {
  dist: number;
  tsMs: number;
}

/**
 * Pure human-priority arbiter.
 * - Tagged self-events are always ignored.
 * - Ctrl + Alt + Period triggers global emergency stop.
 * - Esc is passed through without triggering stop (used by games).
 * - Any untagged key/button/scroll/drag, or mouse motion >= 12 px within 150 ms, yields immediately.
 */
export class InputArbiter {
  readonly moveThresholdPx: number;
  readonly moveWindowMs: number;
  private moves: MoveSample[] = [];
  private lastPos: Point | null = null;
  private _lastUserAnchor: PointerAnchor | null = null;
  private _lastUserInputMs: number | null = null;

  constructor(options: { moveThresholdPx?: number; moveWindowMs?: number } = {}) {
    this.moveThresholdPx = options.moveThresholdPx ?? 12;
    this.moveWindowMs = options.moveWindowMs ?? 150;
  }

  get lastUserAnchor(): PointerAnchor | null {
    return this._lastUserAnchor;
  }

  get lastUserInputMs(): number | null {
    return this._lastUserInputMs;
  }

  observe(event: ObservedInput, agentActive: boolean): ArbiterDecision {
    if (event.isOurs) return "ignore";

    if (event.x !== undefined && event.y !== undefined) {
      this._lastUserAnchor = { x: event.x, y: event.y, tsMs: event.tsMs };
    }
    this._lastUserInputMs = event.tsMs;

    if (event.kind === "key_down" && event.code === "Period" && event.ctrl && event.alt) {
      return "emergency_stop";
    }

    // Esc is intentionally NOT treated as a special kill switch so games keep it.
    if (!agentActive) {
      if (event.kind === "mouse_move" && event.x !== undefined && event.y !== undefined) {
        this.lastPos = { x: event.x, y: event.y };
      }
      return "ignore";
    }

    switch (event.kind) {
      case "key_down":
      case "mouse_down":
      case "mouse_drag":
      case "scroll":
        return "yield";
      case "mouse_move": {
        if (event.x === undefined || event.y === undefined) return "ignore";
        if (this.lastPos) {
          const dist = Math.hypot(event.x - this.lastPos.x, event.y - this.lastPos.y);
          this.moves.push({ dist, tsMs: event.tsMs });
        }
        this.lastPos = { x: event.x, y: event.y };
        const cutoff = event.tsMs - this.moveWindowMs;
        this.moves = this.moves.filter((m) => m.tsMs >= cutoff);
        const total = this.moves.reduce((acc, m) => acc + m.dist, 0);
        return total >= this.moveThresholdPx ? "yield" : "ignore";
      }
      case "key_up":
      case "mouse_up":
        return "ignore";
    }
  }
}

export interface FrameRecord {
  seq: number;
  tsMs: number;
  /** null means unknown changed region (treated conservatively as full-screen change). */
  changedRect: Rect | null;
}

/**
 * Local staleness checker (adapted from freefall's FrameHistory):
 * Only treats a command as stale when both:
 * 1. The base frame is older than `staleMs` (default 1500 ms), and
 * 2. A later frame changed inside a `radiusPx` (default 48 px) box around `point`.
 */
export class FrameHistory {
  readonly staleMs: number;
  readonly capacity: number;
  private entries: FrameRecord[] = [];

  constructor(options: { staleMs?: number; capacity?: number } = {}) {
    this.staleMs = options.staleMs ?? 1500;
    this.capacity = options.capacity ?? 64;
  }

  record(entry: FrameRecord): void {
    this.entries.push(entry);
    if (this.entries.length > this.capacity) {
      this.entries.splice(0, this.entries.length - this.capacity);
    }
  }

  isStale(baseSeq: number | undefined, nowMs: number, point?: Point, radiusPx = 48): boolean {
    if (baseSeq === undefined) return false;
    const base = this.entries.find((e) => e.seq === baseSeq);
    if (!base) return false;
    if (nowMs - base.tsMs <= this.staleMs) return false;
    const later = this.entries.filter((e) => e.seq > baseSeq);
    if (later.length === 0) return false;
    // Actions without a target coordinate (e.g. keyboard shortcuts, typing, relative moves)
    // must not be discarded just because an unrelated pixel (clock/cursor/loader) changed.
    if (!point) return false;
    for (const e of later) {
      const r = e.changedRect;
      if (r === null) return true;
      if (r.w === 0 || r.h === 0) continue; // heartbeat: nothing changed
      const intersects =
        point.x + radiusPx >= r.x &&
        point.x - radiusPx <= r.x + r.w &&
        point.y + radiusPx >= r.y &&
        point.y - radiusPx <= r.y + r.h;
      if (intersects) return true;
    }
    return false;
  }
}

export type GateRisk =
  | { level: "allow" }
  | { level: "confirm"; reason: string; summary: string; digest: string }
  | { level: "deny"; reason: string };

const DANGEROUS_TEXT =
  /(rm\s+-[a-z]*r[a-z]*f|rm\s+-[a-z]*f[a-z]*r|\bsudo\b|\bmkfs\b|\bdd\s+if=|:\(\)\s*\{|curl[^|]*\|\s*(ba|z)?sh|wget[^|]*\|\s*(ba|z)?sh|\bdiskutil\s+erase|\bformat\s+[a-z]:)/i;

const CONFIRM_CHORDS: string[][] = [
  ["MetaLeft", "Backspace"],
  ["MetaLeft", "Delete"],
  ["MetaLeft", "KeyQ"],
  ["AltLeft", "F4"],
  ["ControlLeft", "AltLeft", "Delete"],
  ["MetaLeft", "Enter"],
  ["ControlLeft", "Enter"],
];

function canonicalMod(code: string): string {
  if (code === "MetaRight") return "MetaLeft";
  if (code === "ControlRight") return "ControlLeft";
  if (code === "AltRight") return "AltLeft";
  if (code === "ShiftRight") return "ShiftLeft";
  return code;
}

function stableDigest(input: string): string {
  // Fast non-cryptographic FNV-1a 64-bit hex digest (pure JS, zero platform imports).
  let h = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i++) {
    h ^= BigInt(input.charCodeAt(i));
    h = (h * prime) & mask;
  }
  return h.toString(16).padStart(16, "0");
}

export function assessActionRisk(action: DriverAction): GateRisk {
  if (action.kind === "type_text" && DANGEROUS_TEXT.test(action.text)) {
    return { level: "deny", reason: "dangerous shell command text" };
  }
  if (action.kind === "key_chord") {
    const normalized = new Set(action.codes.map(canonicalMod));
    for (const chord of CONFIRM_CHORDS) {
      if (chord.every((c) => normalized.has(c))) {
        const summary = `press ${action.codes.join("+")}`;
        return {
          level: "confirm",
          reason: `potentially irreversible shortcut (${summary})`,
          summary,
          digest: stableDigest(JSON.stringify(action)),
        };
      }
    }
  }
  return { level: "allow" };
}

export interface PendingConfirmation {
  id: string;
  epoch: number;
  summary: string;
  target?: Point;
  contentDigest: string;
  reason: string;
  createdAtMs: number;
  expiresAtMs: number;
}

/**
 * Explicit confirmation gate for high-risk actions.
 * Expiring a confirmation ALWAYS rejects it — silence never counts as consent.
 */
export class ConfirmationGate {
  private pending = new Map<string, PendingConfirmation>();
  private counter = 0;

  request(params: {
    epoch: number;
    summary: string;
    contentDigest: string;
    reason: string;
    nowMs: number;
    target?: Point;
    ttlMs?: number;
  }): PendingConfirmation {
    const id = `conf_${++this.counter}`;
    const item: PendingConfirmation = {
      id,
      epoch: params.epoch,
      summary: params.summary,
      contentDigest: params.contentDigest,
      reason: params.reason,
      createdAtMs: params.nowMs,
      expiresAtMs: params.nowMs + (params.ttlMs ?? 30000),
      ...(params.target ? { target: params.target } : {}),
    };
    this.pending.set(id, item);
    return item;
  }

  approve(
    id: string,
    expected: { epoch: number; contentDigest: string },
    nowMs: number,
  ): { ok: true } | { ok: false; reason: string } {
    const item = this.pending.get(id);
    if (!item) return { ok: false, reason: "confirmation not found or already invalidated" };
    this.pending.delete(id);
    if (nowMs > item.expiresAtMs) return { ok: false, reason: "confirmation expired" };
    if (item.epoch !== expected.epoch) return { ok: false, reason: "confirmation epoch mismatch" };
    if (item.contentDigest !== expected.contentDigest) {
      return { ok: false, reason: "confirmation content mismatch" };
    }
    return { ok: true };
  }

  reject(id: string): void {
    this.pending.delete(id);
  }

  invalidateBeforeEpoch(newEpoch: number): number {
    let removed = 0;
    for (const [id, item] of this.pending) {
      if (item.epoch < newEpoch) {
        this.pending.delete(id);
        removed++;
      }
    }
    return removed;
  }

  pruneExpired(nowMs: number): PendingConfirmation[] {
    const expired: PendingConfirmation[] = [];
    for (const [id, item] of this.pending) {
      if (nowMs > item.expiresAtMs) {
        this.pending.delete(id);
        expired.push(item);
      }
    }
    return expired;
  }

  list(): PendingConfirmation[] {
    return Array.from(this.pending.values());
  }
}

export type SessionPhase = "idle" | "active" | "soft_paused" | "yielded" | "stopped";

export interface InterruptionSnapshot {
  phase: SessionPhase;
  epoch: number;
  duckTts: boolean;
}

export type InterruptionEffect =
  | { type: "none" }
  | { type: "pause_writes"; reason: string }
  | { type: "resume_writes" }
  | { type: "cancel_task"; newEpoch: number; reason: string }
  | { type: "revise_goal"; newEpoch: number; transcript: string };

const BACKCHANNELS = new Set([
  "嗯",
  "嗯嗯",
  "对",
  "对对",
  "好",
  "好的",
  "行",
  "是的",
  "继续",
  "接着",
  "没错",
  "ok",
  "okay",
  "yes",
  "yeah",
  "yep",
  "continue",
  "uh-huh",
]);

const STOP_WORDS = [
  "停",
  "停止",
  "停下",
  "别动",
  "住手",
  "等等",
  "等一下",
  "不对",
  "取消",
  "不要",
  "stop",
  "cancel",
  "halt",
  "abort",
  "wait",
  "freeze",
];

function normalizeUtterance(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[，。！？、,.!?~～…\s]+/g, "");
}

/**
 * Three-tier soft-pause interruption controller:
 * - Tier 0: immediate TTS duck on speech onset.
 * - Tier 1: soft-close writes after sustained speech (>= 80 ms) while keeping epoch & plan.
 * - Tier 2: resume on backchannel/empty silence (>= 600 ms); cancel on stop word;
 *           stay paused on new content and bump epoch on final transcript.
 */
export class InterruptionController {
  private phase: SessionPhase = "idle";
  private epoch = 1;
  private duckTts = false;
  private speechStartMs: number | null = null;
  private speechEndMs: number | null = null;
  private sawMeaningfulPartial = false;
  readonly softPauseDelayMs: number;
  readonly coughSilenceMs: number;

  constructor(options: { softPauseDelayMs?: number; coughSilenceMs?: number } = {}) {
    this.softPauseDelayMs = options.softPauseDelayMs ?? 80;
    this.coughSilenceMs = options.coughSilenceMs ?? 600;
  }

  snapshot(): InterruptionSnapshot {
    return { phase: this.phase, epoch: this.epoch, duckTts: this.duckTts };
  }

  canWrite(requestEpoch: number): boolean {
    return this.phase === "active" && requestEpoch === this.epoch;
  }

  startTask(): number {
    this.epoch += 1;
    this.phase = "active";
    this.duckTts = false;
    this.speechStartMs = null;
    this.speechEndMs = null;
    this.sawMeaningfulPartial = false;
    return this.epoch;
  }

  onSpeechFrame(active: boolean, nowMs: number): InterruptionEffect {
    if (active) {
      this.speechEndMs = null;
      this.duckTts = true;
      if (this.speechStartMs === null) {
        this.speechStartMs = nowMs;
      }
      if (this.phase === "active" && nowMs - this.speechStartMs >= this.softPauseDelayMs) {
        this.phase = "soft_paused";
        return { type: "pause_writes", reason: "user_speech" };
      }
      return { type: "none" };
    }

    if (this.speechStartMs !== null && this.speechEndMs === null) {
      this.speechEndMs = nowMs;
    }
    this.duckTts = false;

    if (
      this.phase === "soft_paused" &&
      !this.sawMeaningfulPartial &&
      this.speechEndMs !== null &&
      nowMs - this.speechEndMs >= this.coughSilenceMs
    ) {
      this.phase = "active";
      this.speechStartMs = null;
      this.speechEndMs = null;
      return { type: "resume_writes" };
    }
    return { type: "none" };
  }

  onPartialTranscript(text: string): InterruptionEffect {
    if (this.phase !== "soft_paused" && this.phase !== "active") return { type: "none" };
    const norm = normalizeUtterance(text);
    if (!norm) return { type: "none" };
    if (BACKCHANNELS.has(norm)) {
      this.sawMeaningfulPartial = false;
      if (this.phase === "soft_paused") {
        this.phase = "active";
        return { type: "resume_writes" };
      }
      return { type: "none" };
    }
    if (STOP_WORDS.some((w) => norm === w || norm.startsWith(w))) {
      this.epoch += 1;
      this.phase = "idle";
      this.sawMeaningfulPartial = false;
      return { type: "cancel_task", newEpoch: this.epoch, reason: `stop_word:${text.trim()}` };
    }
    // New entity or instruction (e.g. "改发给李四"): keep paused until final transcript.
    this.sawMeaningfulPartial = true;
    if (this.phase === "active") {
      this.phase = "soft_paused";
      return { type: "pause_writes", reason: "partial_revision" };
    }
    return { type: "none" };
  }

  onFinalTranscript(text: string): InterruptionEffect {
    const norm = normalizeUtterance(text);
    this.speechStartMs = null;
    this.speechEndMs = null;
    this.duckTts = false;
    this.sawMeaningfulPartial = false;

    if (!norm || BACKCHANNELS.has(norm)) {
      if (this.phase === "soft_paused") {
        this.phase = "active";
        return { type: "resume_writes" };
      }
      return { type: "none" };
    }
    if (STOP_WORDS.some((w) => norm === w || norm.startsWith(w))) {
      this.epoch += 1;
      this.phase = "idle";
      return { type: "cancel_task", newEpoch: this.epoch, reason: `stop_word:${text.trim()}` };
    }
    this.epoch += 1;
    this.phase = "active";
    return { type: "revise_goal", newEpoch: this.epoch, transcript: text.trim() };
  }

  onUserYield(): void {
    this.phase = "yielded";
    this.duckTts = false;
  }

  finishTask(): void {
    this.phase = "idle";
    this.duckTts = false;
    this.speechStartMs = null;
    this.speechEndMs = null;
    this.sawMeaningfulPartial = false;
  }

  cancelTask(): number {
    this.epoch += 1;
    this.finishTask();
    return this.epoch;
  }

  onEmergencyStop(): number {
    this.epoch += 1;
    this.phase = "stopped";
    this.duckTts = false;
    return this.epoch;
  }

  clearYieldAndResume(): number {
    this.epoch += 1;
    this.phase = "active";
    return this.epoch;
  }
}

const SECRET_PATTERNS = [
  /(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}/gi,
  /\bsk-[A-Za-z0-9_-]{12,}/g,
  /\b(gho|ghp|ghu|ghs)_[A-Za-z0-9]{12,}/g,
  /\bcli_[A-Za-z0-9]{10,}/g,
];

export function redactSecrets(input: string): string {
  let out = input;
  for (const re of SECRET_PATTERNS) {
    out = out.replace(re, (match, prefix?: string) => (prefix ? `${prefix}[REDACTED]` : "[REDACTED]"));
  }
  return out;
}
