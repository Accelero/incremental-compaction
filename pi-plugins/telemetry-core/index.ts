import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { randomUUID } from "node:crypto";
import { resolve, join } from "node:path";
import { TelemetryCore } from "./src/core.ts";
import { TELEMETRY_CHANNEL } from "./src/protocol.ts";
import { JsonlSink } from "./src/sinks.ts";

/** Encode the entire ID as a safe single path component, including dot-only IDs. */
export function pathId(id: string): string {
  if (!id || id.length > 120) throw new Error("invalid_path_id");
  return encodeURIComponent(id).replace(/\./g, "%2E");
}

export default function telemetryCore(pi: ExtensionAPI) {
  pi.registerFlag("telemetry-dir", { type: "string", description: "Session-grouped JSONL output directory" });
  pi.registerFlag("telemetry-run-id", { type: "string", description: "Experiment run ID (default: generated UUID)" });
  pi.registerFlag("telemetry-disabled", { type: "boolean", description: "Disable all telemetry recording", default: false });
  pi.registerFlag("telemetry-fsync", { type: "boolean", description: "fsync every event (higher durability and overhead)", default: false });

  let core: TelemetryCore | undefined;
  let unsubscribe: (() => void) | undefined;
  const reported = new Set<string>();
  const report = (code: string) => {
    if (reported.has(code)) return;
    reported.add(code);
    // Do not print payloads, environment values, or filesystem error messages.
    process.stderr.write(`[telemetry-core] ${code}; inspect /telemetry-status\n`);
  };
  let outputPath: string | undefined;
  let status = "waiting_for_session";
  pi.on("session_start", (_event, ctx) => {
    core?.flush();
    unsubscribe?.();
    core = undefined;
    outputPath = undefined;
    reported.clear();
    if (pi.getFlag("telemetry-disabled") === true || process.env.PI_TELEMETRY_DISABLED === "1") {
      status = "disabled";
      return;
    }
    try {
      const sessionId = ctx.sessionManager.getSessionId();
      const runId = String(pi.getFlag("telemetry-run-id") ?? process.env.PI_TELEMETRY_RUN_ID ?? randomUUID());
      const recordingId = randomUUID();
      const root = String(pi.getFlag("telemetry-dir") ?? process.env.PI_TELEMETRY_DIR ?? "artifacts/telemetry");
      outputPath = join(resolve(ctx.cwd, root), pathId(sessionId), pathId(runId), `events.${recordingId}.jsonl`);
      core = new TelemetryCore({
        sessionId, runId, recordingId,
        sink: new JsonlSink(outputPath, pi.getFlag("telemetry-fsync") === true),
        redaction: {
          keys: (process.env.PI_TELEMETRY_REDACT_KEYS ?? "").split(",").filter(Boolean),
          values: Object.entries(process.env)
            .flatMap(([key, value]) => /(?:KEY|TOKEN|SECRET|PASSWORD|CREDENTIAL)/i.test(key) && value ? [value] : []),
        },
        onError: report,
      });
      // Factories register before session_start; load core before producer extensions.
      unsubscribe = pi.events.on(TELEMETRY_CHANNEL, data => { core?.record(data); });
      status = "ready";
    } catch {
      status = "initialization_failed";
      report(status);
    }
  });
  pi.on("session_shutdown", () => {
    core?.flush();
    // Pi tears down the scoped bus subscription. Keep it alive for later shutdown
    // handlers: writes are synchronous and keep no file descriptors open.
  });
  pi.registerCommand("telemetry-status", {
    description: "Show local telemetry destination and recording health",
    handler: (_args, ctx) => {
      const message = JSON.stringify({ status, path: outputPath, ...core?.health });
      if (ctx.hasUI) ctx.ui.notify(message, "info");
      else process.stderr.write(message + "\n");
      return Promise.resolve();
    },
  });
}
