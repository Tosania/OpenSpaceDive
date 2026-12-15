import { redactSecrets } from "../safety.js";

export interface VisionTurnInput {
  systemPrompt: string;
  userText: string;
  jpegBase64: string;
  /** Optional smaller thumbnail of the previous tick's frame for motion awareness. */
  previousJpegBase64?: string;
  /** Per-turn override to temporarily enable/disable hidden reasoning (e.g. stuck recovery). */
  disableThinking?: boolean;
  maxTokens?: number;
  temperature?: number;
}

export interface VisionModelProvider {
  readonly name: string;
  streamTurn(input: VisionTurnInput, signal: AbortSignal): AsyncIterable<string>;
}

export interface OpenAICompatibleConfig {
  apiKey: string;
  baseUrl?: string;
  model?: string;
  name?: string;
  /** Disable hidden reasoning tokens (drops deepseek-flash latency from ~900 ms to ~120 ms). */
  disableThinking?: boolean;
  extraHeaders?: Record<string, string>;
  fetchFn?: typeof fetch;
}

const DEFAULT_BASE_URL = "https://api.deepseek.com/v1";
const DEFAULT_MODEL = "deepseek-flash";

/**
 * Parses a single SSE `data:` line and returns the streamed content delta (if any).
 */
export function extractSseDelta(line: string): string | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === "[DONE]") return null;
  try {
    const parsed = JSON.parse(payload) as {
      choices?: Array<{ delta?: { content?: string }; text?: string }>;
    };
    const choice = parsed.choices?.[0];
    return choice?.delta?.content ?? choice?.text ?? null;
  } catch {
    return null;
  }
}

/**
 * Thin, zero-SDK OpenAI-compatible SSE client (DeepSeek, OpenRouter, Ollama, vLLM).
 * Always passes inline base64 JPEG (no extra Files API upload round-trip) and scrubs API keys on error.
 */
export class OpenAICompatibleVisionProvider implements VisionModelProvider {
  readonly name: string;
  private readonly apiKey: string;
  private readonly endpoint: string;
  private readonly model: string;
  private readonly disableThinking: boolean;
  private readonly extraHeaders: Record<string, string>;
  private readonly fetchFn: typeof fetch;

  constructor(config: OpenAICompatibleConfig) {
    this.apiKey = config.apiKey;
    const base = (config.baseUrl ?? DEFAULT_BASE_URL).replace(/\/+$/, "");
    this.endpoint = base.endsWith("/chat/completions") ? base : `${base}/chat/completions`;
    this.model = config.model ?? DEFAULT_MODEL;
    this.name = config.name ?? `openai-compat:${this.model}`;
    this.disableThinking = config.disableThinking ?? /deepseek/i.test(this.model);
    this.extraHeaders = config.extraHeaders ?? {};
    this.fetchFn = config.fetchFn ?? fetch;
  }

  async *streamTurn(input: VisionTurnInput, signal: AbortSignal): AsyncIterable<string> {
    const content: Array<Record<string, unknown>> = [{ type: "text", text: input.userText }];
    if (input.previousJpegBase64) {
      content.push({
        type: "image_url",
        image_url: { url: `data:image/jpeg;base64,${input.previousJpegBase64}` },
      });
    }
    content.push({
      type: "image_url",
      image_url: { url: `data:image/jpeg;base64,${input.jpegBase64}` },
    });

    const disableThinking = input.disableThinking ?? this.disableThinking;
    const body: Record<string, unknown> = {
      model: this.model,
      stream: true,
      temperature: input.temperature ?? 0.1,
      max_tokens: input.maxTokens ?? (disableThinking ? 96 : 384),
      messages: [
        { role: "system", content: input.systemPrompt },
        { role: "user", content },
      ],
    };
    if (disableThinking) {
      body.thinking = { type: "disabled" };
    }

    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      ...this.extraHeaders,
    };
    if (this.apiKey) {
      headers.Authorization = `Bearer ${this.apiKey}`;
    }

    const resp = await this.fetchFn(this.endpoint, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });

    if (!resp.ok) {
      const errText = await resp.text().catch(() => "");
      throw new Error(
        `Vision API HTTP ${resp.status}: ${redactSecrets(errText).slice(0, 300)}`,
      );
    }

    if (!resp.body) {
      throw new Error("Vision API returned an empty response body");
    }

    const reader = resp.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        let nl = buffer.indexOf("\n");
        while (nl !== -1) {
          const line = buffer.slice(0, nl);
          buffer = buffer.slice(nl + 1);
          const delta = extractSseDelta(line);
          if (delta) yield delta;
          nl = buffer.indexOf("\n");
        }
      }
      if (buffer.trim()) {
        const delta = extractSseDelta(buffer);
        if (delta) yield delta;
      }
    } finally {
      reader.releaseLock();
    }
  }
}
