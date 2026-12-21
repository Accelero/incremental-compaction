# Pi telemetry adapter

A standalone, metadata-only-by-default vanilla Pi extension targeting **Pi 1.10.0**.
It emits producer events through `pi.events` on `experiment:telemetry:v1`.
It does not open files, write session entries, change messages, intercept tools,
or implement a telemetry sink. Load `telemetry-core` first to record events.

```sh
pi -e ./pi-plugins/telemetry-core/index.ts -e ./pi-plugins/pi-telemetry/index.ts \
  --telemetry-dir ./artifacts/telemetry
# Explicitly disable collection:
pi -e ./pi-plugins/pi-telemetry/index.ts --pi-telemetry=false

cd pi-plugins/pi-telemetry
bun install --frozen-lockfile
bun run check
bun test
```

The default export registers the flag and hooks. `registerTelemetry(pi, options)`
also supports an explicit `enabled` boolean (or predicate) and injectable ID and
monotonic-clock functions for embedding/tests. No events are emitted at factory
registration. An absent core has no subscribers; disabled collection performs no
measurements. Instrumentation and synchronous bus errors are swallowed without
returning interception results to Pi. The actual Pi bus isolates subscriber
failures. Only core's protocol-only package export is imported at runtime; the core extension and
its sinks are not loaded by that import.

## Core integration

The adapter depends on `@incremental-compaction/telemetry-core/protocol` and uses
`createTelemetryProducer`. Its local `src/protocol.ts` contains only adapter event
names and internal correlation types, not a competing producer envelope.
Core supplies `schema_version` and `source`; the adapter supplies `event_type`,
`session_id`, `correlation`, and a JSON-safe `payload`. Unknown optional IDs are
omitted rather than serialized as `undefined`. Core rejects unknown envelope
fields, so operation IDs are nested under `correlation`.

`correlation.operation_id` selects tool, compaction, model call, turn, agent, then
session. Native Pi tool and session IDs are retained; generated IDs use UUIDs.
Pi's turn index is retained separately because it may restart between agent loops.
Counters are monotonic within an adapter instance. Core supplies canonical event,
run and recording IDs, timestamps, ordering, redaction, and JSONL persistence.
The pair `(recording_id, sequence)` identifies ordering across reloads.

Install dependencies from the root for repository checks, or inside this plugin
for standalone checks. The local `file:../telemetry-core` dependency installs the
protocol package; enabling its extension remains an independent choice. Only load
the core extension when recording is wanted, and load it before this adapter.

The integration test loads both real extensions into pinned Pi, runs a keyless
fake provider, and checks each emitted event against its canonical JSONL row.
It verifies session startup and shutdown, exact usage, correlation, and ordering.
Unit fixtures also pass through core validation and its in-memory sink. Core
schema acceptance is tested for every emitted event, including tool and compaction
failures. Disabling either extension or omitting core preserves native Pi events
and assistant results and creates no telemetry files.

Usage ownership is resolved by [ARC.md](../../ARC.md): this adapter owns Pi
usage interpretation, [shared/usage](../../shared/usage/README.md) supplies the
pure versioned mapping, core preserves events, and analysis computes authoritative
costs. There is no outstanding core interface or normalization ownership dependency.
Provider qualification, manifests and compressed finalization remain later
benchmark milestones in [PLAN.md](../../PLAN.md).

## Events and measurement semantics

| Public Pi hooks | Producer events / behavior |
| --- | --- |
| `session_start`, `session_shutdown` | `session.started`, `session.ended`; clear session state |
| `agent_start`, `agent_end`, `agent_settled` | `agent.started`, `agent.ended`, `agent.settled` |
| `turn_start`, `turn_end` | `turn.started`, `turn.completed`; count turns independently of tools |
| `context` | `context.sampled`; Pi token estimate, window, fraction, message count, model-call correlation |
| `before_provider_request` | `model_call.started`; start request timing independently of content recording |
| `message_start/update/end` | Reserve call identity, at most one `model_call.first_token`, one `model_call.completed` per assistant end |
| `tool_execution_start/update/end` | `tool_call.started/completed`; native ID, elapsed time, update count, byte sizes, `is_error` |
| `tool_result` | `tool_call.result`; distinct observation, not another completed tool |
| `session_before_compact/compact/compact_failed` | `compaction.started/completed/failed`, reason, retry flag, estimates, elapsed time, summarizer usage |
| `model_select` | `model.changed`, current/previous provider and model identifiers |

