export interface SixClocks {
  observeMs?: number;
  transportMs?: number;
  inferMs?: number;
  dispatchMs?: number;
  appReactMs?: number;
  feedbackMs?: number;
}

export interface ActionTrace {
  epoch: number;
  raw: string;
  outcome: "ok" | "blocked" | "stale" | "confirm" | "error";
  reason?: string;
  clocks: SixClocks;
  tsMs: number;
}

export class TimingTracker {
  private marks = new Map<string, number>();

  mark(name: string, nowMs: number): void {
    this.marks.set(name, nowMs);
  }

  span(start: string, end: string): number | undefined {
    const a = this.marks.get(start);
    const b = this.marks.get(end);
    if (a === undefined || b === undefined) return undefined;
    return Math.max(0, b - a);
  }

  summarize(): SixClocks {
    return {
      observeMs: this.span("frame_start", "frame_ready"),
      transportMs: this.span("req_sent", "req_ack"),
      inferMs: this.span("req_ack", "line_ready"),
      dispatchMs: this.span("line_ready", "act_done"),
      appReactMs: this.span("act_done", "next_frame"),
      feedbackMs: this.span("frame_start", "next_frame"),
    };
  }
}
