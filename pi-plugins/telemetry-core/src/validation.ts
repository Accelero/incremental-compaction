import { SCHEMA_VERSION, type TelemetryEvent } from "./protocol.ts";

const envelopeKeys = new Set([
  "schema_version", "source", "event_type", "session_id", "correlation", "payload", "metrics", "local_only", "content_record",
]);
function object(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}
function label(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 256;
}
function json(value: unknown, seen = new Set<object>(), depth = 0): boolean {
  if (depth > 32) return false;
  if (value === null || typeof value === "string" || typeof value === "boolean") return true;
  if (typeof value === "number") return Number.isFinite(value);
  if (typeof value !== "object" || seen.has(value)) return false;
  seen.add(value);
  const valid = Array.isArray(value)
    ? Array.from(value).every(v => json(v, seen, depth + 1))
    : object(value) && Object.values(value).every(v => json(v, seen, depth + 1));
  seen.delete(value);
  return valid;
}

/** Unknown domain names/payload fields are supported; unknown envelope fields are rejected. */
export function validateEvent(value: unknown): asserts value is TelemetryEvent {
  if (!object(value) || Object.keys(value).some(key => !envelopeKeys.has(key))
    || value.schema_version !== SCHEMA_VERSION || !label(value.source) || !label(value.event_type)
    || (value.local_only !== undefined && typeof value.local_only !== "boolean")
    || (value.content_record !== undefined && typeof value.content_record !== "boolean")
    || (value.session_id !== undefined && !label(value.session_id))
    || (value.payload !== undefined && (!object(value.payload) || !json(value.payload)))
    || (value.correlation !== undefined && (!object(value.correlation)
      || !Object.entries(value.correlation).every(([k, v]) => label(k) && label(v))))) {
    throw new Error("invalid_event");
  }
  if (value.metrics !== undefined) {
    if (!Array.isArray(value.metrics) || !value.metrics.every(metric => object(metric)
      && Object.keys(metric).every(k => ["name", "value", "kind", "unit", "attributes"].includes(k))
      && label(metric.name)
      && (metric.value === null || (typeof metric.value === "number" && Number.isFinite(metric.value)))
      && (metric.kind === undefined || ["gauge", "counter", "histogram"].includes(metric.kind as string))
      && (metric.unit === undefined || label(metric.unit))
      && (metric.attributes === undefined || (object(metric.attributes) && json(metric.attributes))))) {
      throw new Error("invalid_metrics");
    }
  }
}
