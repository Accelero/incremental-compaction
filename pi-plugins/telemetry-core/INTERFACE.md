# Telemetry core integration interface

This document describes the implemented interface in telemetry-core **0.1.0**, tested with Pi **1.10.0**. It is intended for authors of `pi-telemetry`, `incremental-compaction`, and other producer extensions. The executable type definitions are in [src/protocol.ts](./src/protocol.ts); runtime validation is in [src/validation.ts](./src/validation.ts).

## Integration boundary

Producers submit events through Pi's shared `pi.events` bus. Telemetry-core validates, snapshots, redacts, enriches, and appends accepted events to JSONL. Producers do not write telemetry files or call the core instance or its sinks.

Core is domain-agnostic: validation covers generic envelope/metric structure, not provider-specific tokens, model roles, usage completeness, or pricing. Plugins do not need LLM usage fields to integrate. Producer adapters own domain interpretation and may share pure, versioned usage schemas/mapping utilities outside core. Analysis owns authoritative cost derivation; the benchmark runner enforces domain completeness gates. Future OTEL transport remains generic, with modular domain projections over producer-supplied fields.

| Contract | Value |
| --- | --- |
| Event-bus channel | `experiment:telemetry:v1` |
| Required schema version | `1.0.0` (exact match) |
| Protocol package export | `@incremental-compaction/telemetry-core/protocol` |
| Producer factory | `createTelemetryProducer(bus, source)` |
| Runtime dependency | Pi's event bus; core need not be enabled or loaded |
| Delivery acknowledgment | None |

Load telemetry-core before producer extensions. Create producer helpers in the extension factory, but emit only from `session_start` or later. Core subscribes during its `session_start` handler, so earlier events are not buffered or replayed.

There must be one active telemetry-core instance per Pi runtime to avoid duplicate recording. Pi removes its scoped bus subscriptions when that runtime is disposed. Reloading, resuming, creating, or forking a session establishes a new recording.

## Importing and packaging

When the local package is installed as a producer dependency, use its protocol-only export:

```ts
import {
  createTelemetryProducer,
  SCHEMA_VERSION,
  TELEMETRY_CHANNEL,
  type ProducerEvent,
  type Metric,
} from "@incremental-compaction/telemetry-core/protocol";
```

This package is currently private to the repository; it is not a published registry dependency. For a sibling extension's root `index.ts`, the equivalent development import is:

```ts
import { createTelemetryProducer } from "../telemetry-core/src/protocol.ts";
```

The helper module performs no filesystem I/O, registers no hooks, and loads no Pi runtime or exporters. Importing it does not activate the core extension. The module must still be resolvable at import time: optional telemetry means the core **extension** can be absent, not that an unresolved static package import will work. Independently distributed producers can bundle the protocol helper or implement the small wire contract below.

## Producer API

The factory accepts a structural bus interface and a stable producer name:

```ts
interface TelemetryBus {
  emit(channel: string, data: unknown): void;
}

// Return shape of createTelemetryProducer(bus, source):
interface TelemetryProducer {
  emit(event: ProducerEvent): boolean;
  metric(metric: Metric, correlation?: Record<string, string>): boolean;
}
```

`TelemetryProducer` above describes the inferred return type; it is not currently a named package export. The exported types are `TelemetryBus`, `TelemetryEvent`, `ProducerEvent`, `Metric`, `CanonicalEvent`, `JsonObject`, and `JsonValue`.

`emit` supplies `schema_version` and `source` automatically. `metric` is shorthand for an event with `event_type: "metric.sample"` and a one-element `metrics` array. Both functions can be destructured without binding `this`.

Both return `true` if the bus call returned normally and `false` if it threw. **Neither return value acknowledges persistence.** A return value of `true` also occurs when core is absent, disabled, rejects the event, or encounters an internally handled write failure. Do not retry based on this value: there are no delivery IDs, acknowledgments, or deduplication semantics for producer retries.

The helper does not validate events itself. TypeScript catches many construction mistakes; core performs runtime validation when it receives events.

## Event schema

The wire event has the following fields. A `ProducerEvent` omits `schema_version` and `source`, which the helper supplies.