`pi_usage` preserves a snapshot of the original JSON source usage, including
reported costs, optional fields and original field presence. It is not padded
with missing keys or replaced by derived values. `provider_usage_raw` is always
`null`; `usage_source` is `pi_normalized`. Unavailable source objects are `null`.
Core applies redaction before persistence. Non-JSON source objects cannot be
recorded losslessly and produce `invalid_source_usage` without throwing into Pi.

`usage_normalized` is a separate projection from the shared `pi-usage/v2` mapping,
qualified against the public usage fields in Pi 1.10.0. `pi_version` records the
runtime source version. Unknown versions preserve evidence and leave normalization
unavailable. Missing normalized fields stay `null`; known zero remains zero.
Reasoning is part of output, and cache-write-1h is part of cache-write; neither is
added twice. Prompt totals and cache hits/misses follow ARC's nonoverlapping
formulas. Costs are preserved only in the source; analysis owns recomputation.

`usage_status` is `complete`, `incomplete`, `invalid`, or `unavailable` and is
accompanied by stable `usage_issues`. `usage_validation_scope: pi_usage_fields`
means this is Pi field validation, not live-provider or benchmark eligibility
certification. Negative/fractional/unsafe token counts, contradictory totals and
invalid subsets retain source evidence while making normalization unavailable.
A failed request's initialized all-zero Pi report is retained as source evidence,
but its normalized usage is unavailable because provider reporting is unverified.

A main call reserves its identity at `context` (or `message_start`) but starts
its timer and emits `model_call.started` only at `before_provider_request`, after
context preparation and auxiliary compression. This applies with content recording
enabled or disabled. Latency uses a monotonic clock and ends at assistant
`message_end`; first-token time ends at the first nonempty text, thinking, or
tool-call delta. These are provider-hook timings, including SDK/stream processing,
not measurements at the network socket. Without the provider hook, timing stays
unknown. Streaming snapshots are never
emitted. Error, aborted, deferred, and pending stop reasons are distinguished from
completed outputs. Call indices count observed logical calls, not HTTP attempts.

Tool sizes are UTF-8 bytes of JSON serialization, not token estimates. Tool result
observations occur at this adapter's position in the extension chain; later hooks
may modify them. Nested tool usage is `null`: generic Pi tool details have no
standard usage schema. Tool-specific model producers must report their own usage
with an explicit contract rather than having this adapter guess from `details`.

Compaction usage has `usage_scope: "compaction_total"` because Pi may aggregate
multiple summarizer requests. It is not emitted again as a main-model call.
Native compactions have role `aux_traditional_compaction`; extension-produced
compactions have no assumed role. Their observed usage must not be added to that
extension's independently emitted usage a second time. Post-compaction context
is a Pi estimate and may be unknown. Cancellation/failure carries no invented
usage; it reports unavailable usage through the same shared mapping. A cancelled before-hook can lack a terminal notification; the adapter does
not invent an outcome.

## Privacy and remaining qualification

Prompts, message contents, tool arguments/results, compaction summaries, error
text, paths, headers, and arbitrary tool details are not included. Sizes, allowlisted lifecycle metadata, and the Pi usage report are emitted. Core still must redact identifiers and metadata
before persistence/export; this adapter does not replace core's redaction policy.

Public extension hooks do not expose all transport retry attempts or a generic
extension-error subscription. Request-attempt counts remain `null`, and the
adapter does not use private APIs to collect extension failures. Raw Pi JSON and
session artifacts belong to the runner; this plugin leaves both untouched.

Tests cover null usage, exact numeric snapshots, failures, multi-tool turns,
compaction correlation, sparse streaming, no mutation, disabled paths, and broken
sinks. A real Pi SDK run with both extensions and an in-process fake provider compares
enabled, adapter-disabled, core-disabled, and absent-core native event sequences
and assistant output. It checks
exact usage without credentials, network requests, or user configuration. An additional test runs the installed `pi` command with explicit extension paths,
an offline fake provider and isolated configuration. Test temporary files are removed. This is not live-provider calibration, full G3
benchmark qualification, or an empirical performance claim.

Opt-in content capture uses `PI_TELEMETRY_RECORD_CONTENTS=1` with the updated telemetry-core. Main request bodies, replies and tool results are separate correlated `content_record` events. They are local-only unless `PI_TELEMETRY_EXPORT_CONTENTS=1` is also set. Credential redaction remains mandatory. See the [telemetry interface](../telemetry-core/INTERFACE.md#opt-in-content-records) and [benchmark guide](../../docker/README.md#request-and-response-content-recording).
