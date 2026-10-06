# Architecture Record: Experiment Observability and Data

- **ID:** DES-OBS-001
- **Status:** Accepted
- **Date:** 2026-09-20
- **Scope:** Vanilla Pi benchmark telemetry, experiment tracking, artifacts, and analysis

## Context

Incremental Compaction experiments repeatedly run the Pi coding agent with controlled changes to strategy, prompts, thresholds, models, context budgets, retrieval policies, and seeds. The platform must support:

- live inspection of agent, model, tool, compaction, and retrieval activity;
- separate accounting for the main model, incremental-compaction model, traditional-compaction model, and evaluators;
- context-size and cumulative-cost timelines;
- comparisons across conditions and repetitions;
- aggregate cost, quality, latency, cache, and success statistics;
- immutable, replayable evidence independent of an observability service;
- complete implementation, configuration, and artifact provenance.

## Decision

The initial platform uses four complementary systems:

- **Langfuse** for experiments, live traces, scores, dashboards, debugging, and fleet-level alerts.
- **JSONL plus a run manifest** as the immutable evidence for each run.
- **Parquet** as the deterministic, analysis-optimized representation of JSONL.
- **A repository-owned benchmark runner** as the execution, timeout, cancellation, budget, and intervention controller.

The agent runtime is vanilla Pi with three base extensions and an optional tool experiment:

- **`telemetry-core`** is the domain-agnostic telemetry platform. It validates generic event/metric structure, enriches envelopes, owns the canonical JSONL writer, and optionally exports the same events through configurable OpenTelemetry projections. Any plugin supporting the protocol can submit events; Pi/model-specific fields are not required.
- **`pi-telemetry`** adapts native Pi lifecycle events into the telemetry protocol. It contains no persistence or exporter implementation.
- **`incremental-compaction`** implements the experimental strategy and optionally emits auxiliary-model, capsule, reconstruction, and retrieval events through the same protocol.
- **`shell-file-tools`** optionally replaces native file operations with bundled shell CLIs and bridges structured feedback into Pi and the same telemetry protocol.

Extensions communicate through Pi's shared `pi.events` bus on a versioned channel. Producers are independent of the configured sinks. When `telemetry-core` is absent or disabled, telemetry emission is a no-op and must not change Pi or compaction behavior.

MLflow and Grafana are not part of the initial stack. MLflow may be added later behind an optional experiment-catalog interface if a general-purpose experiment registry or richer artifact browser becomes necessary. Grafana may be added for infrastructure-level operational monitoring.

## Architecture

```text
Benchmark Runner
    │
    └── Vanilla Pi
          ├── telemetry-core
          │      ├── canonical event hub
          │      ├── JSONL sink (required for benchmarks)
          │      └── OTEL sink (optional, asynchronous)
          │
          ├── pi-telemetry
          │      └── native Pi events ───────────────┐
          │                                          │
          └── incremental-compaction                 │
                 └── domain telemetry events ────────┤
                                                     ▼
                                            pi.events channel
                                                     │
                                                     ▼
                                              telemetry-core
                                                     │
                           ┌─────────────────────────┴─────────────────────┐
                           ▼                                               ▼
                  events.jsonl.partial                              OTLP/HTTP traces
                           │                                               │
                           ▼                                               ▼
                  events.jsonl.zst                                    Langfuse
```

The canonical event must be durably appended before it is exported to Langfuse. Langfuse export is asynchronous and fail-open: an unavailable telemetry service must not alter agent behavior or invalidate locally captured evidence. Failed exports can be replayed from JSONL.

## Source-of-truth boundaries

- **JSONL is the immutable evidence.** It preserves ordered, redacted event payloads and provider usage reports.
- **The run manifest is the artifact and provenance index.** It records configuration, status, versions, immutable artifact locations, sizes, and checksums.
- **Parquet is a rebuildable analytical projection.** It is never the sole evidence for a result.
- **Langfuse is a rebuildable live and diagnostic projection.** It is not authoritative for complete history or artifact retention.
- **The benchmark runner is the control plane.** Immediate cancellation and safety decisions do not depend on delayed dashboard alerts.

## Extension architecture

### Optional shell file tools (2026-10-05)

`pi-plugins/shell-file-tools` is an independently installable experimental
extension. An explicit configuration enables it after telemetry-core and
pi-telemetry; incremental compaction remains independently selectable. Without
configuration, or with `enabled: false`, it does not register overrides, change
tools/prompts, or start IPC. Enabled sessions remove native read/edit/write/grep/
find/ls/powershell from the active tool set and wrap bash through public Pi tool factories.
Bundled Node-backed shell CLIs are placed on PATH only in child shell environments.

