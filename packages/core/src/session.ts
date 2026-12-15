import { StreamCommandParser, type ParsedCommand } from "./commands.js";
import { GuardedDispatcher, type DriverClient } from "./driver-client.js";
import { buildSystemPrompt, formatTurnUserText } from "./prompt.js";
import type { VisionModelProvider } from "./providers/deepseek.js";
import type { DriverEvent, Point, Rect } from "./protocol.js";
import {
  ConfirmationGate,
  FrameHistory,
  InterruptionController,
  redactSecrets,
  type PendingConfirmation,
  type PointerAnchor,
  type SessionPhase,
} from "./safety.js";
import { TimingTracker, type ActionTrace } from "./telemetry.js";

export interface EncodedFrame {
  seq: number;
  width: number;
  height: number;
  jpegBase64: string;
  tsMs: number;
}

export type FrameProvider = () => Promise<EncodedFrame | null>;

export type OverlayCue =
  | { kind: "clear" }
  | { kind: "candidate"; x: number; y: number; label?: string }
  | { kind: "confirmed"; x: number; y: number; label?: string }
  | { kind: "click_pulse"; x: number; y: number }
  | { kind: "watch_roi"; watchId: string; roi: Rect; label?: string }
  | { kind: "anchor"; x: number; y: number };

export type HudPhase = SessionPhase | "listening" | "thinking" | "confirming" | "watching";

export interface SessionStatus {
  phase: HudPhase;
  epoch: number;
  label: string;
  goal?: string;
}

export interface SessionListener {
  onStatus?: (status: SessionStatus) => void;
  onOverlay?: (cue: OverlayCue) => void;
  onConfirmationRequired?: (item: PendingConfirmation) => void;
  onConfirmationResolved?: (id: string, approved: boolean, reason?: string) => void;
  onSay?: (text: string) => void;
  onDuckTts?: (duck: boolean) => void;
  onCancelTts?: () => void;
  onHandEvent?: (summary: string) => void;
  onTrace?: (trace: ActionTrace) => void;
  onError?: (message: string) => void;
}

export interface SessionOptions {
  maxTurnsPerGoal?: number;
  settleDelayMs?: number;
  confirmationTtlMs?: number;
  nowMs?: () => number;
  sleepMs?: (ms: number) => Promise<void>;
}

const DEICTIC_RE = /(这个|这里|这儿|这列|这行|那个|那里|那儿|那列|点它|改成|\bthis\b|\bhere\b|\bthat\b)/i;

function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

interface ConfirmWaiter {
  resolve: (approved: boolean) => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * Single unified streaming session coordinator (zero mode switching).
 * Connects the driver, vision model, 3-tier voice interruption controller,
 * local staleness check, and explicit high-risk confirmation gate.
 */
export class SessionActor {
  readonly interruption = new InterruptionController();
  readonly frames = new FrameHistory();
  readonly confirmations = new ConfirmationGate();
  private readonly dispatcher: GuardedDispatcher;
  private readonly maxTurns: number;
  private readonly settleDelayMs: number;
  private readonly confirmationTtlMs: number;
  private readonly nowMs: () => number;
  private readonly sleepMs: (ms: number) => Promise<void>;

  private currentGoal = "";
  private history: string[] = [];
  private userAnchor: PointerAnchor | null = null;
  private activeAbort: AbortController | null = null;
  private lastDuck = false;
  private watchSeq = 0;
  private waitingWatchId: string | null = null;
  private confirmWaiters = new Map<string, ConfirmWaiter>();

  constructor(
    private readonly driver: DriverClient,
    private model: VisionModelProvider | null,
    private readonly frameProvider: FrameProvider,
    private readonly listener: SessionListener = {},
    options: SessionOptions = {},
  ) {
    this.dispatcher = new GuardedDispatcher(
      this.driver,
      this.interruption,
      this.frames,
      this.confirmations,
    );
    this.maxTurns = options.maxTurnsPerGoal ?? 24;
    this.settleDelayMs = options.settleDelayMs ?? 120;
    this.confirmationTtlMs = options.confirmationTtlMs ?? 30000;
    this.nowMs = options.nowMs ?? (() => Date.now());
    this.sleepMs = options.sleepMs ?? defaultSleep;
  }

  setModel(model: VisionModelProvider | null): void {
    this.model = model;
  }

  get anchor(): PointerAnchor | null {
    return this.userAnchor;
  }

