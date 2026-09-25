/** Protocol-only entry point: no Pi runtime, filesystem, or exporter imports. */
export const TELEMETRY_CHANNEL = "experiment:telemetry:v1";
export const SCHEMA_VERSION = "1.0.0";

export type JsonValue = null | boolean | number | string | JsonValue[] | JsonObject;
export interface JsonObject { [key: string]: JsonValue }
export interface Metric {
  name: string;
  /** null means unknown; zero is an observed zero. */
  value: number | null;
  kind?: "gauge" | "counter" | "histogram";
  unit?: string;
  attributes?: JsonObject;
}
export interface TelemetryEvent {
  schema_version: typeof SCHEMA_VERSION;
  source: string;
  event_type: string;
  /** Persist locally only; never forward to derived/export sinks. */
  local_only?: boolean;
  /** Explicitly opted-in content capture; credential redaction still applies. */
  content_record?: boolean;
  /** Optional guard against attributing a delayed event to a new session. */
  session_id?: string;
  correlation?: Record<string, string>;
  payload?: JsonObject;
  metrics?: Metric[];
}
export interface CanonicalEvent extends TelemetryEvent {
  /** Redacted run metadata supplied by the control plane, never inferred by core. */
  run_metadata?: JsonObject;
  event_id: string;
  run_id: string;
  recording_id: string;
  session_id: string;
  sequence: number;
  wall_time: string;
  /** Decimal string: nanoseconds must not lose precision in JSON numbers. */
  monotonic_ns: string;
}
export interface TelemetryBus {
  emit(channel: string, data: unknown): void;
}
export type ProducerEvent = Omit<TelemetryEvent, "schema_version" | "source">;

export function createTelemetryProducer(bus: TelemetryBus, source: string) {
  /** Success means dispatched, not acknowledged or durably persisted. */
  const emit = (event: ProducerEvent): boolean => {
    try {
      bus.emit(TELEMETRY_CHANNEL, { ...event, schema_version: SCHEMA_VERSION, source });
      return true;
    } catch {
      // Telemetry must not interrupt the producer's actual work.
      return false;
    }
  };
  return {
    emit,
    metric: (metric: Metric, correlation?: Record<string, string>): boolean => {
      return emit({ event_type: "metric.sample", metrics: [metric], correlation });
    },
  };
}

/** Optional control channel, separate from persisted producer events. */
export const TELEMETRY_FLUSH_CHANNEL = "experiment:telemetry:flush:v1";
export async function flushTelemetry(bus: TelemetryBus): Promise<void> {
  const pending: Promise<unknown>[] = [];
  try { bus.emit(TELEMETRY_FLUSH_CHANNEL, { waitUntil: (work: Promise<unknown>) => { pending.push(work); } }); }
  catch { /* absent/broken core must remain harmless */ }
  await Promise.allSettled(pending);
}
