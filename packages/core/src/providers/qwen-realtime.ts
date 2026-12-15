import { redactSecrets } from "../safety.js";

export interface WebSocketLike {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  addEventListener(type: "open", listener: () => void): void;
  addEventListener(type: "message", listener: (ev: { data: unknown }) => void): void;
  addEventListener(type: "error", listener: (ev: unknown) => void): void;
  addEventListener(type: "close", listener: (ev: { code?: number; reason?: string }) => void): void;
}

export type WebSocketFactory = (url: string, headers: Record<string, string>) => WebSocketLike;

export interface QwenRealtimeConfig {
  apiKey: string;
  model?: string;
  baseUrl?: string;
  voice?: string;
  enableAudioReply?: boolean;
  transcriptionModel?: string;
  turnDetectionType?: "semantic_vad" | "semantic_vad_ec" | "server_vad";
  silenceDurationMs?: number;
  createWebSocket?: WebSocketFactory;
}

export interface QwenRealtimeCallbacks {
  onStateChange?: (state: "connecting" | "open" | "closed") => void;
  onSpeechStarted?: () => void;
  onSpeechStopped?: () => void;
  onPartialTranscript?: (text: string) => void;
  onFinalTranscript?: (text: string) => void;
  onAudioDelta?: (pcm16Base64: string) => void;
  onTextDelta?: (text: string) => void;
  onError?: (message: string) => void;
}

const DEFAULT_WS_URL = "wss://dashscope.aliyuncs.com/api-ws/v1/realtime";
const DEFAULT_MODEL = "qwen3.8-omni-flash-realtime";
const WS_OPEN = 1;

/**
 * Audio-only Qwen Omni Realtime WebSocket client (zero video frames).
 * Acts strictly as the low-latency voice ear/mouth: transcripts go straight to DeepSeek
 * for single-authority action planning, and it is instructed never to claim an action is
 * done before receiving a local `[HAND_EVENT]` notification.
 */
export class QwenRealtimeClient {
  private ws: WebSocketLike | null = null;
  private itemTexts = new Map<string, string>();
  private completedItems = new Set<string>();
  private readonly cfg: Required<
    Pick<
      QwenRealtimeConfig,
      | "apiKey"
      | "model"
      | "baseUrl"
      | "voice"
      | "enableAudioReply"
      | "transcriptionModel"
      | "turnDetectionType"
      | "silenceDurationMs"
    >
  >;
  private readonly factory: WebSocketFactory;

  constructor(
    config: QwenRealtimeConfig,
    private readonly cb: QwenRealtimeCallbacks = {},
  ) {
    this.cfg = {
      apiKey: config.apiKey,
      model: config.model ?? DEFAULT_MODEL,
      baseUrl: (config.baseUrl ?? DEFAULT_WS_URL).replace(/\?+$/, ""),
      voice: config.voice ?? "Serena",
      enableAudioReply: config.enableAudioReply ?? true,
      transcriptionModel: config.transcriptionModel ?? "gummy-realtime-v1",
      turnDetectionType: config.turnDetectionType ?? "semantic_vad_ec",
      silenceDurationMs: config.silenceDurationMs ?? 450,
    };
    this.factory =
      config.createWebSocket ??
      ((url, headers) => {
        const Ctor = (globalThis as unknown as {
          WebSocket: new (u: string, opts?: { headers?: Record<string, string> }) => WebSocketLike;
        }).WebSocket;
        return new Ctor(url, { headers });
      });
  }

  get isOpen(): boolean {
    return this.ws !== null && this.ws.readyState === WS_OPEN;
  }

  connect(): void {
    this.disconnect();
    this.cb.onStateChange?.("connecting");
    const sep = this.cfg.baseUrl.includes("?") ? "&" : "?";
    const url = `${this.cfg.baseUrl}${sep}model=${encodeURIComponent(this.cfg.model)}`;
    const ws = this.factory(url, { Authorization: `Bearer ${this.cfg.apiKey}` });
    this.ws = ws;

    ws.addEventListener("open", () => {
      this.cb.onStateChange?.("open");
      this.sendSessionUpdate();
    });

    ws.addEventListener("message", (ev) => {
      this.handleMessage(typeof ev.data === "string" ? ev.data : String(ev.data ?? ""));
    });

    ws.addEventListener("error", (ev) => {
      this.cb.onError?.(`Qwen Realtime WS error: ${redactSecrets(String(ev))}`);
    });

    ws.addEventListener("close", () => {
      if (this.ws === ws) {
        this.ws = null;
        this.cb.onStateChange?.("closed");
      }
    });
  }