Explicit selection `mode: "bash_only"` is the existing default. The ablation mode
`mode: "edit_only"` removes only native edit, retains the other native tools and
their prompt guidance, and describes editing through pi-file-edit via bash.
Both modes reuse the same CLI, optional feedback channel and telemetry protocol.
Edit-only mode uses Pi's unmodified bash execution/formatting with the scoped CLI
environment; image stdout translation and shell-wide guidance remain bash-only
behavior. Run metadata records the selection mode independently of implementation.

The Pi-compatible implementation defined in `PLAN.md` keeps bundled read/edit CLIs and uses
ordinary bash commands for write, grep, find, and ls operations. Native tools for
those operations are removed from the enabled surface; prompt guidance directs
content search and file discovery to `rg`, which must be available on the child
shell PATH. PowerShell is also removed from the enabled tool set and prompt, with
no replacement. The first real editor mirrors pinned Pi 0.86.1 semantics through
the public edit factory, with a per-file cross-process lock around each CLI
mutation in addition to Pi's in-process queue. Locks use canonical paths in a
private per-user temporary directory so writable files remain editable even when
their parent directory is read-only. The current comparison uses this same
Pi algorithm through both invocation surfaces. Ordinary shell
commands do not produce fabricated CLI-operation events. The optional feedback
socket remains independent of execution and file-operation state.

The bash wrapper captures stdout and stderr separately before decoding, using
Pi's public shell configuration and bash result formatter. Only an entire stdout
stream containing one validated supported image becomes native Pi image content.
The public read factory owns image decoding, conversion, resizing and capability
notes. Mixed, invalid, oversized and non-image output retains native text handling;
audio/video attachments are out of scope. Pipes and redirections retain their raw
bytes. Model-visible images derive from final captured stdout, never feedback
events or the fact a CLI read a file. The JSON socket remains metadata/display
feedback only; normal Pi tool results own model-visible text/image content.

The extension owns a private per-session Unix stream socket and validates
versioned NDJSON feedback. A harness-issued command ID maps CLI operation IDs to
the enclosing shell call. Each operation has its own tool-call ID; acknowledgement,
progress and content events never count as additional executions. The socket
supports OpenSSH stream-local forwarding without changing the wire protocol;
remote execution/install/tunnel orchestration remains the caller's responsibility.
CLI discovery, feedback, and delivery acknowledgements are bounded and optional.
Disconnected or absent sockets never change file-operation output or exit codes.

Metadata is recorded in native Pi custom data entries and attached to shell tool
details for rendering. It is not sent as custom conversation messages. Optional
diff/preview content stays in bounded transient renderer state unless explicitly
authorized through existing telemetry content recording/export flags. Sanitization
occurs before session persistence and producer emission. Only telemetry-core writes
telemetry sinks. The plugin submits standard `tool_call.started/completed` events
on `experiment:telemetry:v1`, with CLI surface/implementation/version and parent
shell correlation. Native Pi telemetry marks the corresponding native surface.
Reports select logical operations by implementation, keep parent shell counts
separate, and treat incomplete feedback as unknown. Synthetic fixture/stub calls
qualify instrumentation only and never support an edit reliability claim.

### Telemetry protocol

All producers emit on the versioned channel:

```text
experiment:telemetry:v1
```

Producer events contain a source, event type, operation identifier, correlation identifiers, and payload. The producer assigns domain operation IDs such as `model_call_id`, `tool_call_id`, and `capsule_id`. `telemetry-core` assigns the canonical `event_id`, sequence number, timestamps, run metadata, and schema version.

`telemetry-core` exposes a protocol-only TypeScript API for development-time type safety. Producers communicate at runtime through `pi.events`; they do not call the core extension instance or write files directly.

### Telemetry core

`telemetry-core` owns:

- structural envelope/metric validation and protocol compatibility checks;
- canonical ordering and event envelopes;
- run/session metadata enrichment;
- deterministic redaction, preserving non-sensitive producer values without domain interpretation;
- sink registration, health, buffering, flushing, and shutdown;
- the mandatory benchmark JSONL sink;
- the optional asynchronous OTEL trace sink;
- offline replay from canonical JSONL to OTEL.

The JSONL sink is processed before derived sinks. An OTEL or Langfuse failure must not interrupt Pi, incremental compaction, or canonical recording. In strict benchmark mode, failure to initialize or finalize the JSONL sink invalidates the run before results are accepted.

Core does not own provider/Pi usage schemas, token normalization, cache semantics, model roles, pricing, or domain-specific completeness checks. It must accept structurally valid events from unrelated plugins without requiring LLM fields. Domain schemas and pure, versioned mapping utilities belong outside core and may be shared by producer adapters and analysis. Core neither imports those utilities to reinterpret payloads nor rewrites recorded usage.

### Pi telemetry adapter

`pi-telemetry` maps public Pi extension hooks into canonical producer events. It records sessions, agent runs, turns, completed model calls, first-token timing, context estimates, tool calls, tool failures, traditional compactions, model changes, and extension failures. It contains no JSONL or OTEL implementation.

