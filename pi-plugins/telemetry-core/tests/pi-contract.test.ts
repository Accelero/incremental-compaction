import { expect, test } from "bun:test";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createEventBus, DefaultResourceLoader, ExtensionRunner, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
import { createTelemetryProducer, TELEMETRY_CHANNEL } from "../src/protocol.ts";

test("pinned Pi loads the extension and records producer lifecycle events without a model request", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "pi-telemetry-contract-"));
  const bus = createEventBus();
  try {
    const loader = new DefaultResourceLoader({
      cwd, agentDir: join(cwd, "agent"), eventBus: bus,
      settingsManager: SettingsManager.inMemory(),
      noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true,
      additionalExtensionPaths: [resolve(import.meta.dir, "../index.ts")],
      extensionFactories: [pi => {
        const producer = createTelemetryProducer(pi.events, "contract-producer");
        pi.on("session_start", () => { producer.metric({ name: "aux.input_tokens", value: 123, unit: "tokens" }); });
        pi.on("session_shutdown", () => { producer.emit({ event_type: "fixture.finished", payload: { success: true } }); });
      }],
    });
    await loader.reload();
    const loaded = loader.getExtensions();
    expect(loaded.errors).toEqual([]);
    expect(loaded.extensions).toHaveLength(2);
    loaded.runtime.flagValues.set("telemetry-dir", join(cwd, "telemetry"));
    const manager = SessionManager.inMemory(cwd);
    // This contract exercises loader, event bus, context and lifecycle, not model access.
    const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, cwd, manager, {} as never);
    const errors: unknown[] = [];
    runner.onError(error => errors.push(error));
    await runner.emit({ type: "session_start", reason: "startup" });
    await runner.emit({ type: "session_shutdown", reason: "quit" });
    loaded.runtime.invalidate();
    expect(errors).toEqual([]);
    const files = readdirSync(join(cwd, "telemetry"), { recursive: true }).filter(p => String(p).endsWith(".jsonl"));
    expect(files).toHaveLength(1);
    const path = join(cwd, "telemetry", String(files[0]));
    const rows = readFileSync(path, "utf8").trim().split("\n").map(line => JSON.parse(line));
    expect(rows.map(row => row.event_type)).toEqual(["metric.sample", "fixture.finished"]);
    expect(rows[0].metrics[0].value).toBe(123);
    expect(rows[0].session_id).toBe(manager.getSessionId());
    bus.emit(TELEMETRY_CHANNEL, { anything: "stale runtime should be unsubscribed" });
    expect(readFileSync(path, "utf8").trim().split("\n")).toHaveLength(2);
  } finally {
    bus.clear();
    rmSync(cwd, { recursive: true, force: true });
  }
});
