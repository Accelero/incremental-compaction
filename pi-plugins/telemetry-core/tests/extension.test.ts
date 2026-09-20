import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import extension, { pathId } from "../index.ts";
import { createTelemetryProducer, TELEMETRY_CHANNEL } from "../src/protocol.ts";

const dirs: string[] = [];
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });
function harness(disabled = false) {
  const dir = mkdtempSync(join(tmpdir(), "pi-telemetry-extension-")); dirs.push(dir);
  const handlers = new Map<string, (event: unknown, ctx: any) => unknown>();
  const listeners = new Map<string, Set<(data: unknown) => void>>();
  const flags: Record<string, string | boolean> = { "telemetry-dir": dir, "telemetry-run-id": "run", "telemetry-disabled": disabled };
  const bus = {
    emit(channel: string, data: unknown) { for (const fn of listeners.get(channel) ?? []) fn(data); },
    on(channel: string, fn: (data: unknown) => void) {
      if (!listeners.has(channel)) listeners.set(channel, new Set());
      listeners.get(channel)!.add(fn);
      return () => { listeners.get(channel)?.delete(fn); };
    },
  };
  extension({ events: bus, registerFlag() {}, getFlag: (key: string) => flags[key],
    on: (name: string, fn: any) => handlers.set(name, fn), registerCommand() {} } as never);
  const start = (id: string) => handlers.get("session_start")!({}, {
    cwd: dir, hasUI: false, sessionManager: { getSessionId: () => id },
  });
  const files = () => readdirSync(dir, { recursive: true }).filter(p => String(p).endsWith(".jsonl")).map(p => join(dir, String(p)));
  return { dir, start, files, bus, handlers, listeners, producer: createTelemetryProducer(bus, "fixture") };
}

test("sessions and resumed recordings are isolated while sharing an explicit run ID", () => {
  const h = harness();
  h.start("session-a");
  h.producer.metric({ name: "custom.tokens", value: 42 });
  h.handlers.get("session_shutdown")!({}, {});
  // Later shutdown producers are still captured before Pi disposes the scoped bus.
  h.producer.emit({ event_type: "producer.stopped" });
  h.start("session-b"); h.producer.metric({ name: "custom.tokens", value: 7 });
  h.start("session-a"); h.producer.metric({ name: "custom.tokens", value: 9 });
  h.handlers.get("session_shutdown")!({}, {});
  expect(h.files()).toHaveLength(3);
  const rows = h.files().flatMap(path => readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line)));
  expect(rows).toHaveLength(4);
  expect(rows.filter(e => e.session_id === "session-a")).toHaveLength(3);
  expect(new Set(rows.map(e => e.recording_id)).size).toBe(3);
  expect(h.listeners.get(TELEMETRY_CHANNEL)?.size).toBe(1);
});

test("disabled telemetry and emission before startup create no files", () => {
  const h = harness(true);
  h.producer.metric({ name: "before", value: 1 });
  h.start("session"); h.producer.metric({ name: "disabled", value: 1 });
  h.handlers.get("session_shutdown")!({}, {});
  expect(h.files()).toEqual([]);
  expect(h.listeners.get(TELEMETRY_CHANNEL)?.size ?? 0).toBe(0);
});

test("path identifiers cannot traverse out of their session directory", () => {
  expect(pathId("../../outside")).toBe("%2E%2E%2F%2E%2E%2Foutside");
  expect(pathId("..")).toBe("%2E%2E");
  expect(() => pathId("")).toThrow();
  expect(() => pathId("x".repeat(121))).toThrow();
});
