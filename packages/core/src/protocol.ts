export const PROTOCOL_VERSION = 1;
export const DEFAULT_HOLD_MS = 50;
export const DEFAULT_HOLD_TTL_MS = 2000;
export const MAX_HOLD_TTL_MS = 30000;

export const SHM_MAGIC = 0x4f534446; // "OSDF"
export const SHM_HEADER_BYTES = 64;

export type PixelFormat = "bgra8" | "rgba8";
export type MouseButton = "left" | "right" | "middle";

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Point {
  x: number;
  y: number;
}

export type DriverAction =
  | { kind: "move_to"; x: number; y: number }
  | { kind: "move_by"; dx: number; dy: number }
  | { kind: "click"; x?: number; y?: number; button: MouseButton; count?: number; hold_ms?: number }
  | {
      kind: "drag_to";
      x1: number;
      y1: number;
      x2: number;
      y2: number;
      button?: MouseButton;
      steps?: number;
      step_ms?: number;
    }
  | { kind: "drag_by"; dx: number; dy: number; button?: MouseButton }
  | { kind: "scroll"; dx: number; dy: number; x?: number; y?: number }
  | { kind: "mouse_down"; button: MouseButton; x?: number; y?: number; ttl_ms?: number }
  | { kind: "mouse_up"; button: MouseButton; x?: number; y?: number }
  | { kind: "key_tap"; code: string; hold_ms?: number }
  | { kind: "key_chord"; codes: string[]; hold_ms?: number }
  | { kind: "key_down"; code: string; ttl_ms?: number }
  | { kind: "key_up"; code: string }
  | { kind: "type_text"; text: string };

export type WatchPredicate =
  | { kind: "frame_diff"; threshold: number; consecutive_frames?: number }
  | {
      kind: "mean_color";
      r: [number, number];
      g: [number, number];
      b: [number, number];
      consecutive_frames?: number;
    };

export interface WatchSpec {
  watch_id: string;
  epoch: number;
  roi: Rect;
  predicate: WatchPredicate;
  ttl_ms: number;
  on_hit?: "wake" | DriverAction;
}

export type DriverErrorCode =
  | "STALE_EPOCH"
  | "GATE_PAUSED"
  | "GATE_YIELDED"
  | "GATE_STOPPED"
  | "PERMISSION_DENIED"
  | "ELEVATION_REQUIRED"
  | "INVALID_PARAMS"
  | "UNSUPPORTED"
  | "BACKEND_ERROR";

export interface DriverError {
  code: DriverErrorCode;
  message: string;
}

export interface DriverRequest {
  id: number;
  method: string;
  params: Record<string, unknown>;
}

export type DriverResponse<T = unknown> =
  | { type: "response"; id: number; ok: true; result: T }
  | { type: "response"; id: number; ok: false; error: DriverError };

export type DriverEventName =
  | "user_yield"
  | "emergency_stop"
  | "hold_expired"
  | "released_all"
  | "watch_hit"
  | "watch_expired"
  | "frame_ready";

export interface DriverEvent<T = Record<string, unknown>> {
  type: "event";
  event: DriverEventName;
  ts_ms: number;
  data: T;
}

export type DriverMessage = DriverResponse | DriverEvent;

export interface FrameHeader {
  version: number;
  seq: bigint;
  timestampUs: bigint;
  width: number;
  height: number;
  format: PixelFormat;
  changedRect: Rect;
  stride: number;
}

/**
 * Parses the 64-byte little-endian shared-memory frame header.
 * Returns null if the magic/version/format is invalid or the writer is mid-frame (odd seq).
 */
export function parseFrameHeader(view: DataView): FrameHeader | null {
  if (view.byteLength < SHM_HEADER_BYTES) return null;
  const magic = view.getUint32(0, true);
  if (magic !== SHM_MAGIC) return null;
  const version = view.getUint32(4, true);
  if (version !== PROTOCOL_VERSION) return null;
  const seq = view.getBigUint64(8, true);
  if ((seq & 1n) === 1n) return null;
  const timestampUs = view.getBigUint64(16, true);
  const width = view.getUint32(24, true);
  const height = view.getUint32(28, true);
  const rawFormat = view.getUint32(32, true);
  let format: PixelFormat;
  if (rawFormat === 1) format = "bgra8";
  else if (rawFormat === 2) format = "rgba8";
  else return null;
  const changedRect: Rect = {
    x: view.getUint32(36, true),
    y: view.getUint32(40, true),
    w: view.getUint32(44, true),
    h: view.getUint32(48, true),
  };
  const stride = view.getUint32(52, true);
  return { version, seq, timestampUs, width, height, format, changedRect, stride };
}
