export interface BlockConfig { type: string; [key: string]: unknown }
export interface Config {
  enabled: boolean;
  thresholdTokens: number;
  pipeline: BlockConfig[];
  telemetry: boolean;
  failurePolicy: "retain" | "error";
}
export function parseConfig(value: unknown): Config {
  const c = value as Config;
  if (!c || typeof c !== "object" || typeof c.enabled !== "boolean") throw new Error("enabled must be boolean");
  if (!Number.isSafeInteger(c.thresholdTokens) || c.thresholdTokens <= 0) throw new Error("thresholdTokens must be a positive integer");
  if (!Array.isArray(c.pipeline) || !c.pipeline.length || c.pipeline.some(b => !b || typeof b.type !== "string")) throw new Error("pipeline must contain blocks");
  if (typeof c.telemetry !== "boolean" || !["retain", "error"].includes(c.failurePolicy)) throw new Error("Invalid telemetry or failurePolicy");
  for (const b of c.pipeline) if (b.type === "llm") {
    if (b.reasoning !== undefined && (typeof b.reasoning !== "string" || !["off", "minimal", "low", "medium", "high", "xhigh", "max"].includes(b.reasoning))) throw new Error("Invalid llm.reasoning");
    for (const k of ["provider", "model", "systemPrompt"]) if (typeof b[k] !== "string" || !b[k]) throw new Error(`llm.${k} is required`);
    for (const k of ["maxOutputTokens", "timeoutMs"]) if (!Number.isSafeInteger(b[k]) || Number(b[k]) <= 0) throw new Error(`llm.${k} must be a positive integer`);
  }
  return structuredClone(c);
}