This adapter owns interpretation of Pi-reported usage. It preserves the source usage object and may emit a separate normalized view using shared domain utilities. It records mapping provenance and reports domain completeness independently of core's structural acceptance.

### Incremental compaction producer

`incremental-compaction` emits events for auxiliary model calls, immutable capsules, context reconstruction, and retrieval. This integration is optional and fail-open. The compaction strategy must behave identically when `telemetry-core` is missing, disabled, degraded, or unable to export OTEL.

Its producer adapter owns auxiliary usage mapping and should reuse the same domain schema/utilities as `pi-telemetry`. Source usage remains intact alongside any derived fields; telemetry-core does not normalize it.

#### Request-tail compaction policy (2026-09-24)

Compaction runs at Pi's public `context` hook before each main-model request,
including tool continuations within a user turn. `thresholdTokens` counts the
entire uncompressed conversation tail, excluding preserved system messages and
existing capsules. Below the threshold, that tail remains raw. At or above it,
the whole tail is replaced by one new immutable capsule. Zero compresses every
nonempty new tail, including the initial user request. Completed tool exchanges
stay together; incomplete or orphaned exchanges are deferred without modification.
The previous first/current-user-turn protection no longer applies.

`historyContextTokens` defaults to zero. A positive budget supplies the newest
contiguous suffix of whole prior capsules as reference-only compressor context,
rounded down to the token estimate limit. A capsule spanning multiple requests
is never split. Reference and target have separate collision-resistant section
markers, and mandatory compressor system instructions restrict output to the
target. The entire target is serialized without tool-output truncation. Subsequent
pipeline stages receive the prior stage's output as target, with the same reference.

Capsules retain message ranges, source digests and inclusive request-index ranges;
the raw session remains independent evidence. System instructions/tool definitions
remain exact. Successful nonempty capsules are accepted even when framing makes a
short tail expand. Zero-threshold append-only request prefixes support cache reuse,
but do not guarantee provider cache hits. Positive thresholds can replace a raw
suffix already transmitted; that suffix is not cache-stable. History edits start
a new active lineage without mutating the append-only capsule ledger.

Producer events record request indices, remaining raw-tail token estimates,
reference-context estimates and capsule IDs, and deferred tool exchanges; prompt
and capsule text are not telemetry. Core remains domain-agnostic.

With `failurePolicy: retain`, a failed attempted range is finalized unchanged as
raw history and the processing cursor advances past it. It is never retried in
the current history lineage and does not count toward the pending-tail threshold.
Later compaction targets contain only newly appended messages. Earlier capsules
remain immutable; retained ranges are not counted as successful capsules and are
not supplied as compressed reference capsules. Failure telemetry identifies the
source range with `disposition: retained_raw` and `retry: false`; reconstruction
reports retained raw segment/token counts separately from pending-tail tokens.
Incomplete tool exchanges are still deferred, not finalized. History edits or
session reloads reset processing state; `failurePolicy: error` still throws.

#### Structured capsule contents (2026-09-25)

Capsule schema 2.0.0 replaces the former single user-summary message with an
immutable list of reconstructed Pi messages. The compressor receives an explicit
role/block view of the tail: editable `text` and `thinking` blocks have stable
IDs; tool calls and other preserved blocks are context only. It returns strict
`{"version":1,"blocks":[{"id":"m0b0","type":"text","text":"..."}]}` JSON.
Every editable block must appear exactly once, in order, with the same ID/type.
An entry may use `keep:true` instead of `text` to preserve the exact block without
spending auxiliary output tokens repeating it. In multi-stage pipelines, keep
refers to the immediately preceding stage, not the original uncompressed input.
The auxiliary prompt distinguishes literal tool evidence from reasoning using
message roles and block types, without a hardcoded content mode or fidelity gate.
It requires language-aware cleanup of whitespace, comments, formatting and
irrelevant logs while preserving literal code/data, syntax, values and diagnostic
evidence. It forbids replacing file contents with narrative descriptions.
Reasoning may become terse keywords but must retain conclusions, rejected options
and source-stated reasons. The plugin validates output structure; source-level
semantic fidelity is the auxiliary model's responsibility, not mechanically
certified by the parser.
The plugin owns roles, tool IDs/names/arguments, result linkage, timestamps and
source metadata. It validates every pipeline stage before reconstructing typed
messages. Invalid output follows the configured retain/error policy. No source
session entries or reported usage are rewritten.

Mandatory auxiliary instructions require objective, neutral, source-only
compression: no new suggestions, opinions, recommendations, solutions or facts;
preserve attribution, uncertainty, negation and the distinction between plans
and completed work. Structural validation cannot guarantee semantic fidelity.

