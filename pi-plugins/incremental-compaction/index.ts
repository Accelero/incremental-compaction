import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { VERSION, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import { mapPiUsage } from "@incremental-compaction/usage/pi";
import type { ThinkingLevel } from "@earendil-works/pi-ai";
import { parseConfig, type Config } from "./src/config.ts";
import { Engine, type Block, type Emit } from "./src/engine.ts";

export default function incrementalCompaction(pi: ExtensionAPI) {
  pi.registerFlag("incremental-compaction-config", { description: "Path to incremental compaction JSON configuration (disabled when absent)", type: "string" });
  let engine: Engine | undefined;
  let config: Config | undefined;
  let context: ExtensionContext;
  const emit: Emit = (event_type, payload, correlation) => {
    if (!config?.telemetry) return;
    try { pi.events.emit("experiment:telemetry:v1", { schema_version: "1.0.0", source: "incremental-compaction", event_type, session_id: context.sessionManager.getSessionId(), correlation, payload }); } catch { /* optional telemetry */ }
  };
  const llm: Block = async (text, block, correlation) => {
    const ids = { ...correlation, model_call_id: randomUUID() };
    const metadata = { role: "aux_incremental", provider: block.provider, model: block.model };
    const started = performance.now();
    emit("incremental.aux_call.started", metadata, ids);
    let terminalEmitted = false;
    try {
      const model = context.modelRegistry.find(String(block.provider), String(block.model));
      if (!model) throw new Error("Compaction model unavailable");
      const response = await context.modelRegistry.streamSimple(model, {
        systemPrompt: String(block.systemPrompt),
        messages: [{ role: "user", content: text, timestamp: Date.now() }],
      }, { reasoning: block.reasoning as ThinkingLevel | undefined, maxTokens: Number(block.maxOutputTokens), signal: AbortSignal.timeout(Number(block.timeoutMs)) }).result();
      const { source_usage, ...mapping } = mapPiUsage(response.usage, {
        piVersion: VERSION, successful: ["stop", "length", "toolUse"].includes(response.stopReason),
      });
      const payload = { ...metadata, duration_ms: performance.now() - started,
        ...mapping, usage_reported: source_usage, stop_reason: response.stopReason };
      if (response.stopReason === "error" || response.stopReason === "aborted" || response.stopReason === "length") {
        emit("incremental.aux_call.failed", payload, ids);
        terminalEmitted = true;
        throw new Error("Auxiliary response failed");
      }
      emit("incremental.aux_call.completed", payload, ids);
      return response.content.filter(c => c.type === "text").map(c => c.text).join("\n");
    } catch {
      if (!terminalEmitted) emit("incremental.aux_call.failed", { ...metadata, duration_ms: performance.now() - started, usage_reported: null }, ids);
      throw new Error("Auxiliary compaction call failed");
    }
  };
  pi.on("session_start", async (_event, ctx) => {
    context = ctx; engine = undefined; config = undefined;
    const path = pi.getFlag("incremental-compaction-config");
    if (typeof path !== "string" || !path) return;
    config = parseConfig(JSON.parse(await readFile(path, "utf8")));
    if (config.pipeline.some(b => b.type !== "llm")) throw new Error("Unknown compaction block type");
    engine = new Engine(config, { llm }, emit);
  });
  pi.on("context", async (event, ctx) => {
    context = ctx;
    if (!engine || !config?.enabled) return;
    return { messages: await engine.context(event.messages) };
  });
}
