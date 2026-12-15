import assert from "node:assert/strict";
import test from "node:test";
import {
  OpenAICompatibleVisionProvider,
  QwenRealtimeClient,
  RecordingDriver,
  SessionActor,
  parseCommandLine,
  type SessionStatus,
  type VisionModelProvider,
  type WebSocketLike,
} from "../src/index.js";

class FakeWebSocket implements WebSocketLike {
  readyState = 0;
  sent: Array<Record<string, unknown>> = [];
  private listeners = new Map<string, Array<(ev?: unknown) => void>>();

  addEventListener(type: string, listener: (ev?: any) => void): void {
    const list = this.listeners.get(type) ?? [];
    list.push(listener);
    this.listeners.set(type, list);
  }
  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>);
  }
  close(): void {
    this.readyState = 3;
    this.emit("close", { code: 1000 });
  }
  open(): void {
    this.readyState = 1;
    this.emit("open");
  }
  receive(obj: Record<string, unknown>): void {
    this.emit("message", { data: JSON.stringify(obj) });
  }
  private emit(type: string, ev?: unknown): void {
    for (const fn of this.listeners.get(type) ?? []) fn(ev);
  }
}

test("parseCommandLine parses watch diff/color with optional pre-authorized key", () => {
  const c = parseCommandLine("watch color 100 200 50 40 200-255 0-20 0-20 3 15000 press Space");
  assert.ok(c && c.ok && c.command.kind === "watch");
  assert.deepEqual(c.command.roi, { x: 100, y: 200, w: 50, h: 40 });
  assert.deepEqual(c.command.predicate, {
    kind: "mean_color",
    r: [200, 255],
    g: [0, 20],
    b: [0, 20],
    consecutive_frames: 3,
  });
  assert.equal(c.command.ttlMs, 15000);
  assert.deepEqual(c.command.onHit, { kind: "key_tap", code: "Space", hold_ms: 50 });
});

test("OpenAICompatibleVisionProvider streams SSE deltas and scrubs API key on error", async () => {
  const encoder = new TextEncoder();
  const sse = [
    'data: {"choices":[{"delta":{"content":"click 10 "}}]}\n\n',
    'data: {"choices":[{"delta":{"content":"20\\n"}}]}\n\n',
    "data: [DONE]\n\n",
  ].join("");

  const provider = new OpenAICompatibleVisionProvider({
    apiKey: "sk-supersecretkey123456",
    fetchFn: async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(encoder.encode(sse.slice(0, 30)));
            c.enqueue(encoder.encode(sse.slice(30)));
            c.close();
          },
        }),
        { status: 200 },
      ),
  });

  const chunks: string[] = [];
  for await (const d of provider.streamTurn(
    { systemPrompt: "sys", userText: "usr", jpegBase64: "AAAA" },
    new AbortController().signal,
  )) {
    chunks.push(d);
  }
  assert.equal(chunks.join(""), "click 10 20\n");

  const failing = new OpenAICompatibleVisionProvider({
    apiKey: "sk-supersecretkey123456",
    fetchFn: async () =>
      new Response("invalid key sk-supersecretkey123456", { status: 401 }),
  });
  await assert.rejects(async () => {
    for await (const _ of failing.streamTurn(
      { systemPrompt: "sys", userText: "usr", jpegBase64: "AAAA" },
      new AbortController().signal,
    )) {
      // noop
    }
  }, (err: Error) => !err.message.includes("sk-supersecretkey123456"));
});