Replayable plain OpenAI-completions reasoning field markers and single unsigned
`reasoning.text` replay entries are updated along with their thinking text.
Cryptographically signed, encrypted, redacted, unknown and unsupported reasoning
formats remain exact rather than fabricating signatures or silently flattening
thinking into text. Images and tool-call arguments also remain exact. Text replay
signatures are removed from rewritten text blocks. The main provider still owns
its final transport representation; not all providers accept edited reasoning.
Main-model messages contain only natural compressed content, with no capsule
labels or IDs. Request telemetry correlates active IDs from engine state
(`provenance: engine_context`), not by searching the wire payload. Reference
history for the auxiliary model contains whole structured capsules with IDs and
is budgeted by its serialized text.

#### Opt-in benchmark content evidence

The metadata-only default remains unchanged. Benchmark conditions may explicitly
set `recordContents: true` to record request bodies, model responses and tool
results through the shared event channel into canonical JSONL. This is an explicit
exception to content omission: credentials, headers, known secret values and raw
error details are still redacted before persistence. Main requests are captured
at `before_provider_request`; auxiliary requests use the public `onPayload`
callback. Responses are Pi-normalized message objects, not raw HTTP responses.
Capture hooks observe payloads without replacing them. They cannot capture later
mutations by other extensions; these runner configurations load no such mutators.

Generic envelope fields `content_record` and `local_only` identify content evidence
and restrict its routing. Core permits content fields only with explicit recording
configuration and remains unaware of model/provider semantics. Local-only events
never reach derived sinks, including OTEL replay. `exportContents: true` separately
authorizes sanitized content export and requires recording to be enabled. The
Langfuse projection places content in input/output observations linked beneath
the corresponding generation or tool; usage stays on the original completion
observation, preventing duplicate token accounting. Content records share call,
tool, session and run identifiers with metadata events. Events exceeding the
recording size limit are rejected visibly, never silently truncated.

The runner's native Pi stream and copied session artifacts obey the same
`recordContents` switch. Opt-in retains streaming deltas, partial messages, and
tool/message content with credential and configured-secret redaction. Stream
events are appended as received and drained during task finalization, so an
unfinished request retains its received content after timeout or cancellation.
These artifacts stay local; `exportContents` only authorizes canonical telemetry
content export. A partial stream is source evidence, not a completed response or
an authoritative usage report. Manifest configuration remains content-redacted.

### Extension loading

Extensions load in this order:

```text
1. telemetry-core
2. pi-telemetry
3. incremental-compaction
4. shell-file-tools (optional)
```

Producers do not emit during factory registration. Runtime emission begins at `session_start` or later, after `telemetry-core` has subscribed to the event channel.

## Experiment model in Langfuse

```text
Langfuse project     = Incremental Compaction
Dataset              = benchmark suite and version
Experiment           = one condition x seed execution
Experiment item      = one benchmark task
Session              = one native Pi session (batch_id remains metadata)
Trace                = one task execution
Observation/span     = model call, tool call, compaction, retrieval, or evaluation
Score                = success, quality, correctness, or efficiency measurement
```

Runner lifecycle events have a synthetic session identifier and do not set the
Langfuse session attribute. Pi events supply the native session ID for the trace.
The task manifest records this ID for ingestion verification.

Langfuse currently assumes that a dataset item appears once in an experiment. Repetitions therefore use separate experiments and are correlated using `batch_id`, `condition_id`, and `replicate`.

## Identity and correlation

The runner generates a canonical `run_id` locally before contacting any external service. Native identifiers are retained rather than replaced.

```text
experiment_id
batch_id
condition_id
task_id
run_id
replicate
pi_session_id
langfuse_trace_id
turn_id
model_call_id
tool_call_id
compaction_id
retrieval_id
```

Every JSONL event and Parquet row contains `run_id`. Langfuse receives it as trace or experiment metadata. Native Langfuse trace and observation identifiers continue to follow W3C/OpenTelemetry requirements.

## Canonical event envelope

Every JSONL line uses a shared envelope:

```json
{
  "schema_version": "1.0.0",
  "event_id": "evt_...",
  "run_id": "run_...",
  "recording_id": "recording_...",
  "sequence": 42,
  "event_type": "model_call.completed",
  "source": "pi-extension",
  "wall_time": "2026-09-20T14:31:22.123Z",
  "monotonic_ns": "81722311042",
  "session_id": "session_...",
  "correlation": { "turn_id": "turn_...", "model_call_id": "call_..." },
  "payload": {}
}
```

`sequence` defines canonical order within a recording. Each extension initialization receives a unique `recording_id`; the pair `(recording_id, sequence)` disambiguates reloads and resumed sessions within a run. Wall-clock and monotonic timestamps support timeline reconstruction and duration measurement. Monotonic nanoseconds are serialized as decimal strings and measured from recording initialization. Event payloads are redacted before persistence or export; credentials, authorization headers, environment values, and private task data must not be logged.

