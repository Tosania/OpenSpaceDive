import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { createInterface } from "node:readline";
import type {
  DriverAction,
  DriverClient,
  DriverEvent,
  DriverMessage,
  DriverResponse,
  WatchSpec,
} from "@openspacedive/core";

export interface DriverProcessOptions {
  binaryPath: string;
  args?: string[];
  onEvent?: (event: DriverEvent) => void;
  onExit?: (code: number | null, signal: NodeJS.Signals | null) => void;
  onLog?: (line: string) => void;
}

/**
 * Owns the independent `openspacedive-driver` child process over stdin/stdout NDJSON.
 * Closing stdin (or parent termination) causes the driver to release all held inputs.
 */
export class DriverProcess implements DriverClient {
  private readonly child: ChildProcessWithoutNullStreams;
  private nextId = 1;
  private pending = new Map<number, (resp: DriverResponse) => void>();

  constructor(options: DriverProcessOptions) {
    this.child = spawn(options.binaryPath, options.args ?? [], {
      stdio: ["pipe", "pipe", "pipe"],
    });

    const stdoutLines = createInterface({ input: this.child.stdout });
    stdoutLines.on("line", (line) => {
      if (!line.trim()) return;
      let msg: DriverMessage;
      try {
        msg = JSON.parse(line) as DriverMessage;
      } catch {
        options.onLog?.(`invalid driver JSON: ${line}`);
        return;
      }
      if (msg.type === "event") {
        options.onEvent?.(msg);
      } else {
        const resolver = this.pending.get(msg.id);
        if (resolver) {
          this.pending.delete(msg.id);
          resolver(msg);
        }
      }
    });

    const stderrLines = createInterface({ input: this.child.stderr });
    stderrLines.on("line", (line) => options.onLog?.(line));

    this.child.on("exit", (code, signal) => {
      for (const [id, resolve] of this.pending) {
        resolve({
          type: "response",
          id,
          ok: false,
          error: { code: "BACKEND_ERROR", message: `driver exited (code=${code}, signal=${signal})` },
        });
      }
      this.pending.clear();
      options.onExit?.(code, signal);
    });
  }

  request<T = unknown>(method: string, params: Record<string, unknown> = {}): Promise<DriverResponse<T>> {
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve as (resp: DriverResponse) => void);
      const payload = JSON.stringify({ id, method, params }) + "\n";
      this.child.stdin.write(payload);
    });
  }

  hello(): Promise<DriverResponse> {
    return this.request("hello");
  }
  act(epoch: number, action: DriverAction): Promise<DriverResponse> {
    return this.request("act", { epoch, action });
  }
  setEpoch(epoch: number): Promise<DriverResponse> {
    return this.request("set_epoch", { epoch });
  }
  pauseGate(reason: string): Promise<DriverResponse> {
    return this.request("gate_pause", { reason });
  }
  resumeGate(): Promise<DriverResponse> {
    return this.request("gate_resume");
  }
  clearYield(epoch: number): Promise<DriverResponse> {
    return this.request("yield_clear", { epoch });
  }
  emergencyStop(reason: string): Promise<DriverResponse> {
    return this.request("emergency_stop", { reason });
  }
  releaseAll(): Promise<DriverResponse> {
    return this.request("release_all");
  }
  renewHold(params: { code?: string; button?: "left" | "right" | "middle"; ttl_ms?: number }): Promise<DriverResponse> {
    return this.request("renew_hold", params as Record<string, unknown>);
  }
  addWatch(spec: WatchSpec): Promise<DriverResponse> {
    return this.request("watch_add", spec as unknown as Record<string, unknown>);
  }
  cancelWatch(watchId: string): Promise<DriverResponse> {
    return this.request("watch_cancel", { watch_id: watchId });
  }
  captureStart(params: {
    fps?: number;
    max_edge?: number;
    heartbeat_ms?: number;
    exclude_pids?: number[];
    exclude_wids?: number[];
  }): Promise<DriverResponse> {
    return this.request("capture_start", params as Record<string, unknown>);
  }
  captureStop(): Promise<DriverResponse> {
    return this.request("capture_stop");
  }
  captureInfo(): Promise<DriverResponse> {
    return this.request("capture_info");
  }
  requestPermissions(kind: "accessibility" | "input_monitoring" | "screen" | "all"): Promise<DriverResponse> {
    return this.request("request_permissions", { kind });
  }

  async shutdown(): Promise<void> {
    if (!this.child.killed && this.child.exitCode === null) {
      await Promise.race([
        this.request("shutdown"),
        new Promise((r) => setTimeout(r, 500)),
      ]);
      this.child.stdin.end();
    }
  }
}
