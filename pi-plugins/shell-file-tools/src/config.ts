export const defaults = {
  enabled: true, telemetry: true, implementation: "pi_builtin" as "pi_builtin" | "stub",
  mode: "bash_only" as "bash_only" | "edit_only",
  maxImageBytes: 16777216,
  feedbackTimeoutMs: 250, maxFrameBytes: 65536, maxConnections: 32,
  maxOperationsPerCommand: 128, maxEventsPerCommand: 1024, maxDisplayCommands: 64, maxDisplayBytes: 1048576,
};
export type Config = typeof defaults;
export function parseConfig(value: unknown): Config {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid shell file tools config");
  const input = value as Record<string, unknown>;
  if (Object.keys(input).some(key => !Object.hasOwn(defaults, key))) throw new Error("Unknown shell file tools config key");
  const result = { ...defaults, ...input };
  if (typeof result.enabled !== "boolean" || typeof result.telemetry !== "boolean" || !["stub", "pi_builtin"].includes(result.implementation)) throw new Error("Invalid shell file tools mode");
  if (!["bash_only", "edit_only"].includes(result.mode)) throw new Error("Invalid shell file tools selection mode");
  if (!Number.isSafeInteger(result.maxImageBytes) || result.maxImageBytes < 1 || result.maxImageBytes > 67108864) throw new Error("Invalid maxImageBytes");
  for (const key of ["feedbackTimeoutMs", "maxFrameBytes", "maxConnections", "maxOperationsPerCommand", "maxEventsPerCommand", "maxDisplayCommands", "maxDisplayBytes"] as const) {
    if (!Number.isSafeInteger(result[key]) || result[key] < 1 || result[key] > 1048576) throw new Error(`Invalid ${key}`);
  }
  if (result.feedbackTimeoutMs > 10000 || result.maxConnections > 1024) throw new Error("Excessive feedback limits");
  return result;
}