The initial interactive JSONL implementation writes to a configurable base directory using `<base>/<encoded-session-id>/<encoded-run-id>/events.<recording-id>.jsonl`. Producers may submit arbitrary JSON payloads and metric samples through the protocol. Custom correlation IDs live under `correlation`; core owns the envelope IDs. The benchmark artifact finalization layout below remains a later runner responsibility.

## Model usage and cost

Every model call is assigned exactly one role:

```text
main
aux_incremental
aux_traditional_compaction
aux_branch_summary
evaluator
cache_warm
```

Usage ownership is explicit:

| Responsibility | Owner |
| --- | --- |
| Generic validation, redaction, ordering, JSONL and export transport | Telemetry-core |
| Capture source usage and map provider/Pi semantics | Producer adapters |
| Reusable usage schemas, normalization functions and mapping versions | Shared domain utilities outside core |
| Enforce benchmark usage completeness and eligibility | Benchmark runner using domain validation |
| Recompute costs, derive aggregates and build analytical tables | Analysis using versioned pricing and mappings |

Source evidence, normalized usage, and derived costs remain separate. Keep exact Pi-reported usage under the producer's documented source field (`pi_usage`, or currently `usage_reported` in incremental compaction). Do not rename or replace existing source fields merely to fit a normalized schema. Preserve reported numbers and field presence, subject to redaction; unavailable source objects are `null`. This is Pi evidence, not an assertion that raw provider responses were captured.

The following illustrates a target domain payload, not a core-required schema or a claim that every producer already emits mapping versions:

```json
{
  "provider_usage_raw": null,
  "pi_usage": {
    "input": 1200,
    "output": 300,
    "cacheRead": 8000,
    "cacheWrite": 100,
    "totalTokens": 9600
  },
  "usage_source": "pi_normalized",
  "usage_mapping_version": "pi-usage/v1",
  "usage_normalized": {
    "input_tokens": 1200,
    "output_tokens": 300,
    "cache_read_tokens": 8000,
    "cache_write_tokens": 100,
    "reasoning_tokens": null,
    "total_tokens": 9600
  }
}
```

The completed Pi message supplies Pi-normalized usage; it must not be relabeled as a raw provider response. `provider_usage_raw` remains `null` unless the producer actually captures provider-native usage through an available public hook or an explicitly configured transport. The project pins the Pi version and verifies the selected adapter with fixture-based and live calibration contract tests. Provenance identifies the source, Pi/provider/model versions, and the domain mapping version when normalization is performed.

Normalized input buckets are non-overlapping. `reasoning_tokens` is a subset of `output_tokens` and must not be added to output or billed twice. Missing normalized usage is `null`, not zero; exact source usage retains its original field presence. When a mapping is unavailable or unverified, preserve source evidence and mark normalized data unavailable rather than guessing. Analysis computes authoritative `cost_derived` records with a pricing ID and currency while retaining provider- or Pi-reported costs separately. Later mapping corrections produce new, versioned analytical projections without mutating canonical JSONL.

### Provider telemetry contract

The selected provider and API must report, for every successfully completed main and auxiliary request:

```text
total input tokens
cached input tokens
cache-write tokens, when the provider uses a separately reported write category
total output tokens
reasoning output tokens
total tokens
```

Pi's pinned provider adapter must preserve those values in `AssistantMessage.usage` or in the auxiliary response returned to `incremental-compaction`. Before a benchmark batch, a provider contract test verifies the complete path from a provider fixture and a small live calibration request through Pi into canonical JSONL.

Canonical cache fields are defined as:

```text
prompt_tokens_total = input_tokens + cache_read_tokens + cache_write_tokens
cache_hit_tokens     = cache_read_tokens
cache_miss_tokens    = input_tokens + cache_write_tokens
```

For this study, `cache_miss_tokens` means prompt tokens not served from the provider cache. It does not claim that every such token participated in a provider-internal cache lookup. Cache request counts are derived separately using `cache_read_tokens > 0`.

For every successful completed request, required usage fields must pass producer/domain validation, and the benchmark runner enforces the eligibility gate. If the provider omits a required field or the adapter contract fails, the runner marks the run `telemetry_status: incomplete` and invalid for token and cost comparisons. Core still records structurally valid evidence; its acceptance does not certify domain completeness. Failed requests may have unavailable usage when the provider returns no usage; these are stored as `null` with `usage_status: unavailable`, never as zero.

`cost_per_successful_task` is a grouped statistic, not a per-run metric:

```text
sum(cost of all runs in the group, including failures)
------------------------------------------------------
number of successful runs in the group
```

## Timeline measurements

Every LLM request receives a monotonically increasing `call_index`. Timelines retain logical step, wall time, and elapsed time so runs can be compared using either progress or duration.

Required timeline fields include:

