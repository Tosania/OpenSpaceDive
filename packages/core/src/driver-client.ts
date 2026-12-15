import type { DriverAction, DriverResponse, Point, WatchSpec } from "./protocol.js";
import {
  ConfirmationGate,
  FrameHistory,
  InterruptionController,
  assessActionRisk,
  type PendingConfirmation,
} from "./safety.js";

export interface DriverClient {
  act(epoch: number, action: DriverAction): Promise<DriverResponse>;
  setEpoch(epoch: number): Promise<DriverResponse>;
  pauseGate(reason: string): Promise<DriverResponse>;
  resumeGate(): Promise<DriverResponse>;
  clearYield(epoch: number): Promise<DriverResponse>;
  emergencyStop(reason: string): Promise<DriverResponse>;
  releaseAll(): Promise<DriverResponse>;
  renewHold?(params: { code?: string; button?: "left" | "right" | "middle"; ttl_ms?: number }): Promise<DriverResponse>;
  addWatch(spec: WatchSpec): Promise<DriverResponse>;
  cancelWatch(watchId: string): Promise<DriverResponse>;
}

/**
 * Deterministic offline driver stub for tests and dry-run inspection.
 */
export class RecordingDriver implements DriverClient {
  readonly calls: Array<{ method: string; args: unknown }> = [];
  private nextId = 1;

  private ok<T>(result: T): Promise<DriverResponse<T>> {
    return Promise.resolve({ type: "response", id: this.nextId++, ok: true, result });
  }

  act(epoch: number, action: DriverAction): Promise<DriverResponse> {
    this.calls.push({ method: "act", args: { epoch, action } });
    return this.ok({ executed: true });
  }
  setEpoch(epoch: number): Promise<DriverResponse> {
    this.calls.push({ method: "set_epoch", args: { epoch } });
    return this.ok({ epoch });
  }
  pauseGate(reason: string): Promise<DriverResponse> {
    this.calls.push({ method: "gate_pause", args: { reason } });
    return this.ok({});
  }
  resumeGate(): Promise<DriverResponse> {
    this.calls.push({ method: "gate_resume", args: {} });
    return this.ok({});
  }
  clearYield(epoch: number): Promise<DriverResponse> {
    this.calls.push({ method: "yield_clear", args: { epoch } });
    return this.ok({ epoch });
  }
  emergencyStop(reason: string): Promise<DriverResponse> {
    this.calls.push({ method: "emergency_stop", args: { reason } });
    return this.ok({});
  }
  releaseAll(): Promise<DriverResponse> {
    this.calls.push({ method: "release_all", args: {} });
    return this.ok({});
  }
  renewHold(params: { code?: string; button?: "left" | "right" | "middle"; ttl_ms?: number }): Promise<DriverResponse> {
    this.calls.push({ method: "renew_hold", args: params });
    return this.ok({ renewed: true });
  }
  addWatch(spec: WatchSpec): Promise<DriverResponse> {
    this.calls.push({ method: "watch_add", args: spec });
    return this.ok({ watch_id: spec.watch_id });
  }
  cancelWatch(watchId: string): Promise<DriverResponse> {
    this.calls.push({ method: "watch_cancel", args: { watchId } });
    return this.ok({});
  }
}

export type DispatchOutcome =
  | { status: "executed" }
  | { status: "blocked"; reason: string }
  | { status: "stale"; reason: string }
  | { status: "denied"; reason: string }
  | { status: "needs_confirmation"; confirmation: PendingConfirmation };

/**
 * Enforces epoch validity, 3-tier interruption gate, local staleness,
 * and explicit high-risk confirmation before any write leaves the core.
 */
export class GuardedDispatcher {
  constructor(
    private readonly driver: DriverClient,
    private readonly interruption: InterruptionController,
    private readonly frames: FrameHistory,
    private readonly confirmations: ConfirmationGate,
  ) {}

  async dispatch(params: {
    epoch: number;
    action: DriverAction;
    nowMs: number;
    baseFrameSeq?: number;
    target?: Point;
    confirmationId?: string;
  }): Promise<DispatchOutcome> {
    const snap = this.interruption.snapshot();
    if (params.epoch !== snap.epoch) {
      return { status: "blocked", reason: `stale epoch (${params.epoch} != ${snap.epoch})` };
    }
    if (!this.interruption.canWrite(params.epoch)) {
      return { status: "blocked", reason: `gate phase is ${snap.phase}` };
    }
    if (this.frames.isStale(params.baseFrameSeq, params.nowMs, params.target)) {
      return { status: "stale", reason: "target region changed after base frame" };
    }

    const risk = assessActionRisk(params.action);
    if (risk.level === "deny") {
      return { status: "denied", reason: risk.reason };
    }
    if (risk.level === "confirm") {
      if (!params.confirmationId) {
        const confirmation = this.confirmations.request({
          epoch: params.epoch,
          summary: risk.summary,
          contentDigest: risk.digest,
          reason: risk.reason,
          nowMs: params.nowMs,
          ...(params.target ? { target: params.target } : {}),
        });
        return { status: "needs_confirmation", confirmation };
      }
      const verdict = this.confirmations.approve(
        params.confirmationId,
        { epoch: params.epoch, contentDigest: risk.digest },
        params.nowMs,
      );
      if (!verdict.ok) {
        return { status: "blocked", reason: verdict.reason };
      }
    }

    const resp = await this.driver.act(params.epoch, params.action);
    if (!resp.ok) {
      const reason = resp.error ? `${resp.error.code}: ${resp.error.message}` : "driver rejected action";
      return { status: "blocked", reason };
    }
    return { status: "executed" };
  }
}
