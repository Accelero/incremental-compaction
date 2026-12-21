# Telemetry core

Vanilla Pi extension providing a shared telemetry protocol and session-grouped JSONL recording. Tested against Pi **1.10.0**, with Bun **1.4.2**. Runtime uses Node-compatible APIs; Bun manages development and tests.

For plugin authors, [INTERFACE.md](./INTERFACE.md) defines the producer API, wire schema, lifecycle requirements, examples, and delivery guarantees.

## Run

From the repository root:

```sh
pi -e ./pi-plugins/telemetry-core/index.ts --telemetry-dir ./artifacts/telemetry
```

Load this extension before producer extensions. Producers emit from `session_start` or later, never from their factory. Core records only submitted telemetry; the forthcoming `pi-telemetry` extension will produce Pi model/tool/turn metrics.

Configuration, in precedence order: CLI flag, environment, default.

| Flag | Environment | Default |
| --- | --- | --- |
| `--telemetry-dir` | `PI_TELEMETRY_DIR` | `artifacts/telemetry`, relative to Pi's working directory |
| `--telemetry-run-id` | `PI_TELEMETRY_RUN_ID` | Generated UUID for this recording |
| `--telemetry-disabled` | `PI_TELEMETRY_DISABLED=1` | Enabled; either setting disables recording |
| `--telemetry-fsync` | — | Disabled; enable to sync each event |

`/telemetry-status` shows the destination and accepted/rejected/write-failure/flush-failure counts. Files are created lazily on the first accepted event. Disabled or unused telemetry creates no files.

```text
<telemetry-dir>/
  <encoded-pi-session-id>/
    <encoded-run-id>/
      events.<recording-uuid>.jsonl
```

Resuming, reloading, or forking opens a new recording. Existing files are never truncated or reopened by a new recording. Supply the same run ID to associate recordings with one experiment. `recording_id` identifies each independent sequence and monotonic clock; `sequence` begins at 1 in each recording. Cross-recording consumers must retain that identity rather than treating sequence numbers as globally unique. Directory IDs are percent-encoded to prevent path traversal. Use a telemetry directory owned by the agent user; parent-directory symlinks are not sandboxed by the plugin.

## Producer interface

The `./protocol` package export has no filesystem, Pi runtime, or exporter dependencies. Producers can depend on the local package for this export, or use a relative source import while developing in this repository:

```ts
import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createTelemetryProducer } from "../telemetry-core/src/protocol.ts";

export default function example(pi: ExtensionAPI) {
  const telemetry = createTelemetryProducer(pi.events, "incremental-compaction");

  pi.on("session_start", (_event, ctx) => {
    telemetry.emit({
      event_type: "incremental.aux_call.completed",
      session_id: ctx.sessionManager.getSessionId(),
      correlation: { model_call_id: "call-1", compaction_id: "compact-1" },
      metrics: [
        { name: "aux.input_tokens", value: 1200, unit: "tokens" },
        { name: "aux.reasoning_tokens", value: null, unit: "tokens" },
        { name: "aux.cache_read_tokens", value: 0, unit: "tokens" },
      ],
      payload: { role: "aux_incremental", usage_source: "provider" },
    });
  });
}
```

`telemetry.metric({ name, value, kind?, unit?, attributes? }, correlation?)` emits a `metric.sample` event. Metric names, units, attribute keys, event types, and JSON payload fields are open-ended. Values must be finite numbers or `null`. Kind is `gauge`, `counter`, or `histogram`; each entry is a sample, with no automatic accumulation or aggregation. Producers must document whether a counter sample is a delta or cumulative total. Core is domain-agnostic: producer adapters own token-specific validation and usage normalization, optionally through shared, versioned domain utilities outside core. Analysis owns authoritative cost derivation. Core does not infer or transform usage values beyond configured redaction.

