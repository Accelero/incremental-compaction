import { expect, test } from "bun:test";
import { mapPiUsage, PI_USAGE_MAPPING_VERSION, SUPPORTED_PI_VERSION } from "./pi.ts";
const options = { piVersion: SUPPORTED_PI_VERSION, successful: true };
const usage = { input: 100, output: 20, reasoning: 6, cacheRead: 80, cacheWrite: 10, cacheWrite1h: 4, totalTokens: 210,
  cost: { input: 0.1, output: 0.2, cacheRead: 0.03, cacheWrite: 0.04, total: 0.37 } };

test("versioned Pi mapping preserves source fields, costs and field presence without aliasing", () => {
  const source = { ...usage, cost: { ...usage.cost }, additional: { reported: 7 }, explicitNull: null };
  const mapped = mapPiUsage(source, options);
  expect(mapped.source_usage).toEqual(source);
  expect(mapped.usage_status).toBe("complete");
  expect(mapped.usage_mapping_version).toBe(PI_USAGE_MAPPING_VERSION);
  expect(mapped.usage_normalized).toEqual({ input_tokens: 100, output_tokens: 20, reasoning_tokens: 6,
    cache_read_tokens: 80, cache_write_tokens: 10, cache_write_1h_tokens: 4, total_tokens: 210,
    prompt_tokens_total: 190, cache_hit_tokens: 80, cache_miss_tokens: 110 });
  source.cost.total = 100; source.additional.reported = 99;
  expect(mapped.source_usage?.cost).toEqual(usage.cost);
  expect(mapped.source_usage?.additional).toEqual({ reported: 7 });
  expect(mapped).not.toHaveProperty("cost_derived");
});

test("missing normalized fields are null while omitted and explicit null source fields stay distinct", () => {
  const source = { input: 0, output: 20, reasoning: null };
  const mapped = mapPiUsage(source, options);
  expect(mapped.source_usage).toEqual(source);
  expect(mapped.source_usage).not.toHaveProperty("cacheRead");
  expect(mapped.usage_status).toBe("incomplete");
  expect(mapped.usage_normalized).toMatchObject({ input_tokens: 0, cache_read_tokens: null, reasoning_tokens: null, total_tokens: null,
    prompt_tokens_total: null, cache_miss_tokens: null });
  expect(mapped.usage_issues).toContain("missing:reasoning");
});

test("full hits, partial hits, misses and cache-write buckets remain nonoverlapping", () => {
  for (const [input, read, write, misses] of [[0, 100, 0, 0], [30, 60, 10, 40], [100, 0, 0, 100]]) {
    const result = mapPiUsage({ input, cacheRead: read, cacheWrite: write, output: 20, reasoning: 5, totalTokens: 120 }, options);
    expect(result.usage_status).toBe("complete");
    expect(result.usage_normalized).toMatchObject({ prompt_tokens_total: 100, cache_hit_tokens: read, cache_miss_tokens: misses,
      total_tokens: 120, output_tokens: 20, reasoning_tokens: 5 });
  }
});

test("invalid token evidence is retained but not presented as a valid normalized report", () => {
  for (const change of [{ input: -1 }, { input: 1.5 }, { input: Number.MAX_SAFE_INTEGER + 1 },
    { reasoning: 21 }, { totalTokens: 211 }, { cacheWrite1h: 11 }]) {
    const source = { ...usage, ...change };
    const mapped = mapPiUsage(source, options);
    expect(mapped.source_usage).toEqual(source); expect(mapped.usage_status).toBe("invalid");
    expect(mapped.usage_normalized).toBeNull();
  }
});

test("unknown Pi versions retain evidence without applying an unverified mapping", () => {
  const mapped = mapPiUsage(usage, { ...options, piVersion: "future" });
  expect(mapped.source_usage).toEqual(usage); expect(mapped.usage_mapping_version).toBeNull();
  expect(mapped.usage_normalized).toBeNull(); expect(mapped.usage_issues).toContain("mapping_unavailable");
});

test("failed zero reports remain source evidence without claiming measured zero tokens", () => {
  const source = { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0 };
  const mapped = mapPiUsage(source, { ...options, successful: false });
  expect(mapped.source_usage).toEqual(source); expect(mapped.usage_normalized).toBeNull();
  expect(mapped.usage_status).toBe("unavailable"); expect(mapped.usage_issues).toContain("unverified_failure_zero_usage");
  expect(mapPiUsage(usage, { ...options, successful: false }).usage_normalized?.total_tokens).toBe(210);
  expect(mapPiUsage({ ...source, reasoning: 0 }, options).usage_status).toBe("complete");
});

test("unavailable or non-JSON source does not throw or fabricate source usage", () => {
  for (const source of [null, undefined]) expect(mapPiUsage(source, options)).toMatchObject({ source_usage: null, usage_status: "unavailable" });
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  for (const source of [cycle, { input: Infinity }, { input: NaN }, { input: 1n }, [], "invalid"])
    expect(mapPiUsage(source, options)).toMatchObject({ source_usage: null, usage_status: "invalid", usage_issues: ["invalid_source_usage"] });
});

test("shared mapping is independent of main/auxiliary roles and source field names", () => {
  const main = { pi_usage: usage };
  const auxiliary = { usage_reported: usage };
  expect(mapPiUsage(main.pi_usage, options)).toEqual(mapPiUsage(auxiliary.usage_reported, options));
});

 test("Pi cost estimates preserve USD buckets, reject unknown and invalid evidence", () => {
  expect(mapPiUsage(usage, options).cost_estimate).toEqual({ source: "pi_model_pricing", currency: "USD", estimated: true,
    details: { input: 0.1, output: 0.2, input_cache_read: 0.03, input_cache_write: 0.04, total: 0.37 } });
  for (const cost of [undefined, { total: 1 }, { ...usage.cost, input: -1 }, { ...usage.cost, total: 5 }]) {
    expect(mapPiUsage({ ...usage, cost }, options).cost_estimate).toBeNull();
  }
  expect(mapPiUsage(usage, { ...options, piVersion: "future" }).cost_estimate).toBeNull();
  expect(mapPiUsage({ input: 0, output: 0, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 0,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } }, { ...options, successful: false }).cost_estimate).toBeNull();
});