| Field | Type | Required | Meaning |
| --- | --- | --- | --- |
| `schema_version` | Literal `"1.0.0"` | Yes on wire | Protocol compatibility |
| `source` | String | Yes on wire | Producer name, e.g. `incremental-compaction` |
| `event_type` | String | Yes | Domain event, e.g. `incremental.aux_call.completed` |
| `session_id` | String | No | Must equal the current Pi session ID when present |
| `correlation` | Object of string values | No | Operation IDs, such as `turn_id`, `model_call_id`, `tool_call_id`, `compaction_id`, `capsule_id`, or `retrieval_id` |
| `payload` | JSON object | No | Arbitrary domain data |
| `metrics` | Array of `Metric` | No | Zero or more metric samples |

Source, event type, session ID, correlation keys/values, metric names, and metric units must each contain 1–256 JavaScript string code units. Custom event types and correlation names do not require registration.

Only these top-level fields are accepted. Do not submit `run_id`, `event_id`, `sequence`, timestamps, or correlation IDs directly at the top level. Core owns canonical metadata; operation IDs belong under `correlation`. Unknown top-level fields and unsupported schema versions are rejected.

Payloads and metric attributes support strings, finite numbers, booleans, `null`, arrays, and plain JSON objects. Omit optional properties instead of placing `undefined` inside payloads or attributes. Functions, `bigint`, `Date`, class instances, cycles, `NaN`, and infinities are unsupported. Convert dates explicitly to ISO strings and large exact integers to decimal strings.

Nested payload/attribute values are limited to depth 32. The serialized, redacted canonical event is limited to 1 MiB by the extension's default configuration. Large transcripts and tool results should remain external artifacts, referenced by non-sensitive artifact IDs.

## Metric schema and semantics

```ts
interface Metric {
  name: string;
  value: number | null;
  kind?: "gauge" | "counter" | "histogram";
  unit?: string;
  attributes?: JsonObject;
}
```

Only the fields above are accepted on each metric. Metric names and units are open-ended; examples include `aux.input_tokens` / `tokens`, `tool.duration` / `ms`, and `context.fraction` / `ratio`.

- `null` means unknown or unavailable. Zero means an observed zero.
- Core accepts finite numeric samples, including fractions and negative values. Domain-specific constraints, such as nonnegative integer token counts, are the producer's responsibility.
- `kind` is optional descriptive metadata. Core neither defaults it nor aggregates samples into counters, histograms, buckets, or totals.
- A producer must document whether a counter value is a delta or a cumulative total, including its reset scope. Prefer explicit names such as `tools.failed.delta` and `tools.failed.total`.
- Use attributes for labels such as model, provider, role, or strategy. Use correlation for operation identity.
- Core does not calculate costs, normalize provider usage, infer cache misses, or reconcile totals. Avoid counting the same usage once in an event and again as an independent usage record downstream.

For model usage, preserve the exact Pi source object in the producer's documented payload field (`pi_usage`, or incremental compaction's current `usage_reported`). Do not replace it with normalized values. An optional `usage_normalized` view should include source and mapping-version provenance, with `null` for unknown fields; these are domain conventions, not new required envelope fields. When no verified mapping exists, retain the source evidence and leave normalization unavailable. Reuse shared domain utilities across main and auxiliary producers to avoid divergent accounting. Existing integrations without mapping versions remain generic valid events, but must not be presented as a verified normalized contract. Exact Pi usage is not the same as a raw provider response.

The `metric` shorthand cannot attach `session_id` or a payload. Use `emit({ event_type: "metric.sample", session_id, metrics: [...] })` when those are needed.

## Example: instrument an auxiliary operation

The following helper belongs in a producer extension. It wraps an existing operation; metric values come from that operation's provider mapping, not from telemetry-core.

