/** Pure domain mapping. No core, Pi runtime, filesystem, pricing or exporter dependency. */
export const PI_USAGE_MAPPING_VERSION = "pi-usage/v2";
export const SUPPORTED_PI_VERSION = "1.10.0";
type Json = null | boolean | number | string | Json[] | JsonObject;
interface JsonObject { [key: string]: Json }

/** Snapshot JSON evidence without filling omitted fields or mutating the caller. */
function snapshot(value: unknown, seen = new Set<object>(), depth = 0): Json {
  if (depth > 24) throw new Error("invalid_source_usage");
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value !== "object" || seen.has(value)) throw new Error("invalid_source_usage");
  const prototype: unknown = Object.getPrototypeOf(value);
  if (!Array.isArray(value) && prototype !== Object.prototype && prototype !== null) throw new Error("invalid_source_usage");
  seen.add(value);
  const result = Array.isArray(value)
    ? Array.from(value, item => snapshot(item, seen, depth + 1))
    : Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined)
      .map(([key, item]) => [key, snapshot(item, seen, depth + 1)]));
  seen.delete(value);
  return result;
}

export interface MappingOptions {
  /** Actual adapter source version; unknown versions retain evidence without guessing a mapping. */
  piVersion: string;
  /** False for errors/aborts/pending/deferred outcomes. */
  successful: boolean;
}
export function mapPiUsage(value: unknown, options: MappingOptions) {
  let source: JsonObject | null = null;
  const issues: string[] = [];
  if (value !== undefined && value !== null) {
    try {
      const copy = snapshot(value);
      if (copy === null || typeof copy !== "object" || Array.isArray(copy)) throw new Error("invalid_source_usage");
      source = copy;
    } catch { issues.push("invalid_source_usage"); }
  }
  const supported = options.piVersion === SUPPORTED_PI_VERSION || options.piVersion === "0.86.1";
  const base = {
    source_usage: source,
    usage_source: "pi_normalized",
    usage_validation_scope: "pi_usage_fields",
    provider_usage_raw: null,
    pi_version: options.piVersion,
    usage_mapping_version: supported ? PI_USAGE_MAPPING_VERSION : null,
  };
  const unavailable = (status: "unavailable" | "invalid") => ({
    ...base, cost_estimate: null, usage_normalized: null, usage_status: status, usage_issues: issues,
  });
  if (!supported) { issues.push("mapping_unavailable"); return unavailable("unavailable"); }
  if (source === null) return unavailable(issues.length ? "invalid" : "unavailable");

  const token = (key: string, required = true): number | null => {
    const n = source[key];
    if (n === undefined || n === null) {
      if (required) issues.push(`missing:${key}`);
      return null;
    }
    if (typeof n !== "number" || !Number.isSafeInteger(n) || n < 0) {
      issues.push(`invalid:${key}`); return null;
    }
    return n;
  };
  const input = token("input"), output = token("output"), read = token("cacheRead"), write = token("cacheWrite");
  const reasoning = token("reasoning"), total = token("totalTokens"), write1h = token("cacheWrite1h", false);
  const sum = (...values: (number | null)[]) => {
    if (values.some(n => n === null)) return null;
    const result = values.reduce<number>((a, b) => a + (b ?? 0), 0);
    if (!Number.isSafeInteger(result)) { issues.push("invalid:token_sum"); return null; }
    return result;
  };
  const prompt = sum(input, read, write);
  const misses = sum(input, write);
  if (reasoning !== null && output !== null && reasoning > output) issues.push("invalid:reasoning_exceeds_output");
  if (write1h !== null && write !== null && write1h > write) issues.push("invalid:cacheWrite1h_exceeds_cacheWrite");
  if (prompt !== null && output !== null && total !== null && sum(prompt, output) !== total) issues.push("invalid:total_mismatch");
  if (issues.some(issue => issue.startsWith("invalid:"))) return unavailable("invalid");
  // Pi initializes failed request usage with zeros, without proving a provider usage report exists.
  if (!options.successful && [input, output, read, write, total].every(n => n === 0)) {
    issues.push("unverified_failure_zero_usage"); return unavailable("unavailable");
  }
  return {
    ...base,
    cost_estimate: piCostEstimate(source.cost),
    usage_normalized: {
      input_tokens: input, output_tokens: output, cache_read_tokens: read, cache_write_tokens: write,
      cache_write_1h_tokens: write1h, reasoning_tokens: reasoning, total_tokens: total,
      prompt_tokens_total: prompt, cache_hit_tokens: read, cache_miss_tokens: misses,
    },
    usage_status: issues.length ? "incomplete" : "complete",
    usage_issues: issues,
  };
}

/** Copy Pi's price-table estimate; never recompute prices or imply provider billing. */
function piCostEstimate(value: Json | undefined) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const keys = ["input", "output", "cacheRead", "cacheWrite", "total"] as const;
  if (keys.some(k => typeof value[k] !== "number" || !Number.isFinite(value[k]) || value[k] < 0)) return null;
  const cost = value as Record<typeof keys[number], number>;
  const sum = cost.input + cost.output + cost.cacheRead + cost.cacheWrite;
  if (Math.abs(sum - cost.total) > 1e-9 * Math.max(1, sum, cost.total)) return null;
  return { source: "pi_model_pricing", currency: "USD", estimated: true,
    details: { input: cost.input, output: cost.output, input_cache_read: cost.cacheRead,
      input_cache_write: cost.cacheWrite, total: cost.total } };
}
