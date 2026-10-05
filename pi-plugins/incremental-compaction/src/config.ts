import { payloadFilters } from "./payload-filters.ts";
export interface BlockConfig { type: string; [key: string]: unknown }
export interface Config {
  enabled: boolean;
  thresholdTokens: number;
  historyContextTokens?: number;
  pipeline: BlockConfig[];
  telemetry: boolean;
  failurePolicy: "retain" | "error";
}
export function parseConfig(value: unknown): Config {
  const c = value as Config;
  if (!c || typeof c !== "object" || typeof c.enabled !== "boolean") throw new Error("enabled must be boolean");
  if (!Number.isSafeInteger(c.thresholdTokens) || c.thresholdTokens < 0) throw new Error("thresholdTokens must be a nonnegative integer");
  if (c.historyContextTokens !== undefined && (!Number.isSafeInteger(c.historyContextTokens) || c.historyContextTokens < 0)) throw new Error("historyContextTokens must be a nonnegative integer");
  if ("preserveFirstTurn" in c) throw new Error("preserveFirstTurn is obsolete: compaction now includes the entire uncompressed request tail");
  if (!Array.isArray(c.pipeline) || !c.pipeline.length || c.pipeline.some(b => !b || typeof b.type !== "string")) throw new Error("pipeline must contain blocks");
  if (typeof c.telemetry !== "boolean" || !["retain", "error"].includes(c.failurePolicy)) throw new Error("Invalid telemetry or failurePolicy");
  let seenModel = false;
  for (const b of c.pipeline) {
    if (b.enabled !== undefined && typeof b.enabled !== "boolean") throw new Error("pipeline.enabled must be boolean");
    if (Object.hasOwn(payloadFilters, b.type)) {
      if (seenModel) throw new Error("Payload filters must precede model stages");
      if (Object.keys(b).some(k => !["type", "enabled"].includes(k))) throw new Error("Unknown payload filter option");
    } else seenModel = true;
  }
  for (const b of c.pipeline) if (b.type === "llm") {
    if (b.temperature !== undefined && b.temperature !== null && (typeof b.temperature !== "number" || !Number.isFinite(b.temperature) || b.temperature < 0 || b.temperature > 2)) throw new Error("Invalid llm.temperature");
    if (b.reasoning !== undefined && (typeof b.reasoning !== "string" || !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(b.reasoning))) throw new Error("Invalid llm.reasoning");
    for (const k of ["provider", "model", "systemPrompt"]) if (typeof b[k] !== "string" || !b[k]) throw new Error(`llm.${k} is required`);
    for (const k of ["maxOutputTokens", "timeoutMs"]) if (!Number.isSafeInteger(b[k]) || Number(b[k]) <= 0) throw new Error(`llm.${k} must be a positive integer`);
  }
  return structuredClone({ ...c, historyContextTokens: c.historyContextTokens ?? 0 });
}