```text
context.estimated_tokens_before_call
context.provider_reported_input_after_call
context.window
context.fraction
context.message_count

main.input_tokens
main.output_tokens
main.reasoning_tokens
main.cache_read_tokens
main.cache_write_tokens
main.cache_miss_tokens
main.cost_usd

aux.input_tokens
aux.output_tokens
aux.reasoning_tokens
aux.cache_read_tokens
aux.cache_write_tokens
aux.cache_miss_tokens
aux.cost_usd

cumulative.main_tokens
cumulative.aux_tokens
cumulative.total_cost_usd

compaction.traditional_count
compaction.incremental_count
compaction.tokens_before
compaction.tokens_after

tools.cumulative_count
tools.failed_count
turns.cumulative_count
elapsed_seconds
```

Pi context usage is recorded as an estimate. Provider-reported completed-call usage is recorded separately as billing evidence. Exact per-tool contribution to a later model prompt is not provided by model APIs; tool argument/result byte counts and any tokenizer-based estimates are labeled as estimates. Cache ratios, compression ratios, latency, time to first token, and tokens after compaction must have explicit definitions before being used in claims.

## OpenTelemetry projection

The planned `telemetry-core` exporter sends OTLP/HTTP traces to a configured destination; it does not expose an OTLP receiver. Optional domain projection modules map model calls to generation spans and tools, compactions, retrievals, evaluations, and agent activity to nested spans or events. These modules consume producer-normalized fields; they do not move provider normalization into core. Unknown plugin events retain a generic export path. Langfuse derives token, cost, latency, and quality views from supported observations.

OTEL is a projection of canonical events, not an independent instrumentation path. The same event-to-span mapper supports live export and offline replay. JSONL recording is completed or accepted before an event is queued for OTEL. Export queues are bounded, exporter health is recorded locally, and exporter failure is fail-open.

## Parquet datasets

The analysis-owned, versioned JSONL-to-table converter produces:

```text
runs.parquet
turns.parquet
model_calls.parquet
tool_calls.parquet
compactions.parquet
retrievals.parquet
evaluations.parquet
```

Each table contains `run_id`, schema version, relevant subordinate identifiers, and nullable provider fields. DuckDB, Polars, or equivalent tools perform cross-run aggregation, confidence intervals, statistical tests, cost-quality comparisons, and publication plots.

This analytical conversion is distinct from producer-side usage normalization. It may reuse shared, versioned domain mappings to derive or correct usage from preserved source evidence, recording the mapping provenance and leaving JSONL unchanged.

## Run manifest and artifacts

Each run writes artifacts under a run-local directory:

```text
artifacts/<run_id>/
├── manifest.json
├── events.jsonl.zst
├── pi-events.jsonl.zst
├── pi-session.jsonl.zst
├── configuration.json
├── evaluation-report.json
├── workspace.patch
└── tables/
    ├── runs.parquet
    ├── turns.parquet
    ├── model_calls.parquet
    ├── tool_calls.parquet
    ├── compactions.parquet
    ├── retrievals.parquet
    └── evaluations.parquet
```

The manifest records at least:

- run, experiment, batch, condition, task, fixture, and replicate identifiers;
- terminal status and termination reason;
- git commit, dirty state, and patch checksum when applicable;
- Pi, telemetry-core, pi-telemetry, incremental-compaction, dependency-lock, benchmark, and evaluator versions;
- container image digest and runtime configuration checksum;
- strategy, prompts, models, thresholds, context budgets, and retrieval policy;
- pricing and telemetry schema versions;
- event count and final sequence number;
- artifact URI, media type, byte size, and SHA-256 checksum;
- telemetry export and Parquet conversion status;
- validation and evaluation errors.

Artifacts may initially use a mounted filesystem. S3 or MinIO can replace it without changing the manifest contract.

## Failure and finalization behavior

Runs begin with:

```text
events.jsonl.partial
manifest.partial.json
```

Successful finalization closes the event stream, validates it, compresses it with Zstandard, computes checksums, creates Parquet projections, and atomically publishes `manifest.json`. Failed, timed-out, cancelled, and crashed runs must still retain partial evidence and produce a machine-readable terminal manifest when the runner remains able to do so.

## Intervention policy

The benchmark runner enforces immediate, run-local guards:

- cost and time budgets;
- context-window limits;
- repeated tool-loop detection;
- missing-progress timeout;
- retry limits;
- explicit cancellation.

Langfuse alerts are used for aggregate or fleet-level conditions such as latency regression, elevated failure rate, quality degradation, or cost regression. A Langfuse webhook may quarantine or flag subsequent work, but it is not the primary mechanism for terminating the current run.

## Deferred components

### MLflow

MLflow is deferred because Langfuse already supplies experiment runs, metadata, traces, scores, comparisons, and APIs. Add it only if the project needs a general non-LLM experiment registry, model lifecycle management, a richer generic artifact browser, or compatibility with an existing MLflow platform.

