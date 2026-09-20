import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import extension from "../index.ts";
import type { ExtensionAPI, ExtensionContext, ContextEvent, ContextEventResult } from "@earendil-works/pi-coding-agent";
test("auxiliary request uses separate model and prompt, usage stays exact, telemetry failure is isolated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ic-enabled-"));
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ enabled: true, telemetry: true, thresholdTokens: 10, failurePolicy: "retain", pipeline: [{ type: "llm", provider: "fixture", model: "small", systemPrompt: "preserve facts", maxOutputTokens: 100, timeoutMs: 1000 }] }));
    for (const broken of [false, true]) {
      type Hook = (event: ContextEvent, ctx: ExtensionContext) => Promise<ContextEventResult | undefined>;
      const hooks = new Map<string, Hook>(); const events: { event_type: string; payload: { usage_reported: unknown; usage_normalized: { cache_write_tokens: number | null }; role: string } }[] = [];
      const hook = (name: string): Hook => { const fn = hooks.get(name); if (!fn) throw new Error("Missing hook"); return fn; }; let calls = 0;
      extension({ registerFlag() {}, getFlag: () => path, on: (name: string, fn: Hook) => hooks.set(name, fn), events: { emit: (_: string, event: (typeof events)[number]) => { if (broken) throw new Error("sink failure"); events.push(event); } } } as unknown as ExtensionAPI);
      const usage = { input: 71, output: 9, cacheRead: 30, totalTokens: 110 };
      const model = { id: "small" };
      const ctx = { sessionManager: { getSessionId: () => "session" }, modelRegistry: {
        find: (provider: string, id: string) => { expect([provider, id]).toEqual(["fixture", "small"]); return model; },
        streamSimple: (m: unknown, request: { systemPrompt: string }, options: { maxTokens: number }) => { calls++; expect(m).toBe(model); expect(request.systemPrompt).toBe("preserve facts"); expect(options.maxTokens).toBe(100); return { result: () => Promise.resolve({ usage, stopReason: "stop", content: [{ type: "text", text: "summary" }] }) }; },
      } };
      await hook("session_start")({ type: "context", messages: [] }, ctx as unknown as ExtensionContext);
      const messages = ["prefix", "x".repeat(4000), "latest"].map(content => ({ role: "user" as const, content, timestamp: 1 }));
      const result = await hook("context")({ type: "context", messages }, ctx as unknown as ExtensionContext);
      expect(calls).toBe(1); expect(JSON.stringify(result?.messages?.[1])).toContain("summary");
      if (!broken) {
        const completed = events.filter(e => e.event_type === "incremental.aux_call.completed");
        expect(completed).toHaveLength(1);
        expect(completed[0].payload.usage_reported).toEqual(usage);
        expect(completed[0].payload.usage_normalized.cache_write_tokens).toBeNull();
        expect(completed[0].payload.role).toBe("aux_incremental");
        expect(events.filter(e => e.event_type === "incremental.aux_call.started")).toHaveLength(1);
      }
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