  disconnect(): void {
    if (this.ws) {
      const prev = this.ws;
      this.ws = null;
      try {
        prev.close(1000, "client disconnect");
      } catch {
        // ignore close errors
      }
      this.cb.onStateChange?.("closed");
    }
    this.itemTexts.clear();
    this.completedItems.clear();
  }

  sendAudioBase64(pcm16Base64: string): boolean {
    if (!this.isOpen || !pcm16Base64) return false;
    this.send({ type: "input_audio_buffer.append", audio: pcm16Base64 });
    return true;
  }

  cancelResponse(): void {
    if (!this.isOpen) return;
    this.send({ type: "response.cancel" });
  }

  /**
   * Feeds a factual local execution update (e.g. `hand.done: saved spreadsheet`) back to the
   * voice model so it can confirm completion without inventing outcomes.
   */
  notifyHandEvent(summary: string): void {
    if (!this.isOpen) return;
    this.send({
      type: "conversation.item.create",
      item: {
        type: "message",
        role: "user",
        content: [{ type: "input_text", text: `[HAND_EVENT] ${summary}` }],
      },
    });
  }

  private sendSessionUpdate(): void {
    const modalities = this.cfg.enableAudioReply ? ["text", "audio"] : ["text"];
    this.send({
      type: "session.update",
      session: {
        modalities,
        voice: this.cfg.voice,
        input_audio_format: "pcm16",
        output_audio_format: "pcm16",
        input_audio_transcription: { model: this.cfg.transcriptionModel },
        turn_detection: {
          type: this.cfg.turnDetectionType,
          silence_duration_ms: this.cfg.silenceDurationMs,
        },
        instructions: [
          "You are the concise voice interface for OpenSpaceDive.",
          "Another local vision controller executes every mouse and keyboard action.",
          "Never output coordinates or pretend you clicked anything.",
          "You may briefly acknowledge what the user asked (e.g. '好的，改成李四'),",
          "but NEVER say an action is completed until you receive a `[HAND_EVENT]` confirming it.",
          "Keep replies to one short, natural sentence in the user's language.",
        ].join(" "),
      },
    });
  }

  private send(obj: Record<string, unknown>): void {
    if (this.ws && this.ws.readyState === WS_OPEN) {
      this.ws.send(JSON.stringify(obj));
    }
  }

  private handleMessage(raw: string): void {
    let msg: Record<string, unknown>;
    try {
      msg = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const kind = String(msg.type ?? "");
    switch (kind) {
      case "input_audio_buffer.speech_started":
        this.cb.onSpeechStarted?.();
        break;
      case "input_audio_buffer.speech_stopped":
        this.cb.onSpeechStopped?.();
        break;
      case "conversation.item.input_audio_transcription.delta": {
        const id = typeof msg.item_id === "string" ? msg.item_id : "input";
        if (this.completedItems.has(id)) break;
        let next: string | null = null;
        if (msg.text !== undefined || msg.stash !== undefined) {
          // DashScope Qwen Realtime sends committed `text` + unstable `stash` instead of `delta`.
          next = `${typeof msg.text === "string" ? msg.text : ""}${typeof msg.stash === "string" ? msg.stash : ""}`;
        } else if (typeof msg.delta === "string" && msg.delta) {
          next = (this.itemTexts.get(id) ?? "") + msg.delta;
        }
        if (next && next !== this.itemTexts.get(id)) {
          this.itemTexts.set(id, next);
          this.cb.onPartialTranscript?.(next);
        }
        break;
      }
      case "conversation.item.input_audio_transcription.completed": {
        const id = typeof msg.item_id === "string" ? msg.item_id : "input";
        const transcript =
          typeof msg.transcript === "string" ? msg.transcript : (this.itemTexts.get(id) ?? "");
        this.completedItems.add(id);
        this.itemTexts.delete(id);
        if (transcript.trim()) {
          this.cb.onFinalTranscript?.(transcript.trim());
        }
        break;
      }
      case "response.audio.delta": {
        if (typeof msg.delta === "string" && msg.delta) {
          this.cb.onAudioDelta?.(msg.delta);
        }
        break;
      }
      case "response.audio_transcript.delta":
      case "response.text.delta":
      case "response.output_text.delta": {
        if (typeof msg.delta === "string" && msg.delta) {
          this.cb.onTextDelta?.(msg.delta);
        }
        break;
      }
      case "error": {
        const err = msg.error as { message?: string } | undefined;
        this.cb.onError?.(redactSecrets(err?.message ?? raw));
        break;
      }
      default:
        break;
    }
  }
}