Preserve exact source usage (`pi_usage`, or incremental compaction's existing `usage_reported`) alongside any `usage_normalized` view and mapping provenance. Unknown normalized fields remain `null`; original field presence is preserved in source evidence. A missing normalization mapping does not prevent generic core recording, and core acceptance does not certify benchmark usage completeness.

Without importing the helper, emit `{ schema_version: "1.0.0", source, event_type, payload?, metrics?, correlation?, session_id? }` on `experiment:telemetry:v1`. Unsupported versions and unknown envelope fields are rejected. Domain data belongs in `payload`, `metrics`, or `correlation`. Optional `session_id` guards delayed operations against misattribution. Prefer setting it for asynchronous work.

The bus provides no persistence acknowledgment. The helper's boolean means dispatch succeeded; it does not mean core was installed or the event was recorded. Listener failures are caught to preserve producer behavior.

## Data handling and failure behavior

Each event is validated, snapshotted, redacted and enriched with schema version, event/run/recording/session IDs, sequence, wall-clock time and elapsed monotonic nanoseconds. Nanoseconds are decimal strings to avoid JSON number precision loss. Events over 1 MiB and payloads deeper than 32 levels are rejected. Non-JSON values, cycles, infinities and NaNs are rejected rather than silently converted.

Default redaction removes common credential keys, environment maps and common conversation fields, plus bearer credentials in strings. `PI_TELEMETRY_REDACT_KEYS` adds comma-separated case-insensitive keys. Values from environment variables whose names contain KEY, TOKEN, SECRET, PASSWORD or CREDENTIAL are replaced in string values. Redaction is defense in depth, not a classifier for arbitrary private text: producers must allowlist telemetry fields and omit private prompts, task text and tool output. Do not put secrets in field names, identifiers, metric names or output paths.

Writes use synchronous append with restrictive permissions (new files 0600, directories 0700). This intentionally adds disk latency to event emission; overhead must be measured before benchmarks. Default writes reach the OS before the bus handler returns; session shutdown calls `fsync`. With `--telemetry-fsync`, every event is synced, including events from producer shutdown handlers that execute after core's own handler. No user-space write queue or file descriptor remains open between events.

Invalid events are rejected. A write failure marks the recording failed and stops subsequent writes, preserving any complete prefix and possible partial final line. Diagnostics contain fixed error codes rather than payloads or filesystem error strings, and appear at most once per error code. Core remains fail-open; `/telemetry-status` exposes failure counts. A process crash can leave a partial final line, and default mode cannot promise survival of power loss. Consumers should retain the original evidence and parse only complete lines when recovering an interrupted file.

## Development and scope

Run `bun install --frozen-lockfile` and `bun run check` from the repository root for the full lint, type-check, and test gate used by CI. The commands below remain available for standalone plugin type checking and tests:

```sh
cd pi-plugins/telemetry-core
bun install --frozen-lockfile
bun run check
bun test
```

Tests cover protocol validation, arbitrary metrics, ordering, redaction, JSONL writes, session separation, reloads, disabled mode and sink failures. A keyless contract test loads the actual extension through pinned Pi's resource loader and lifecycle runner, with a synthetic producer and no API request.

This is the first working portion of M1/M2. OTEL, generated generic JSON Schema, strict benchmark-required mode, manifests, compression, recovery tooling and Docker qualification remain planned. Provider-specific schemas and normalization are producer/shared-domain work, not missing core features. The synchronous sink interface is an internal persistence boundary; a later OTEL adapter must enqueue asynchronous export only after canonical append succeeds. Domain export projections consume normalized producer fields without interpreting raw Pi/provider usage inside core.

## OTLP integration slice (2026-09-21)

`--telemetry-otel-endpoint http://127.0.0.1:4318/v1/traces` (or
`PI_TELEMETRY_OTEL_ENDPOINT`) enables OTLP/HTTP JSON export after canonical append.
Disabled telemetry disables both sinks. The bounded queue holds 256 waiting events,
sends batches of up to 64, and times out each request after 2 seconds. There are no
automatic retries; failed/dropped counts are visible in `/telemetry-status` and
fixed diagnostics go to stderr. Export failure leaves JSONL recording operational.
Replay with `bun scripts/replay-otel.mjs URL events.jsonl` from the repository root.

This first projection produces one zero-duration generic span per canonical event,
with deterministic trace/span IDs, source/run/event attributes and the full redacted
canonical event in `telemetry.canonical_json`. It preserves nulls and exact source
usage without interpreting provider semantics. It does **not** yet construct nested
generation spans, expose Langfuse usage attributes, or qualify Langfuse ingestion.
Backend attribute-size limits can truncate large canonical JSON attributes; JSONL
remains authoritative. This supersedes the earlier statement that OTEL is absent;
full M6 qualification remains open.

Producers emitting during shutdown should await `flushTelemetry(pi.events)` after
their final event. Core's own shutdown hook runs before later producer hooks and
cannot flush events that have not yet been emitted. The optional control channel
`experiment:telemetry:flush:v1` carries a `waitUntil(Promise)` callback, not a
canonical event. With no core, it resolves without doing I/O. Pi telemetry uses it
for its final `session.ended` event. Abrupt process termination still requires replay.

### Experiment metadata and domain projection

`PI_TELEMETRY_METADATA_FILE` points to a generic JSON object attached, after
validation/redaction, as canonical `run_metadata`. It is core-owned and snapshotted
at recording initialization. Producers cannot supply this envelope field.
`PI_TELEMETRY_OTEL_HEADERS` is a JSON object of transport headers, held only in memory.
`PI_TELEMETRY_OTEL_PROJECTION` is an explicit trusted module path exporting
`projectEvent(CanonicalEvent): OtelSpan`. Its implementation remains outside core;
without it the generic projection is unchanged. Initialization/export errors remain
fail-open. The container runner uses these options for Langfuse experiment grouping
and the Pi-domain generation/tool projection described in docker/README.md.
