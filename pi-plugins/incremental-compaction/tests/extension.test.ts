import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fixtureCompression } from "./structured-fixture.ts";
import extension from "../index.ts";
import type { ExtensionAPI, ExtensionContext, ContextEvent, ContextEventResult, BeforeProviderRequestEvent } from "@earendil-works/pi-coding-agent";
test("auxiliary request uses separate model and prompt, usage stays exact, telemetry failure is isolated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ic-enabled-"));
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ enabled: true, telemetry: true, thresholdTokens: 10, failurePolicy: "retain", pipeline: [{ type: "llm", provider: "fixture", model: "small", systemPrompt: "preserve facts", maxOutputTokens: 100, timeoutMs: 1000, reasoning: "off" }] }));
    for (const temperature of [undefined, null, 0, 0.7]) for (const broken of [false, true]) {
      const config = JSON.parse(await Bun.file(path).text()) as { pipeline: { temperature?: number | null }[] };
      config.pipeline[0].temperature = temperature;
      writeFileSync(path, JSON.stringify(config));
      type Hook = (event: ContextEvent, ctx: ExtensionContext) => Promise<ContextEventResult | undefined>;
      const hooks = new Map<string, Hook>(); const events: { event_type: string; payload: { usage_reported: unknown; usage_normalized: { cache_write_tokens: number | null; reasoning_tokens: number | null }; role: string } }[] = [];
      const hook = (name: string): Hook => { const fn = hooks.get(name); if (!fn) throw new Error("Missing hook"); return fn; }; let calls = 0;
      extension({ registerFlag() {}, getFlag: () => path, on: (name: string, fn: Hook) => hooks.set(name, fn), events: { emit: (_: string, event: (typeof events)[number]) => { if (broken) throw new Error("sink failure"); events.push(event); } } } as unknown as ExtensionAPI);
      const usage = { input: 71, output: 9, cacheRead: 30, reasoning: 2, totalTokens: 110 };
      const model = { id: "small" };
      const ctx = { sessionManager: { getSessionId: () => "session" }, modelRegistry: {
        find: (provider: string, id: string) => { expect([provider, id]).toEqual(["fixture", "small"]); return model; },
        streamSimple: (m: unknown, request: { systemPrompt: string; messages: { content: string }[] }, options: { maxTokens: number; reasoning: string; temperature?: number }) => { calls++; expect(m).toBe(model); expect(request.systemPrompt).toContain("preserve facts"); expect(request.systemPrompt).toContain("COMPRESSION_TARGET"); expect(request.systemPrompt).toContain("REFERENCE_CONTEXT"); expect(options.maxTokens).toBe(100); expect(options.reasoning).toBe("off"); expect(options.temperature).toBe(temperature ?? undefined); return { result: () => Promise.resolve({ usage, stopReason: "stop", content: [{ type: "text", text: fixtureCompression(request.messages[0].content) }] }) }; },
      } };
      await hook("session_start")({ type: "context", messages: [] }, ctx as unknown as ExtensionContext);
      const messages = ["prefix", "x".repeat(4000), "latest"].map(content => ({ role: "user" as const, content, timestamp: 1 }));
      const result = await hook("context")({ type: "context", messages }, ctx as unknown as ExtensionContext);
      expect(calls).toBe(1); expect(JSON.stringify(result?.messages?.[0])).toContain("summary");
      const payload = { messages: result?.messages, private_field: "do not persist" };
      const before = JSON.stringify(payload);
      const inspect = hooks.get("before_provider_request") as unknown as (event: BeforeProviderRequestEvent) => void;
      inspect({ type: "before_provider_request", payload });
      expect(JSON.stringify(payload)).toBe(before);
      expect(JSON.stringify(events)).not.toContain("do not persist");
      if (!broken) {
        expect(events.find(e => e.event_type === "incremental.request_context")?.payload).toMatchObject({ capsule_count: 1 });
        const completed = events.filter(e => e.event_type === "incremental.aux_call.completed");
        expect(completed).toHaveLength(1);
        expect(completed[0].payload.usage_reported).toEqual(usage);
        expect(completed[0].payload.usage_normalized.cache_write_tokens).toBeNull();
        expect(completed[0].payload.usage_normalized.reasoning_tokens).toBe(2);
        expect(completed[0].payload.role).toBe("aux_incremental");
        expect(events.filter(e => e.event_type === "incremental.aux_call.started")).toHaveLength(1);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test("truncated and timed-out auxiliary requests retain history and emit one failure", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ic-failure-"));
  try {
    for (const mode of ["length", "timeout"] as const) {
      const path = join(dir, "config.json");
      writeFileSync(path, JSON.stringify({ enabled: true, telemetry: true, thresholdTokens: 10, failurePolicy: "retain",
        pipeline: [{ type: "llm", provider: "fixture", model: "small", systemPrompt: "summary", maxOutputTokens: 1, timeoutMs: 5 }] }));
      type Hook = (event: ContextEvent, ctx: ExtensionContext) => Promise<ContextEventResult | undefined>;
      const hooks = new Map<string, Hook>();
      const events: { event_type: string; payload: Record<string, unknown> }[] = [];
      extension({ registerFlag() {}, getFlag: () => path, on: (name: string, fn: Hook) => hooks.set(name, fn),
        events: { emit: (_: string, event: (typeof events)[number]) => events.push(event) } } as unknown as ExtensionAPI);
      const ctx = { sessionManager: { getSessionId: () => "session" }, modelRegistry: {
        find: () => ({ id: "small" }),
        streamSimple: (_model: unknown, _request: unknown, options: { signal: AbortSignal }) => ({ result: () => {
          if (mode === "length") return Promise.resolve({ usage: { input: 10, output: 1, cacheRead: 0, cacheWrite: 0, totalTokens: 11 }, stopReason: "length", content: [{ type: "text", text: "partial" }] });
          return new Promise((_resolve, reject) => {
            const timer = setTimeout(() => reject(new Error("timeout signal was not observed")), 1000);
            options.signal.addEventListener("abort", () => { clearTimeout(timer); reject(new Error("aborted")); }, { once: true });
          });
        } }),
      } } as unknown as ExtensionContext;
      const start = hooks.get("session_start"), context = hooks.get("context");
      if (!start || !context) throw new Error("Missing hooks");
      await start({ type: "context", messages: [] }, ctx);
      const messages = ["prefix", "x".repeat(4000), "latest"].map(content => ({ role: "user" as const, content, timestamp: 1 }));
      expect((await context({ type: "context", messages }, ctx))?.messages).toEqual(messages);
      expect(events.filter(e => e.event_type === "incremental.aux_call.failed")).toHaveLength(1);
      expect(events.filter(e => e.event_type === "incremental.aux_call.completed")).toHaveLength(0);
      expect(events.filter(e => e.event_type === "incremental.capsule.failed")).toHaveLength(1);
      const failed = events.find(e => e.event_type === "incremental.aux_call.failed");
      if (mode === "length") expect(failed?.payload.usage_normalized).toMatchObject({ reasoning_tokens: null, output_tokens: 1 });
      else expect(failed?.payload.usage_reported).toBeNull();
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