The runner should keep experiment publication behind a small interface so an MLflow adapter can be added without changing canonical event generation.

### Grafana

Grafana, Mimir, Loki, and Tempo are deferred until infrastructure-level monitoring across a larger benchmark fleet warrants the operational complexity. Research plots continue to be generated from Parquet.

## Consequences

### Benefits

- One immutable evidence stream drives every derived system.
- Langfuse provides an LLM-native live debugging and experiment interface.
- Pi and incremental compaction remain independent of OTEL and Langfuse availability.
- Parquet enables reproducible, efficient cross-run analysis.
- MLflow and Grafana operational duplication is avoided initially.

### Costs and risks

- Custom telemetry-core, Pi telemetry adapter, and deterministic normalizer implementations are required.
- Langfuse experiment repetitions must be represented as separate experiment runs.
- Artifact browsing is filesystem or object-store based until another catalog is added.
- Provider usage normalization and pricing require maintained, versioned adapters.
- Live Langfuse data may temporarily lag canonical JSONL or be incomplete until replayed.

## References

- [Langfuse experiment data model](https://langfuse.com/docs/evaluation/experiments/data-model)
- [Langfuse experiment comparison](https://langfuse.com/docs/evaluation/experiments/compare-experiments)
- [Langfuse Experiments API](https://langfuse.com/docs/api-and-data-platform/features/experiments-api)
- [Langfuse token and cost tracking](https://langfuse.com/docs/observability/features/token-and-cost-tracking)
- [Langfuse event batching](https://langfuse.com/docs/observability/features/queuing-batching)
- [Langfuse alerts](https://langfuse.com/docs/observability/features/alerts)
- [Pi extensions](https://pi.dev/docs/latest/extensions)
- [Pi JSON event stream](https://pi.dev/docs/latest/json)
- [Pi compaction](https://pi.dev/docs/latest/compaction)
- [Pi session format](https://pi.dev/docs/latest/session-format)

## Integration implementation note (2026-09-21)

An optional control channel, `experiment:telemetry:flush:v1`, supplements the
canonical event channel. Producers await the protocol helper `flushTelemetry` after
emitting terminal shutdown events. Core owns local flush and asynchronous export;
producers do not access sinks. The request carries `waitUntil(Promise)` and is not
itself a canonical event. This resolves Pi's core-before-producer shutdown ordering.
Absence or failure of telemetry remains fail-open.

The initial OTLP/HTTP JSON projection emits a generic span per canonical event and
preserves its redacted JSON. Hierarchical domain spans and Langfuse-specific usage
attributes remain subsequent projection work; this slice does not complete M6.

## Container experiment execution (2026-09-21)

The repository runner owns Docker on the host and executes one disposable Pi
container per task. It creates a fresh writable source snapshot per condition and
replicate; source repositories are never mounted writable. Langfuse web/worker,
PostgreSQL, ClickHouse, Redis and MinIO persist on Compose-managed volumes. Task
containers have no Docker socket and do not share the database network.

Each invocation creates a batch; each condition/replicate is one experiment; each
task is one trace and one local dataset item. Scores/evaluation remain unset.
Generic, redacted `run_metadata` is an additive core-owned canonical envelope field;
producers cannot override it. The runner's control-plane producer uses the same
versioned event channel and TelemetryCore writer in a separate recording. An
external Pi/Langfuse projection consumes canonical events and normalized usage to
construct root/generation/tool observations and propagate experiment context. Core
only loads the explicitly configured projection and handles generic transport.

Task outcomes, source/configuration hashes, image identity and runtime versions are
recorded in terminal manifests. Default native Pi event/session artifacts are
redacted; credentials stay in a separate local mount and never enter images or run
artifacts. Containerized qualification remains pending until the Docker smoke and
Langfuse API verification run on a Docker host. See docker/README.md for operation.

### Pi-estimated cost display

The shared Pi usage mapper additionally emits `cost_estimate` (source
`pi_model_pricing`, currency `USD`, estimated `true`, and `details` with input,
output, input_cache_read, input_cache_write, total). It copies valid Pi cost
buckets without repricing; output cost includes reasoning. Missing, invalid or
unverified failed-request evidence remains null. Original Pi usage stays intact.
This is a display estimate, not provider billing or authoritative `cost_derived`.
The Pi/Langfuse projection exports it only on generation observations via
`langfuse.observation.cost_details`, with estimate/source metadata. Replay can
map older source evidence using its recorded supported Pi version without
rewriting JSONL. Core remains domain-agnostic.

Explicit experiment sampling is owned by the runner, not telemetry: an optional
runner extension sets the main request temperature through Pi's public
`before_provider_request` API before telemetry observes the request. Auxiliary
sampling is explicit in each compaction LLM block. The experiment runner defaults both temperatures to zero; standalone Pi/plugin
usage preserves provider defaults on omission. Explicit `temperature: null` on a
condition or auxiliary block omits the parameter and preserves provider defaults;
this is required for Codex Luna, which rejects temperature. Recorded settings
describe requests, not verified provider acceptance.

#### Deterministic payload preprocessing (2026-09-25)

Explicit `terminal` and `json` pipeline stages run before auxiliary stages and
are independently bypassable with `enabled: false`. A registry of text filters
operates only on individual tool-result text blocks, never on serialized prompt
framing, reference context, tool identities/arguments or other message roles.
Terminal filtering removes SGR presentation escapes only; JSON filtering removes
external whitespace from valid complete JSON while copying original literals.
The engine reconstructs typed messages between stages and serializes only at the
auxiliary boundary. Raw evidence and immutable prior capsules remain unchanged.
Each successful enabled stage emits `incremental.stage.completed` through the
existing channel, with index/type, duration, character counts and Pi-estimated
before/after tokens and signed savings. These are intermediate target-history
measurements, not provider usage or final realized savings on failed pipelines.

#### Reusable model downloads (2026-09-25)

The Docker suite runner mounts a host Hugging Face download cache into fresh task
containers, independent of workspace and evidence ownership. Hub and Xet paths
are explicit environment overrides; HF_HOME/auth remains private to the task.
The default is the ignored `artifacts/cache/huggingface` directory;
`PI_MODEL_CACHE_DIR` overrides it or disables sharing with `off`. Local fixtures
remain unchanged. Batch provenance records the location and run metadata records
the sharing policy. Cache warmth is not a controlled latency baseline unless
prewarmed consistently. Existing containers are never modified by this setup.

### Automatic experiment reports (2026-09-27)

The host runner finalizes a rebuildable `experiment-report/v1` projection after
suite completion, failure, or handled cancellation. `report.json`, CSV, HTML,
and SVG diagrams are derived from canonical JSONL and manifests; they never
replace or modify that evidence. Reports index input hashes and reporter source
hashes. Parquet and full M8 qualification remain separate work.

The reporting layer owns aggregation, optional explicitly versioned USD-per-million
pricing, nullable usage coverage, context distributions, paired comparisons, and
benchmark evaluation ingestion. It retains Pi catalog estimates separately from
derived costs. For the pinned Pi mapper, a contradictory reasoning subset may be
excluded while independently valid input/output/cache buckets are recovered; the
report records the source validation issue and never rewrites source usage.
Missing fields remain null and known subtotals have coverage counts.

Each condition/repetition remains one Langfuse experiment, each Pi invocation one
session, and each task one trace/item. Report scores attach to the existing task
root with stable IDs and experiment/batch metadata. No extra generation observations
are created. Score publication and dashboard provisioning use Langfuse's public
APIs from the host reporting layer, fail open, and have separate status artifacts.
This is derived analysis publication, not a second producer telemetry sink.
Local report history uses original run times; Langfuse score time charts use score
publication time, so backfills are explicitly labeled. Native usage/cost charts
continue to query original OTEL generation observations.

Compression parser failures now expose fixed safe reason codes: invalid JSON,
schema, block count, block identity, or block content. No raw parser error or
model text is exported with the code. Older generic failures stay unknown unless
correlated auxiliary failure metadata proves an output limit or provider failure.

### Official DeepSWE execution through Pier (2026-10-06)

For DeepSWE, the host experiment wrapper delegates task environments, network
policy, timeouts, committed-patch collection, and separate official verification
to pinned upstream Pier. A repository-owned installed-agent adapter loads the
same Pi runner/extensions inside the official task environment. It never uploads
the benchmark checkout, held-out tests, or reference solutions into that environment.
The adapter bundles runtime code/dependencies independently of task workspaces;
credentials are injected at runtime and refreshed into a separate private host
store. Task, agent, verifier, and proxy images are preloaded and pinned by image
ID before measured trials. A thin Docker backend adapter adds disjoint CPU sets
and preserves official resource limits. Parallel trials have private credential
copies and start only when access-token lifetime exceeds the task deadline.

Canonical Pi JSONL and manifests remain the source of telemetry. A host-side live
replay process projects those events into Langfuse; task containers never receive
Langfuse credentials. Final replay, existing experiment reports/scores, and API
verification use stable run/experiment IDs. Official verifier rewards are linked
as derived evaluation evidence, never inferred from agent process success.

The three tool modes remain default Pi, edit-only CLI, and bash-only CLI. The
last retains only the extension's wrapped bash tool as the execution interface.
CLI usage is supplied through both the system prompt and bash description.
Recorded provider requests are audited for the model, reasoning setting, exact
tool surface, descriptions, and CLI guidance. Native/incremental compaction are
explicitly disabled for this tool ablation. This integration runs locally and
adds no hosted CI workflows.