```ts
import { randomUUID } from "node:crypto";
import { createTelemetryProducer, type TelemetryBus } from "../telemetry-core/src/protocol.ts";

interface AuxiliaryResult {
  inputTokens: number | null;
  outputTokens: number | null;
  reasoningTokens: number | null;
  cacheReadTokens: number | null;
}

export async function observeAuxiliaryCall<T extends AuxiliaryResult>(
  bus: TelemetryBus,
  sessionId: string,
  compactionId: string,
  operation: () => Promise<T>,
): Promise<T> {
  const telemetry = createTelemetryProducer(bus, "incremental-compaction");
  const correlation = {
    model_call_id: randomUUID(),
    compaction_id: compactionId,
  };
  const common = { session_id: sessionId, correlation };
  telemetry.emit({ ...common, event_type: "incremental.aux_call.started" });

  try {
    const result = await operation();
    telemetry.emit({
      ...common,
      event_type: "incremental.aux_call.completed",
      payload: { role: "aux_incremental" },
      metrics: [
        { name: "aux.input_tokens", value: result.inputTokens, unit: "tokens" },
        { name: "aux.output_tokens", value: result.outputTokens, unit: "tokens" },
        { name: "aux.reasoning_tokens", value: result.reasoningTokens, unit: "tokens" },
        { name: "aux.cache_read_tokens", value: result.cacheReadTokens, unit: "tokens" },
      ],
    });
    return result;
  } catch (error) {
    telemetry.emit({
      ...common,
      event_type: "incremental.aux_call.failed",
      payload: { error_code: "aux_operation_failed" },
    });
    throw error;
  }
}
```

Call this with `pi.events` and the session ID captured from `ctx.sessionManager.getSessionId()` **before** starting the asynchronous operation. Reuse the same operation IDs for its start and terminal event. A session mismatch is rejected rather than silently attributed to another session. Emission through an invalidated Pi runtime may throw at the bus boundary; the helper catches it. Producers must manage their own operation cancellation and must not rely on telemetry to keep the old runtime alive.

The example deliberately preserves the operation's result or error. Failure payloads should use stable, allowlisted error codes; arbitrary exception messages may contain private data.

## Direct bus emission

A producer that does not import the helper may emit the same wire object directly:

```ts
try {
  pi.events.emit("experiment:telemetry:v1", {
    schema_version: "1.0.0",
    source: "pi-telemetry",
    event_type: "tool.completed",
    session_id: ctx.sessionManager.getSessionId(),
    correlation: { tool_call_id: "tool-123" },
    payload: { tool_name: "bash", failed: false },
    metrics: [{ name: "tool.duration", value: 42, unit: "ms" }],
  });
} catch {
  // Telemetry must not change the tool's outcome.
}
```

This is a fragment for a Pi lifecycle/tool handler with `pi` and `ctx` in scope. The values are illustrative. These domain names are conventions, not built-in Pi hook mappings or domain validators.

## Canonical JSONL output

Core retains the producer fields after redaction and adds or replaces these fields:

| Field | Meaning |
| --- | --- |
| `event_id` | Unique `evt_`-prefixed UUID for this accepted event |
| `run_id` | Configured experiment run ID, or a generated UUID |
| `recording_id` | New UUID for each initialized recording |
| `session_id` | Pi's current session ID |
| `sequence` | Starts at 1 and advances after successful appends within this recording |
| `wall_time` | Core receipt-time ISO timestamp; not the original provider timestamp |
| `monotonic_ns` | Elapsed nanoseconds from recording initialization as a decimal string |

Rejected events do not consume sequence numbers. Use `(recording_id, sequence)` to order events within a recording; sequences and monotonic clocks do not establish a global order across recordings or processes. Store original operation timestamps in the payload if needed. A repeated producer emission is a new event, even if its operation IDs match an earlier event.

Output layout:

```text
<base>/<encoded-session-id>/<encoded-run-id>/events.<recording-id>.jsonl
```

Each line is one JSON object followed by a newline. Files are created on the first accepted event, with append-only writes and no overwrite of existing recordings. Session and run path IDs are percent-encoded; the current path helper additionally requires nonempty IDs of at most 120 JavaScript string code units. Long encoded IDs can still encounter filesystem component limits. Use short, non-sensitive IDs such as UUIDs.

## Configuration and diagnostics

| Setting | Configuration |
| --- | --- |
| Base output directory | `--telemetry-dir`, then `PI_TELEMETRY_DIR`, then `artifacts/telemetry` relative to Pi's working directory |
| Run identity | `--telemetry-run-id`, then `PI_TELEMETRY_RUN_ID`, then a generated UUID |
| Disable recording | `--telemetry-disabled` or `PI_TELEMETRY_DISABLED=1`; either disables it |
| Sync each append | `--telemetry-fsync`; disabled by default |
| Additional redacted keys | `PI_TELEMETRY_REDACT_KEYS`, comma-separated, case-insensitive exact key matches |

Configuration is read at session initialization. Producers should not alter these settings or choose their own telemetry destinations. Use a fixed run ID to associate multiple session recordings with one experiment.

