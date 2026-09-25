import { expect, test } from "bun:test";
import { TelemetryCore } from "../src/core.ts";
import { MemorySink } from "../src/sinks.ts";
import { OtelExporter, projectEvent } from "../src/otel.ts";

test("OTLP receives only persisted redacted canonical events; replay is identical", async () => {
  const received: unknown[] = [];
  const server = Bun.serve({ port: 0, fetch: async request => {
    received.push(await request.json()); return Response.json({});
  } });
  try {
    const sink = new MemorySink();
    const exporter = new OtelExporter({ endpoint: `http://127.0.0.1:${server.port}/v1/traces` });
    const core = new TelemetryCore({ sessionId: "s", runId: "r", recordingId: "c", sink,
      afterWrite: event => { expect(sink.events).toContainEqual(event); exporter.enqueue(event); } });
    core.record({ schema_version: "1.0.0", source: "unrelated", event_type: "custom.event", payload: { authorization: "secret", count: null } });
    await exporter.flush();
    expect(exporter.health).toEqual({ exported: 1, failed: 0, dropped: 0 });
    expect(JSON.stringify(received)).not.toContain("secret");
    expect(received).toMatchObject([{ resourceSpans: [{ scopeSpans: [{ spans: [projectEvent(sink.events[0])] }] }] }]);
    exporter.enqueue(sink.events[0]); await exporter.flush(); expect(received[1]).toEqual(received[0]);
  } finally { await server.stop(true); }
});

test("JSONL failure never exports; exporter failures never invalidate canonical recording", async () => {
  let exported = false;
  const broken = new TelemetryCore({ sessionId: "s", runId: "r", recordingId: "c",
    sink: { write() { throw new Error("disk"); }, flush() {} }, afterWrite: () => { exported = true; } });
  const event = { schema_version: "1.0.0", source: "test", event_type: "test" };
  expect(broken.record(event)).toBe(false); expect(exported).toBe(false);
  const exporter = new OtelExporter({ endpoint: "http://127.0.0.1:1/v1/traces", timeoutMs: 50, maxQueue: 1 });
  const sink = new MemorySink();
  const core = new TelemetryCore({ sessionId: "s", runId: "r", recordingId: "c", sink, afterWrite: e => exporter.enqueue(e) });
  for (let i = 0; i < 10; i++) expect(core.record(event)).toBe(true);
  await exporter.flush();
  expect(sink.events).toHaveLength(10);
  expect(exporter.health.failed + exporter.health.dropped).toBe(10);
});

test("replay cannot export a local-only content record", async () => {
  const sink = new MemorySink();
  const exporter = new OtelExporter({ endpoint: "http://127.0.0.1:1/v1/traces", timeoutMs: 20 });
  const core = new TelemetryCore({ sessionId: "s", runId: "r", recordingId: "c", sink, allowLocalContent: true });
  core.record({ schema_version: "1.0.0", source: "test", event_type: "test.content", local_only: true, content_record: true, payload: { body: { content: "LOCAL ONLY" } } });
  exporter.enqueue(sink.events[0]); await exporter.flush();
  expect(exporter.health).toEqual({ exported: 0, failed: 0, dropped: 0 });
});
