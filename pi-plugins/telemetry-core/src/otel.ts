import { createHash } from "node:crypto";
import type { CanonicalEvent } from "./protocol.ts";

export const otelId = (text: string, length: number) => createHash("sha256").update(text).digest("hex").slice(0, length);
/** Generic lossless event projection; no provider semantics or raw usage interpretation. */
export function projectEvent(event: CanonicalEvent) {
  const time = (BigInt(Date.parse(event.wall_time)) * 1_000_000n).toString();
  return {
    traceId: otelId(event.run_id, 32), spanId: otelId(event.event_id, 16), name: event.event_type,
    kind: 1, startTimeUnixNano: time, endTimeUnixNano: time,
    attributes: Object.entries({ "telemetry.event_id": event.event_id, "telemetry.run_id": event.run_id,
      "telemetry.source": event.source, "telemetry.canonical_json": JSON.stringify(event) })
      .map(([key, stringValue]) => ({ key, value: { stringValue } })),
  };
}
export interface OtelSpan {
  traceId: string; spanId: string; parentSpanId?: string; name: string; kind: number;
  startTimeUnixNano: string; endTimeUnixNano: string;
  attributes: { key: string; value: { stringValue: string } }[];
  status?: { code: number; message?: string };
}
export interface OtelOptions {
  project?: (event: CanonicalEvent) => OtelSpan;
  endpoint: string;
  headers?: Record<string, string>;
  maxQueue?: number;
  timeoutMs?: number;
  onError?: (code: string) => void;
}
/** Bounded, fail-open OTLP/HTTP JSON transport. Failed batches remain replayable in JSONL. */
export class OtelExporter {
  private queue: CanonicalEvent[] = [];
  private pending: Promise<void> | undefined;
  readonly health = { exported: 0, failed: 0, dropped: 0 };
  constructor(private options: OtelOptions) {
    const url = new URL(options.endpoint);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) throw new Error("invalid_otel_endpoint");
  }
  enqueue(event: CanonicalEvent) {
    if (event.local_only) return;
    if (this.queue.length >= (this.options.maxQueue ?? 256)) {
      this.health.dropped++; this.report("otel_queue_full"); return;
    }
    this.queue.push(structuredClone(event));
    this.pending ??= this.drain().finally(() => { this.pending = undefined; });
  }
  private report(code: string) { try { this.options.onError?.(code); } catch { /* fail-open */ } }
  private async drain() {
    while (this.queue.length) {
      const batch = this.queue.splice(0, 64);
      try {
        const response = await fetch(this.options.endpoint, {
          method: "POST", headers: { ...this.options.headers, "Content-Type": "application/json" },
          redirect: "error", signal: AbortSignal.timeout(this.options.timeoutMs ?? 2000),
          body: JSON.stringify({ resourceSpans: [{ resource: { attributes: [
            { key: "service.name", value: { stringValue: "pi-telemetry" } },
          ] }, scopeSpans: [{ scope: { name: "telemetry-core", version: "1.0.0" }, spans: batch.map(this.options.project ?? projectEvent) }] }] }),
        });
        if (!response.ok) throw new Error("otel_http_error");
        const result: unknown = await response.json();
        if (result && typeof result === "object" && "partialSuccess" in result) {
          const partial = result.partialSuccess;
          if (partial && typeof partial === "object" && "rejectedSpans" in partial && Number(partial.rejectedSpans) > 0) throw new Error("otel_partial_rejection");
        }
        this.health.exported += batch.length;
      } catch { this.health.failed += batch.length; this.report("otel_export_failed"); }
    }
  }
  async flush() { await this.pending; }
}
