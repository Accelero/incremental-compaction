import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { TelemetryCore } from "../src/core.ts";
import { createTelemetryProducer, SCHEMA_VERSION, TELEMETRY_CHANNEL } from "../src/protocol.ts";
import { JsonlSink, MemorySink } from "../src/sinks.ts";
import { readEvents } from "./read-events.ts";

const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "pi-telemetry-test-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
const sample = () => ({ schema_version: SCHEMA_VERSION, source: "test", event_type: "custom.sample", payload: { count: 1 } });
function setup(overrides: Partial<ConstructorParameters<typeof TelemetryCore>[0]> = {}) {
  const sink = new MemorySink();
  const errors: string[] = [];
  const core = new TelemetryCore({ sessionId: "session", runId: "run", recordingId: "recording", sink,
    onError: code => errors.push(code), ...overrides });
  return { core, sink, errors };
}

test("producer has no dependency on a core listener and is fail-open", () => {
  const emitted: unknown[] = [];
  const producer = createTelemetryProducer({ emit(channel, data) {
    expect(channel).toBe(TELEMETRY_CHANNEL); emitted.push(data);
  } }, "compaction");
  const { metric } = producer;
  expect(metric({ name: "capsule.tokens", value: null, unit: "tokens" })).toBe(true);
  expect(emitted).toEqual([{ schema_version: SCHEMA_VERSION, source: "compaction", event_type: "metric.sample",
    metrics: [{ name: "capsule.tokens", value: null, unit: "tokens" }], correlation: undefined }]);
  expect(createTelemetryProducer({ emit() { throw new Error("offline"); } }, "test").emit({ event_type: "test" })).toBe(false);
});

test("arbitrary metrics and nested payloads preserve nulls, zeros, negatives, and correlation", () => {
  const { core, sink } = setup();
  expect(core.record({ ...sample(), correlation: { model_call_id: "call", capsule_id: "capsule" },
    metrics: [{ name: "unknown.metric", value: -2.5, kind: "gauge", attributes: { role: "aux" } },
      { name: "cache_read_tokens", value: 0 }, { name: "reasoning_tokens", value: null }],
    payload: { nested: [null, false, { arbitrary: "value" }] } })).toBe(true);
  expect(sink.events[0].metrics?.map(m => m.value)).toEqual([-2.5, 0, null]);
  expect(sink.events[0].correlation?.capsule_id).toBe("capsule");
});

test("canonical order follows bus arrival and payloads are snapshotted", async () => {
  const { core, sink } = setup();
  const input = sample();
  core.record(input);
  input.payload.count = 100;
  await Promise.all(Array.from({ length: 99 }, () => Promise.resolve().then(() => core.record(sample()))));
  expect(sink.events[0].payload?.count).toBe(1);
  expect(sink.events.map(e => e.sequence)).toEqual(Array.from({ length: 100 }, (_, i) => i + 1));
  expect(new Set(sink.events.map(e => e.event_id)).size).toBe(100);
  expect(sink.events.every(e => e.session_id === "session" && e.run_id === "run" && /^\d+$/.test(e.monotonic_ns))).toBe(true);
});

test("rejects invalid envelopes and lossy JSON without consuming sequence numbers", () => {
  const { core, sink } = setup();
  const cycle: Record<string, unknown> = {}; cycle.self = cycle;
  for (const input of [null, {}, { ...sample(), schema_version: "2.0.0" }, { ...sample(), sequence: 99 },
    { ...sample(), session_id: "wrong-session" }, { ...sample(), payload: cycle },
    { ...sample(), payload: { value: NaN } }, { ...sample(), payload: { value: BigInt(1) } },
    { ...sample(), payload: { value: undefined } }, { ...sample(), payload: { value: new Date() } },
    { ...sample(), metrics: [{ name: "x", value: Infinity }] },
    { ...sample(), metrics: [{ name: "x", value: 1, kind: "invalid" }] }]) {
    expect(core.record(input)).toBe(false);
  }
  expect(core.record(sample())).toBe(true);
  expect(sink.events[0].sequence).toBe(1);
  expect(core.health.rejected).toBe(12);
});

test("redacts nested secrets and configured sensitive fields before the sink", () => {
  const { core, sink } = setup({ redaction: { keys: ["private_task"], values: ["SECRET_VALUE"] } });
  core.record({ ...sample(), payload: { authorization: "Bearer hidden", nested: { api_key: "abc" },
    description: "SECRET_VALUE and Bearer abc123", private_task: "private", messages: ["private"],
    input: 12, output: 4, input_tokens: 12, output_tokens: 4, reasoning_tokens: null, cache_read_tokens: 0 } });
  const serialized = JSON.stringify(sink.events);
  for (const secret of ["hidden", "abc123", "SECRET_VALUE", '"private"']) expect(serialized).not.toContain(secret);
  expect(sink.events[0].payload?.input_tokens).toBe(12);
  expect(sink.events[0].payload?.input).toBe(12);
  expect(sink.events[0].payload?.output).toBe(4);
  expect(sink.events[0].payload?.reasoning_tokens).toBeNull();
});