test("SessionActor executes line 1 while stream is still open and aborts on voice revision", async () => {
  const driver = new RecordingDriver();
  const statuses: SessionStatus[] = [];
  let releaseSecondChunk!: () => void;
  let aborted = false;

  const model: VisionModelProvider = {
    name: "fake-stream",
    async *streamTurn(_input, signal) {
      signal.addEventListener("abort", () => {
        aborted = true;
      });
      yield "click 100 200\n";
      await new Promise<void>((resolve) => {
        releaseSecondChunk = resolve;
        signal.addEventListener("abort", () => resolve());
      });
      if (!signal.aborted) {
        yield "press cmd+enter\n";
      }
    },
  };

  let now = 1000;
  const session = new SessionActor(
    driver,
    model,
    async () => ({ seq: 2, width: 1280, height: 720, jpegBase64: "AAAA", tsMs: now }),
    { onStatus: (s) => statuses.push(s) },
    { nowMs: () => now, sleepMs: async () => {}, confirmationTtlMs: 80 },
  );

  const runPromise = session.submitGoal("发给张三");
  // Give microtasks a tick so line 1 executes before chunk 2 is released.
  await new Promise((r) => setTimeout(r, 15));
  const actsBeforeChunk2 = driver.calls.filter((c) => c.method === "act");
  assert.equal(actsBeforeChunk2.length, 1, "line 1 must execute before stream finishes");

  // User interrupts with "停" before chunk 2 arrives.
  await session.onPartialTranscript("停");
  releaseSecondChunk();
  await runPromise;

  assert.equal(aborted, true, "in-flight vision stream must abort on stop");
  const actsAfter = driver.calls.filter((c) => c.method === "act");
  assert.equal(actsAfter.length, 1, "second action must never execute after stop");
  assert.ok(statuses.some((s) => s.phase === "idle"));
});

test("SessionActor rejects high-risk action on confirmation timeout (never auto-executes)", async () => {
  const driver = new RecordingDriver();
  const resolved: Array<{ approved: boolean; reason?: string }> = [];
  let calls = 0;

  const model: VisionModelProvider = {
    name: "fake-risky",
    async *streamTurn() {
      calls++;
      if (calls === 1) {
        yield 'press cmd+enter\ndone "checked"\n';
      }
    },
  };

  const session = new SessionActor(
    driver,
    model,
    async () => ({ seq: 2, width: 1280, height: 720, jpegBase64: "AAAA", tsMs: Date.now() }),
    {
      onConfirmationResolved: (_id, approved, reason) => resolved.push({ approved, reason }),
    },
    { confirmationTtlMs: 60, sleepMs: async () => {} },
  );

  await session.submitGoal("发送消息");
  assert.equal(driver.calls.filter((c) => c.method === "act").length, 0);
  assert.equal(resolved.length, 1);
  assert.equal(resolved[0]?.approved, false);
  assert.equal(resolved[0]?.reason, "timeout");
});

test("QwenRealtimeClient stays audio-only and handles transcripts, cancel, and hand events", () => {
  let fake!: FakeWebSocket;
  const events: string[] = [];
  const client = new QwenRealtimeClient(
    {
      apiKey: "sk-qwen-test",
      createWebSocket: () => {
        fake = new FakeWebSocket();
        return fake;
      },
    },
    {
      onSpeechStarted: () => events.push("speech_start"),
      onPartialTranscript: (t) => events.push(`partial:${t}`),
      onFinalTranscript: (t) => events.push(`final:${t}`),
      onAudioDelta: (b) => events.push(`audio:${b}`),
    },
  );

  client.connect();
  fake.open();
  assert.equal(fake.sent[0]?.type, "session.update");
  client.sendAudioBase64("AQID");
  assert.equal(fake.sent[1]?.type, "input_audio_buffer.append");
  client.cancelResponse();
  assert.equal(fake.sent[2]?.type, "response.cancel");
  client.notifyHandEvent("hand.done: saved");
  assert.equal(fake.sent[3]?.type, "conversation.item.create");

  fake.receive({ type: "input_audio_buffer.speech_started" });
  fake.receive({ type: "conversation.item.input_audio_transcription.delta", item_id: "i1", text: "", stash: "改发" });
  fake.receive({ type: "conversation.item.input_audio_transcription.delta", item_id: "i1", text: "改发", stash: "给" });
  fake.receive({ type: "conversation.item.input_audio_transcription.completed", item_id: "i1", transcript: "改发给李四" });
  fake.receive({ type: "response.audio.delta", delta: "BBBB" });

  assert.deepEqual(events, ["speech_start", "partial:改发", "partial:改发给", "final:改发给李四", "audio:BBBB"]);
  client.disconnect();
});