  private emitStatus(phase: HudPhase, label: string): void {
    this.listener.onStatus?.({
      phase,
      epoch: this.interruption.snapshot().epoch,
      label,
      ...(this.currentGoal ? { goal: this.currentGoal } : {}),
    });
  }

  private syncDuck(): void {
    const duck = this.interruption.snapshot().duckTts;
    if (duck !== this.lastDuck) {
      this.lastDuck = duck;
      this.listener.onDuckTts?.(duck);
    }
  }

  private abortInFlight(): void {
    if (this.activeAbort) {
      this.activeAbort.abort();
      this.activeAbort = null;
    }
    this.waitingWatchId = null;
  }

  private rejectAllConfirmations(reason: string): void {
    for (const [id, waiter] of this.confirmWaiters) {
      clearTimeout(waiter.timer);
      this.confirmations.reject(id);
      waiter.resolve(false);
      this.listener.onConfirmationResolved?.(id, false, reason);
    }
    this.confirmWaiters.clear();
  }

  async submitGoal(goal: string, note?: string): Promise<void> {
    const trimmed = goal.trim();
    if (!trimmed) return;
    if (!this.model) {
      this.listener.onError?.("未配置视觉模型 API Key（请设置 DEEPSEEK_API_KEY）");
      this.emitStatus("idle", "请先配置 DEEPSEEK_API_KEY");
      return;
    }

    this.abortInFlight();
    this.rejectAllConfirmations("new_goal");
    this.currentGoal = trimmed;
    this.history = [];
    const epoch = this.interruption.startTask();
    this.confirmations.invalidateBeforeEpoch(epoch);
    this.listener.onOverlay?.({ kind: "clear" });
    await this.driver.clearYield(epoch);
    this.emitStatus("thinking", `正在处理：${trimmed.slice(0, 20)}`);
    await this.runLoop(epoch, note);
  }

  async resumeAfterYield(note = "user resumed"): Promise<void> {
    if (!this.currentGoal || !this.model) {
      const epoch = this.interruption.clearYieldAndResume();
      await this.driver.clearYield(epoch);
      this.emitStatus("idle", "已就绪，等待指令");
      return;
    }
    this.abortInFlight();
    this.rejectAllConfirmations("resumed");
    const epoch = this.interruption.clearYieldAndResume();
    await this.driver.clearYield(epoch);
    this.listener.onOverlay?.({ kind: "clear" });
    this.emitStatus("thinking", "已重新观察画面，继续执行…");
    await this.runLoop(epoch, note);
  }

  async emergencyStop(reason = "user"): Promise<void> {
    this.abortInFlight();
    const epoch = this.interruption.onEmergencyStop();
    this.confirmations.invalidateBeforeEpoch(epoch);
    this.rejectAllConfirmations("emergency_stop");
    this.listener.onCancelTts?.();
    this.listener.onOverlay?.({ kind: "clear" });
    await this.driver.emergencyStop(reason);
    this.emitStatus("stopped", "已急停并释放所有按键");
  }

