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

The agent runtime is vanilla Pi with three project extensions:

- **`telemetry-core`** is the telemetry platform. It validates and enriches producer events, owns the canonical JSONL writer, and optionally projects the same events to OpenTelemetry.
- **`pi-telemetry`** adapts native Pi lifecycle events into the telemetry protocol. It contains no persistence or exporter implementation.
- **`incremental-compaction`** implements the experimental strategy and optionally emits auxiliary-model, capsule, reconstruction, and retrieval events through the same protocol.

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

### Telemetry protocol

All producers emit on the versioned channel:

```text
experiment:telemetry:v1
```

Producer events contain a source, event type, operation identifier, correlation identifiers, and payload. The producer assigns domain operation IDs such as `model_call_id`, `tool_call_id`, and `capsule_id`. `telemetry-core` assigns the canonical `event_id`, sequence number, timestamps, run metadata, and schema version.

`telemetry-core` exposes a protocol-only TypeScript API for development-time type safety. Producers communicate at runtime through `pi.events`; they do not call the core extension instance or write files directly.

### Telemetry core

`telemetry-core` owns:

- schema validation and compatibility checks;
- canonical ordering and event envelopes;
- run/session metadata enrichment;
- deterministic redaction and usage normalization;
- sink registration, health, buffering, flushing, and shutdown;
- the mandatory benchmark JSONL sink;
- the optional asynchronous OTEL trace sink;
- offline replay from canonical JSONL to OTEL.

The JSONL sink is processed before derived sinks. An OTEL or Langfuse failure must not interrupt Pi, incremental compaction, or canonical recording. In strict benchmark mode, failure to initialize or finalize the JSONL sink invalidates the run before results are accepted.

### Pi telemetry adapter

`pi-telemetry` maps public Pi extension hooks into canonical producer events. It records sessions, agent runs, turns, completed model calls, first-token timing, context estimates, tool calls, tool failures, traditional compactions, model changes, and extension failures. It contains no JSONL or OTEL implementation.

### Incremental compaction producer

`incremental-compaction` emits events for auxiliary model calls, immutable capsules, context reconstruction, and retrieval. This integration is optional and fail-open. The compaction strategy must behave identically when `telemetry-core` is missing, disabled, degraded, or unable to export OTEL.

### Extension loading

Extensions load in this order:

```text
1. telemetry-core
2. pi-telemetry
3. incremental-compaction
```

Producers do not emit during factory registration. Runtime emission begins at `session_start` or later, after `telemetry-core` has subscribed to the event channel.

## Experiment model in Langfuse

```text
Langfuse project     = Incremental Compaction
Dataset              = benchmark suite and version
Experiment           = one condition x seed execution
Experiment item      = one benchmark task
Trace                = one task execution
Observation/span     = model call, tool call, compaction, retrieval, or evaluation
Score                = success, quality, correctness, or efficiency measurement
```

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

Usage is stored at three levels:

```json
{
  "provider_usage_raw": null,
  "usage_source": "pi_normalized",
  "usage_normalized": {
    "input_tokens": 1200,
    "output_tokens": 300,
    "cache_read_tokens": 8000,
    "cache_write_tokens": null,
    "reasoning_tokens": 100,
    "total_tokens": 9600
  },
  "cost_derived": {
    "pricing_id": "PRICE-provider-model-2026-09",
    "currency": "USD",
    "input": 0.0036,
    "output": 0.0045,
    "cache_read": 0.0024,
    "cache_write": null,
    "total": 0.0105
  }
}
```

Pi's public extension API exposes the normalized completed message and usage, not the raw provider response body. `provider_usage_raw` is therefore `null` unless a separately authorized provider gateway or transport captures it. The project pins the Pi version and verifies the selected provider adapter with fixture-based and live calibration contract tests.

Normalized input buckets are non-overlapping. `reasoning_tokens` is a subset of `output_tokens` and must not be added to output or billed twice. Missing usage is `null`, not zero. Authoritative experiment costs are recomputed from a versioned pricing configuration while provider- or Pi-reported costs are retained separately.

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

For every successful completed request, required usage fields must pass telemetry validation. If the provider omits a required field or the adapter contract fails, the run is marked `telemetry_status: incomplete` and is invalid for token and cost comparisons. Failed requests may have unavailable usage when the provider returns no usage; these are stored as `null` with `usage_status: unavailable`, never as zero.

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

`telemetry-core` exports OTLP/HTTP traces to a configured destination; it does not expose an OTLP receiver. Model calls become generation spans, while tools, compactions, retrievals, evaluations, and agent activity become nested spans or span events. Langfuse derives token, cost, latency, and quality views from these observations.

OTEL is a projection of canonical events, not an independent instrumentation path. The same event-to-span mapper supports live export and offline replay. JSONL recording is completed or accepted before an event is queued for OTEL. Export queues are bounded, exporter health is recorded locally, and exporter failure is fail-open.

## Parquet datasets

The versioned normalizer produces:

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