test("oversized events are rejected and diagnostics cannot throw into Pi", () => {
  const { core } = setup({ maxEventBytes: 500, onError() { throw new Error("diagnostic failure"); } });
  expect(core.record({ ...sample(), payload: { data: "x".repeat(1000) } })).toBe(false);
});

test("JSONL persists exact records, flushes, and uses private permissions", () => {
  const path = join(temp(), "session", "run", "events.jsonl");
  const { core } = setup({ sink: new JsonlSink(path, true) });
  for (let i = 0; i < 10; i++) expect(core.record(sample())).toBe(true);
  expect(core.flush()).toBe(true);
  const text = readFileSync(path, "utf8");
  expect(text.endsWith("\n")).toBe(true);
  const rows = readEvents(path);
  expect(rows.map(row => row.sequence)).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
  expect(statSync(path).mode & 0o777).toBe(0o600);
});

test("existing evidence is never overwritten, and failed writes stop further appends", () => {
  const path = join(temp(), "existing.jsonl");
  writeFileSync(path, "existing\n");
  const { core, errors } = setup({ sink: new JsonlSink(path) });
  expect(core.record(sample())).toBe(false);
  expect(core.record(sample())).toBe(false);
  expect(readFileSync(path, "utf8")).toBe("existing\n");
  expect(errors).toEqual(["jsonl_write_failed"]);
  expect(core.flush()).toBe(false);
});

test("empty recordings create no artifacts and flush is harmless", () => {
  const dir = temp();
  const { core } = setup({ sink: new JsonlSink(join(dir, "nested", "events.jsonl")) });
  expect(core.flush()).toBe(true);
  expect(readdirSync(dir)).toEqual([]);
});

test("flush failures are observable without throwing", () => {
  const { core, errors } = setup({ sink: { write() {}, flush() { throw new Error("disk"); } } });
  expect(core.flush()).toBe(false);
  expect(core.health.flushFailures).toBe(1);
  expect(errors).toEqual(["jsonl_flush_failed"]);
});

test("abrupt process termination preserves completed JSONL lines", () => {
  const path = join(temp(), "crash.jsonl");
  const child = Bun.spawnSync([process.execPath, "--eval", `
    import { TelemetryCore } from ${JSON.stringify(join(import.meta.dir, "../src/core.ts"))};
    import { JsonlSink } from ${JSON.stringify(join(import.meta.dir, "../src/sinks.ts"))};
    const core = new TelemetryCore({ sessionId: 's', runId: 'r', recordingId: 'rec', sink: new JsonlSink(${JSON.stringify(path)}) });
    core.record({ schema_version: '1.0.0', source: 'crash-test', event_type: 'sample' });
    core.record({ schema_version: '1.0.0', source: 'crash-test', event_type: 'sample' });
    process.kill(process.pid, 'SIGKILL');
  `]);
  expect(child.signalCode).toBe("SIGKILL");
  expect(readEvents(path).map(event => event.sequence)).toEqual([1, 2]);
});

test('run metadata is snapshotted and redacted without allowing producers to forge it', () => {
  const metadata = { experiment_id: 'experiment', secret: 'private' };
  const sink = new MemorySink();
  const core = new TelemetryCore({ sessionId: 's', runId: 'r', recordingId: 'c', sink, metadata });
  metadata.experiment_id = 'mutated';
  expect(core.record({ schema_version: '1.0.0', source: 'plugin', event_type: 'custom' })).toBe(true);
  expect(sink.events[0].run_metadata).toEqual({ experiment_id: 'experiment', secret: '[REDACTED]' });
  expect(core.record({ schema_version: '1.0.0', source: 'plugin', event_type: 'custom', run_metadata: { experiment_id: 'forged' } })).toBe(false);
});

test("opt-in content records preserve messages but redact credentials and never export local records", () => {
  const forwarded: unknown[] = [];
  const { core, sink } = setup({ allowLocalContent: true, redaction: { values: ["known-secret"] }, afterWrite: e => forwarded.push(e) });
  const event = { ...sample(), content_record: true, local_only: true, payload: { body: { messages: [{ role: "user", content: "hello known-secret" }], headers: { Authorization: "Basic abc" }, api_key: "hidden", errorMessage: "private failure", text: "Bearer other-secret" } } };
  expect(core.record(event)).toBe(true);
  expect(sink.events[0].payload).toMatchObject({ body: { messages: [{ content: "hello [REDACTED]" }], headers: "[REDACTED]", api_key: "[REDACTED]", errorMessage: "[REDACTED]", text: "Bearer [REDACTED]" } });
  expect(forwarded).toEqual([]);
  expect(core.record({ ...event, local_only: false })).toBe(true);
  expect(forwarded).toHaveLength(1);
  const disabled = setup(); disabled.core.record(event);
  expect(disabled.sink.events[0].payload).toMatchObject({ body: { messages: "[REDACTED]" } });
});