  approveConfirmation(id: string): void {
    const waiter = this.confirmWaiters.get(id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.confirmWaiters.delete(id);
    waiter.resolve(true);
    this.listener.onConfirmationResolved?.(id, true);
  }

  rejectConfirmation(id: string, reason = "user_rejected"): void {
    const waiter = this.confirmWaiters.get(id);
    if (!waiter) return;
    clearTimeout(waiter.timer);
    this.confirmWaiters.delete(id);
    this.confirmations.reject(id);
    waiter.resolve(false);
    this.listener.onConfirmationResolved?.(id, false, reason);
  }

  async onSpeechFrame(active: boolean): Promise<void> {
    const effect = this.interruption.onSpeechFrame(active, this.nowMs());
    this.syncDuck();
    if (effect.type === "pause_writes") {
      await this.driver.pauseGate(effect.reason);
      this.emitStatus("soft_paused", "检测到说话，已暂停手部操作");
    } else if (effect.type === "resume_writes") {
      await this.driver.resumeGate();
      this.emitStatus("active", this.currentGoal ? `继续：${this.currentGoal.slice(0, 18)}` : "待命中");
    }
  }

  async onPartialTranscript(text: string): Promise<void> {
    const effect = this.interruption.onPartialTranscript(text);
    this.syncDuck();
    if (effect.type === "pause_writes") {
      await this.driver.pauseGate(effect.reason);
      this.emitStatus("soft_paused", `听到“${text.slice(0, 16)}”，暂停等待…`);
    } else if (effect.type === "resume_writes") {
      await this.driver.resumeGate();
      this.emitStatus("active", "继续执行");
    } else if (effect.type === "cancel_task") {
      this.abortInFlight();
      this.confirmations.invalidateBeforeEpoch(effect.newEpoch);
      this.rejectAllConfirmations("stop_word");
      this.listener.onCancelTts?.();
      await this.driver.setEpoch(effect.newEpoch);
      await this.driver.releaseAll();
      this.listener.onOverlay?.({ kind: "clear" });
      this.emitStatus("idle", "已按指令停止");
      this.listener.onHandEvent?.(`hand.cancelled: ${effect.reason}`);
    }
  }

  async onFinalTranscript(text: string): Promise<void> {
    const effect = this.interruption.onFinalTranscript(text);
    this.syncDuck();
    if (effect.type === "resume_writes") {
      await this.driver.resumeGate();
      this.emitStatus("active", "继续执行");
    } else if (effect.type === "cancel_task") {
      this.abortInFlight();
      this.confirmations.invalidateBeforeEpoch(effect.newEpoch);
      this.rejectAllConfirmations("stop_word");
      this.listener.onCancelTts?.();
      await this.driver.setEpoch(effect.newEpoch);
      await this.driver.releaseAll();
      this.listener.onOverlay?.({ kind: "clear" });
      this.emitStatus("idle", "已按指令停止");
      this.listener.onHandEvent?.(`hand.cancelled: ${effect.reason}`);
    } else if (effect.type === "revise_goal") {
      this.listener.onCancelTts?.();
      const lower = effect.transcript.trim().toLowerCase();
      if (lower === "继续" || lower === "continue" || lower === "resume") {
        await this.resumeAfterYield("voice resume");
        return;
      }
      await this.submitGoal(effect.transcript, "revised by user voice");
    }
  }

  async onDriverEvent(ev: DriverEvent): Promise<void> {
    switch (ev.event) {
      case "frame_ready": {
        const seq = Number(ev.data.seq ?? 0);
        const cr = ev.data.changed_rect as Rect | undefined;
        this.frames.record({
          seq,
          tsMs: this.nowMs(),
          changedRect: cr ?? null,
        });
        break;
      }
      case "user_yield": {
        const x = Number(ev.data.x ?? 0);
        const y = Number(ev.data.y ?? 0);
        this.userAnchor = { x, y, tsMs: this.nowMs() };
        const phase = this.interruption.snapshot().phase;
        if (phase === "idle" || phase === "stopped") {
          break;
        }
        this.abortInFlight();
        this.interruption.onUserYield();
        this.rejectAllConfirmations("user_yield");
        this.listener.onOverlay?.({ kind: "clear" });
        this.listener.onOverlay?.({ kind: "anchor", x, y });
        this.emitStatus("yielded", "你已接管，说“继续”或点按钮恢复");
        this.listener.onHandEvent?.("hand.yielded: user touched mouse or keyboard");
        break;
      }
      case "emergency_stop": {
        this.abortInFlight();
        const epoch = this.interruption.onEmergencyStop();
        this.confirmations.invalidateBeforeEpoch(epoch);
        this.rejectAllConfirmations("emergency_stop");
        this.listener.onCancelTts?.();
        this.listener.onOverlay?.({ kind: "clear" });
        this.emitStatus("stopped", "已急停并释放所有按键");
        this.listener.onHandEvent?.("hand.stopped: emergency hotkey triggered");
        break;
      }
      case "watch_hit": {
        const wid = String(ev.data.watch_id ?? "");
        const epoch = Number(ev.data.epoch ?? 0);
        const executed = Boolean(ev.data.executed);
        this.listener.onOverlay?.({ kind: "clear" });
        if (this.waitingWatchId === wid && epoch === this.interruption.snapshot().epoch) {
          this.waitingWatchId = null;
          if (executed) {
            this.history.push(`watch ${wid} hit (pre-authorized action executed)`);
            this.listener.onHandEvent?.(`hand.watch_hit: ${wid} triggered pre-authorized action`);
            this.emitStatus("idle", "盯梢命中并已执行预授权动作");
          } else {
            this.history.push(`watch ${wid} hit`);
            this.emitStatus("thinking", "盯梢区域已变化，重新观察…");
            void this.runLoop(epoch, `watch ${wid} triggered`);
          }
        }
        break;
      }
      case "watch_expired": {
        const wid = String(ev.data.watch_id ?? "");
        if (this.waitingWatchId === wid) {
          this.waitingWatchId = null;
          this.listener.onOverlay?.({ kind: "clear" });
          this.history.push(`watch ${wid} expired`);
          this.emitStatus("idle", "盯梢已超时结束");
        }
        break;
      }
      default:
        break;
    }
  }

  private async runLoop(epoch: number, initialNote?: string): Promise<void> {
    let note = initialNote;
    for (let turn = 0; turn < this.maxTurns; turn++) {
      if (this.interruption.snapshot().epoch !== epoch) return;
      if (!this.model) return;

      const tracker = new TimingTracker();
      tracker.mark("frame_start", this.nowMs());
      const frame = await this.frameProvider();
      tracker.mark("frame_ready", this.nowMs());
      if (this.interruption.snapshot().epoch !== epoch) return;
      if (!frame) {
        this.listener.onError?.("无法获取屏幕画面（请检查屏幕录制权限）");
        this.emitStatus("idle", "无法获取屏幕画面");
        return;
      }

      const useAnchor = DEICTIC_RE.test(this.currentGoal) ? this.userAnchor : null;
      const userText = formatTurnUserText({
        goal: this.currentGoal,
        ctx: { width: frame.width, height: frame.height },
        history: this.history,
        anchor: useAnchor,
        note,
      });
      note = undefined;

      const ac = new AbortController();
      this.activeAbort = ac;
      const parser = new StreamCommandParser();
      let sawDone = false;
      let sawWatch = false;
      let sawAction = false;
      let firstToken = false;

      this.emitStatus("thinking", "正在看图思考…");
      tracker.mark("req_sent", this.nowMs());

      try {
        for await (const chunk of this.model.streamTurn(
          { systemPrompt: buildSystemPrompt(), userText, jpegBase64: frame.jpegBase64 },
          ac.signal,
        )) {
          if (this.interruption.snapshot().epoch !== epoch) return;
          if (!firstToken) {
            firstToken = true;
            tracker.mark("req_ack", this.nowMs());
          }
          for (const res of parser.push(chunk)) {
            if (!res.ok) continue;
            const flow = await this.executeParsed(res.command, epoch, frame.seq, tracker);
            if (flow === "abort") return;
            if (flow === "done") sawDone = true;
            if (flow === "watch") sawWatch = true;
            if (flow === "action") sawAction = true;
          }
        }
        for (const res of parser.flush()) {
          if (!res.ok) continue;
          const flow = await this.executeParsed(res.command, epoch, frame.seq, tracker);
          if (flow === "abort") return;
          if (flow === "done") sawDone = true;
          if (flow === "watch") sawWatch = true;
          if (flow === "action") sawAction = true;
        }
      } catch (err) {
        if (ac.signal.aborted || this.interruption.snapshot().epoch !== epoch) return;
        const msg = redactSecrets(err instanceof Error ? err.message : String(err));
        this.listener.onError?.(msg);
        this.emitStatus("idle", `模型调用失败: ${msg.slice(0, 32)}`);
        return;
      } finally {
        if (this.activeAbort === ac) this.activeAbort = null;
      }

      if (sawDone || sawWatch || !sawAction) return;
      if (this.settleDelayMs > 0) {
        await this.sleepMs(this.settleDelayMs);
      }
      tracker.mark("next_frame", this.nowMs());
    }
    this.emitStatus("idle", "已达单次最大步数，暂停等待确认");
  }

  private async executeParsed(
    cmd: ParsedCommand,
    epoch: number,
    baseFrameSeq: number,
    tracker: TimingTracker,
  ): Promise<"continue" | "action" | "done" | "watch" | "abort"> {
    if (this.interruption.snapshot().epoch !== epoch) return "abort";
    tracker.mark("line_ready", this.nowMs());

    switch (cmd.kind) {
      case "say":
        this.listener.onSay?.(cmd.text);
        this.history.push(`say "${cmd.text}"`);
        return "continue";
      case "point":
        this.listener.onOverlay?.({ kind: "candidate", x: cmd.x, y: cmd.y, label: cmd.label });
        this.history.push(cmd.raw);
        return "continue";
      case "wait":
        await this.sleepMs(cmd.ms);
        return this.interruption.snapshot().epoch === epoch ? "continue" : "abort";
      case "done":
        this.listener.onOverlay?.({ kind: "clear" });
        this.emitStatus("idle", cmd.summary ? `完成：${cmd.summary.slice(0, 24)}` : "已完成");
        this.listener.onHandEvent?.(`hand.done: ${cmd.summary || this.currentGoal}`);
        return "done";
      case "watch": {
        const watchId = `w_${++this.watchSeq}`;
        this.waitingWatchId = watchId;
        await this.driver.addWatch({
          watch_id: watchId,
          epoch,
          roi: cmd.roi,
          predicate: cmd.predicate,
          ttl_ms: cmd.ttlMs,
          on_hit: cmd.onHit,
        });
        this.listener.onOverlay?.({ kind: "watch_roi", watchId, roi: cmd.roi, label: "盯梢中…" });
        this.emitStatus("watching", "正在盯梢屏幕区域变化…");
        this.history.push(cmd.raw);
        return "watch";
      }
      case "action": {
        if (cmd.target) {
          this.listener.onOverlay?.({ kind: "confirmed", x: cmd.target.x, y: cmd.target.y });
        }
        this.emitStatus("active", `执行：${cmd.raw.slice(0, 24)}`);
        const outcome = await this.dispatcher.dispatch({
          epoch,
          action: cmd.action,
          nowMs: this.nowMs(),
          baseFrameSeq,
          target: cmd.target,
        });

        if (outcome.status === "executed") {
          tracker.mark("act_done", this.nowMs());
          if (cmd.target) {
            this.listener.onOverlay?.({ kind: "click_pulse", x: cmd.target.x, y: cmd.target.y });
          }
          this.history.push(cmd.raw);
          this.recordTrace(epoch, cmd.raw, "ok", undefined, tracker);
          return "action";
        }

        if (outcome.status === "needs_confirmation") {
          const item = outcome.confirmation;
          this.emitStatus("confirming", `等待确认：${item.summary}`);
          this.listener.onConfirmationRequired?.(item);
          const approved = await this.waitForConfirmation(item);
          if (!approved || this.interruption.snapshot().epoch !== epoch) {
            this.history.push(`cancelled(confirm): ${cmd.raw}`);
            this.recordTrace(epoch, cmd.raw, "blocked", "confirmation_rejected", tracker);
            return this.interruption.snapshot().epoch === epoch ? "continue" : "abort";
          }
          const retry = await this.dispatcher.dispatch({
            epoch,
            action: cmd.action,
            nowMs: this.nowMs(),
            baseFrameSeq,
            target: cmd.target,
            confirmationId: item.id,
          });
          if (retry.status === "executed") {
            tracker.mark("act_done", this.nowMs());
            this.history.push(cmd.raw);
            this.recordTrace(epoch, cmd.raw, "ok", undefined, tracker);
            return "action";
          }
          this.recordTrace(epoch, cmd.raw, "blocked", "reason" in retry ? retry.reason : "failed", tracker);
          return "abort";
        }

        if (outcome.status === "stale") {
          this.history.push(`stale: ${cmd.raw}`);
          this.recordTrace(epoch, cmd.raw, "stale", outcome.reason, tracker);
          return "abort";
        }

        this.history.push(`${outcome.status}: ${cmd.raw} (${outcome.reason})`);
        this.recordTrace(epoch, cmd.raw, "blocked", outcome.reason, tracker);
        return outcome.status === "denied" ? "continue" : "abort";
      }
    }
  }

  private waitForConfirmation(item: PendingConfirmation): Promise<boolean> {
    const ttl = Math.max(50, Math.min(this.confirmationTtlMs, item.expiresAtMs - this.nowMs()));
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.confirmWaiters.delete(item.id);
        this.confirmations.reject(item.id);
        // Never auto-execute on timeout.
        this.listener.onConfirmationResolved?.(item.id, false, "timeout");
        resolve(false);
      }, ttl);
      this.confirmWaiters.set(item.id, { resolve, timer });
    });
  }

  private recordTrace(
    epoch: number,
    raw: string,
    outcome: ActionTrace["outcome"],
    reason: string | undefined,
    tracker: TimingTracker,
  ): void {
    this.listener.onTrace?.({
      epoch,
      raw,
      outcome,
      ...(reason ? { reason } : {}),
      clocks: tracker.summarize(),
      tsMs: this.nowMs(),
    });
  }
}
