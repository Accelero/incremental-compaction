import { randomUUID } from "node:crypto";
import { SCHEMA_VERSION, type CanonicalEvent, type JsonValue, type JsonObject } from "./protocol.ts";
import { redact, type RedactionOptions } from "./redaction.ts";
import type { TelemetrySink } from "./sinks.ts";
import { validateEvent } from "./validation.ts";

export interface CoreOptions {
  sessionId: string;
  runId: string;
  recordingId: string;
  sink: TelemetrySink;
  afterWrite?: (event: CanonicalEvent) => void;
  metadata?: JsonObject;
  redaction?: RedactionOptions;
  maxEventBytes?: number;
  allowLocalContent?: boolean;
  onError?: (code: string) => void;
}
export class TelemetryCore {
  private sequence = 0;
  private failed = false;
  private started = process.hrtime.bigint();
  readonly health = { accepted: 0, rejected: 0, writeFailures: 0, flushFailures: 0 };
  private readonly metadata?: JsonObject;
  constructor(private readonly options: CoreOptions) {
    if (options.metadata) {
      validateEvent({ schema_version: SCHEMA_VERSION, source: "core", event_type: "metadata", payload: options.metadata });
      this.metadata = redact(JSON.parse(JSON.stringify(options.metadata)) as JsonValue, options.redaction) as JsonObject;
    }
  }

  private report(code: string) {
    try { this.options.onError?.(code); } catch { /* diagnostics are also fail-open */ }
  }
  record(input: unknown): boolean {
    if (this.failed) { this.health.rejected++; return false; }
    let event: CanonicalEvent;
    try {
      validateEvent(input);
      if (input.session_id !== undefined && input.session_id !== this.options.sessionId) {
        throw new Error("session_mismatch");
      }
      // Snapshot at emission time; producers may reuse or mutate their payload afterwards.
      const clean = redact(JSON.parse(JSON.stringify(input)) as JsonValue, { ...this.options.redaction,
        allowContent: input.content_record === true && this.options.allowLocalContent === true });
      event = {
        ...(clean as unknown as typeof input), schema_version: SCHEMA_VERSION,
        ...(this.metadata ? { run_metadata: this.metadata } : {}),
        event_id: `evt_${randomUUID()}`, run_id: this.options.runId,
        recording_id: this.options.recordingId, session_id: this.options.sessionId,
        sequence: this.sequence + 1, wall_time: new Date().toISOString(),
        monotonic_ns: (process.hrtime.bigint() - this.started).toString(),
      };
      if (Buffer.byteLength(JSON.stringify(event)) > (this.options.maxEventBytes ?? 1024 * 1024)) {
        throw new Error("event_too_large");
      }
    } catch {
      this.health.rejected++;
      this.report("event_rejected");
      return false;
    }
    try {
      this.options.sink.write(event);
      this.sequence++;
      this.health.accepted++;
      try { if (!event.local_only) this.options.afterWrite?.(structuredClone(event)); } catch { this.report("derived_sink_failed"); }
      return true;
    } catch {
      // Stop after an I/O failure: the last line may be partial; never append behind it.
      this.failed = true;
      this.health.writeFailures++;
      this.report("jsonl_write_failed");
      return false;
    }
  }
  flush(): boolean {
    try { this.options.sink.flush(); return !this.failed; }
    catch { this.health.flushFailures++; this.report("jsonl_flush_failed"); return false; }
  }
}
