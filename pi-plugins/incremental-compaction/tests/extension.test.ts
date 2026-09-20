import { expect, test } from "bun:test";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import extension from "../index.ts";
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
test("auxiliary request uses separate model and prompt, usage stays exact, telemetry failure is isolated", async () => {
  const dir = mkdtempSync(join(tmpdir(), "ic-enabled-"));
  try {
    const path = join(dir, "config.json");
    writeFileSync(path, JSON.stringify({ enabled: true, telemetry: true, thresholdTokens: 10, failurePolicy: "retain", pipeline: [{ type: "llm", provider: "fixture", model: "small", systemPrompt: "preserve facts", maxOutputTokens: 100, timeoutMs: 1000 }] }));
    for (const broken of [false, true]) {
      const hooks = new Map<string, Function>(); const events: any[] = []; let calls = 0;
      extension({ registerFlag() {}, getFlag: () => path, on: (name: string, fn: Function) => hooks.set(name, fn), events: { emit: (_: string, event: unknown) => { if (broken) throw new Error("sink failure"); events.push(event); } } } as unknown as ExtensionAPI);
      const usage = { input: 71, output: 9, cacheRead: 30, totalTokens: 110 };
      const model = { id: "small" };
      const ctx = { sessionManager: { getSessionId: () => "session" }, modelRegistry: {
        find: (provider: string, id: string) => { expect([provider, id]).toEqual(["fixture", "small"]); return model; },
        streamSimple: (m: unknown, request: any, options: any) => { calls++; expect(m).toBe(model); expect(request.systemPrompt).toBe("preserve facts"); expect(options.maxTokens).toBe(100); return { result: async () => ({ usage, stopReason: "stop", content: [{ type: "text", text: "summary" }] }) }; },
      } };
      await hooks.get("session_start")!({}, ctx);
      const messages = ["prefix", "x".repeat(4000), "latest"].map(content => ({ role: "user", content, timestamp: 1 }));
      const result = await hooks.get("context")!({ messages }, ctx);
      expect(calls).toBe(1); expect(result.messages[1].content).toContain("summary");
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