`/telemetry-status` reports `status`, the planned file `path`, and counters: `accepted`, `rejected`, `writeFailures`, and `flushFailures`. Status values are `waiting_for_session`, `disabled`, `ready`, and `initialization_failed`. **`ready` means initialization succeeded, not that every event was persisted.** Inspect the failure/rejection counters as well. In disabled or initialization-failed states some fields may be omitted. This command is for diagnostics; there is no public programmatic health-query or flush protocol for producers.

## Redaction and failure guarantees

Producers must submit allowlisted telemetry. By default, do not submit private prompts or raw conversation/tool content. The explicit content-recording mode below is an opt-in exception for authorized benchmark evidence. Never submit credentials or environment dumps. Redaction is applied before writing, including to nested payloads and attributes; common sensitive keys are replaced with `"[REDACTED]"`. Numeric or null `input`/`output` fields are retained, while textual/object values under those keys are redacted. String values matching known credential environment values or bearer patterns are also sanitized. See [src/redaction.ts](./src/redaction.ts) for the exact policy. Do not put sensitive data in field names, identifiers, metric names, or paths.

Writes are synchronous: the producer's bus call incurs validation and disk-write time. There is no asynchronous buffer or backpressure API. Successful appends reach the OS before the listener returns. Default mode syncs during core's shutdown handler; use `--telemetry-fsync` when every event, including later producer shutdown events, must request a sync before returning. The plugin does not promise transactional or exactly-once delivery.

Invalid events are rejected and recording continues. An append failure stops subsequent writes to that recording because its final line may be partial. Core handles these failures without throwing into producers and emits fixed diagnostic codes to stderr, at most once per code per initialization. Interrupted logs may have a partial final line; preserve the source and recover only complete lines.

There is no strict benchmark-required mode, terminal manifest, automatic compression, OTEL exporter, runtime sink-registration API, or generated generic JSON Schema yet. Provider usage adapters and domain schemas are deliberately outside core's responsibility. The internal `TelemetrySink` interface is for core implementation and testing, not a cross-plugin integration API.

## Producer integration checklist

- Load core first, emit after initialization, and verify enabled and disabled behavior.
- Keep a stable producer name and document each domain event and metric's units/meaning.
- Capture session identity before asynchronous work and correlate each operation's events.
- Preserve unknown usage as `null`; do not fabricate zeros or independently recount the same request.
- Avoid private payloads and keep event size bounded.
- Confirm emitted JSONL and health counters in a test; dispatch success alone is insufficient.
- Run `bun run check` from the repository root. Existing examples of contract testing are in [tests/pi-contract.test.ts](./tests/pi-contract.test.ts) and [tests/extension.test.ts](./tests/extension.test.ts).

### Optional flush control (2026-09-21)

The protocol now exports `flushTelemetry(bus): Promise<void>`. Await it after a
producer's final shutdown emission. It sends a request on
`experiment:telemetry:flush:v1`; core synchronously flushes JSONL and supplies its
pending export promise through the request's `waitUntil` callback. This control
request is not persisted. Absent/disabled core is a no-op; failures remain fail-open.
It is not a delivery acknowledgment or a benchmark eligibility gate. The earlier
statements that no flush protocol or OTEL exporter exists are superseded by this
addition and the OTLP integration section of README.md.

### Opt-in content records

Two optional envelope booleans are supported: `content_record` marks explicitly
requested content evidence; `local_only` prevents forwarding to any derived sink.
Local-only events remain excluded when JSONL is replayed through `OtelExporter`.
Set `PI_TELEMETRY_RECORD_CONTENTS=1` to permit content fields on content records.
Without it the normal content redaction applies. Credentials, headers, raw error
messages, known secret values and common credential patterns are always redacted.
`PI_TELEMETRY_REDACT_VALUES_FILE` may point to a private JSON string array of extra
secret values (the runner uses a transient file for imported credentials).
Content-enabled recordings allow 16 MiB per canonical event; larger events are
rejected and reported by the existing health mechanism, not truncated.

Pi producers opt into capture with `PI_TELEMETRY_RECORD_CONTENTS=1`, and mark their
content events local-only unless `PI_TELEMETRY_EXPORT_CONTENTS=1` is also set.
These are producer policies; core does not interpret message/model semantics.
