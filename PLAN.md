# Incremental Compaction Implementation Plan

- **Plan ID:** DES-IMP-001
- **Architecture:** [DES-OBS-001](./ARC.md)
- **Status:** Proposed execution plan
- **Date:** 2026-09-20

## Objective

Build a reproducible vanilla-Pi benchmark platform with three extensions:

```text
telemetry-core
pi-telemetry
incremental-compaction
```

The platform must record exact provider-reported main and auxiliary model usage, Pi lifecycle activity, tool failures, context evolution, traditional and incremental compaction, artifacts, and evaluation outcomes. Canonical JSONL is implemented first. OTEL/Langfuse and Parquet are projections of the same event model.

## Delivery principles

- Preserve vanilla Pi behavior when telemetry and incremental compaction are disabled.
- Use public Pi extension APIs; do not depend on private internals or monkey-patch provider networking.
- Keep telemetry producers independent of JSONL, OTEL, and Langfuse.
- Maintain one canonical event protocol and one canonical JSONL writer.
- Persist JSONL before asynchronously exporting an event to OTEL.
- Treat missing provider usage as missing, not zero.
- Pin Pi, provider API, container images, prompts, schemas, and pricing configurations.
- Do not accept benchmark results until provider and telemetry contract gates pass.

## Target repository layout

```text
pi-plugins/
├── telemetry-core/
│   ├── src/
│   │   ├── protocol/
│   │   ├── hub/
│   │   ├── redaction/
│   │   ├── normalization/
│   │   └── sinks/
│   └── tests/
├── pi-telemetry/
│   ├── src/
│   └── tests/
└── incremental-compaction/
    ├── src/
    └── tests/

configs/
├── telemetry/
├── providers/
├── pricing/
└── experiments/

runner/
├── src/
├── tests/
└── fixtures/

docker/
├── pi/
├── langfuse/
└── compose.yml

analysis/
├── normalize/
├── queries/
└── plots/

tests/
├── contracts/
├── integration/
└── smoke/
```

## Dependency order

```text
M0 Decisions and contracts
        │
        ▼
M1 Telemetry protocol
        │
        ▼
M2 Telemetry core + JSONL
        │
        ├───────────────┐
        ▼               ▼
M3 Pi telemetry     M4 Incremental compaction telemetry
        └───────────────┬──────────────────────┘
                        ▼
                M5 Runner + Pi container
                        │
                        ▼
                M6 OTEL projection
                        │
                        ▼
                M7 Langfuse Compose
                        │
                        ▼
                M8 Parquet + cost analysis
                        │
                        ▼
                M9 Benchmark qualification
```

## Milestone 0: Freeze external contracts

### Work

- Select the model provider and API only after confirming that every successful response reports:
  - total input tokens;
  - cached input tokens;
  - cache-write tokens when applicable;
  - total output tokens;
  - reasoning tokens;
  - total tokens.
- Pin a Pi version whose provider adapter preserves those fields in `Usage`.
- Define exact metric semantics:
  - `cache_hit_tokens`;
  - `cache_miss_tokens` as prompt tokens not served from cache;
  - `reasoning_tokens` as a subset of output;
  - turns versus provider request attempts;
  - tool nested-model usage versus estimated tool context contribution.
- Capture provider fixtures containing full hits, partial hits, misses, reasoning output, tool calls, errors, and retries.
- Define version identifiers for telemetry schema, pricing, prompt, benchmark, evaluator, and normalizer.

### Exit gate G0

- Provider/API decision is documented and pinned.
- Fixture responses demonstrate all required usage fields.
- Pi adapter mapping is reviewed.
- Formulas and null semantics are documented and testable.

## Milestone 1: Telemetry protocol

### Work

- Define the canonical envelope and correlation identifiers.
- Define the `experiment:telemetry:v1` Pi event-bus channel.
- Define typed producer events for:
  - sessions, agents, turns, and model calls;
  - context samples;
  - tool calls and failures;
  - traditional compaction;
  - auxiliary calls and capsules;
  - context reconstruction and retrieval;
  - telemetry health and sink status.
- Define a protocol-only producer helper that performs no I/O.
- Define schema evolution and compatibility rules.
- Add JSON Schema output and TypeScript types from one source definition.
- Add deterministic ID helpers for event and operation correlation.

### Tests

- Every event type validates.
- Unknown fields and unknown event versions follow the declared compatibility policy.
- Invalid token values, timestamps, roles, or correlation identifiers are rejected.
- Type-level producer examples compile without loading telemetry-core at runtime.

### Exit gate G1

- Golden canonical events are stable.
- The protocol package has no filesystem, OTEL, Langfuse, or Pi-hook dependency.

## Milestone 2: Telemetry core and JSONL sink

### Work

- Implement the event hub and sink interface.
- Subscribe to the versioned `pi.events` telemetry channel.
- Add canonical sequence numbers, event IDs, wall time, monotonic time, and run metadata.
- Implement deterministic redaction before persistence or export.
- Implement usage normalization with `null` for missing data.
- Implement the append-only JSONL sink.
- Implement partial-file lifecycle and graceful flush:

```text
events.jsonl.partial → events.jsonl.zst
manifest.partial.json → manifest.json
```

- Add telemetry modes:

```text
disabled
best-effort
benchmark-required
```

- Implement an in-memory sink for tests.
- Emit local sink-health events without recursively failing the hub.

### Tests

- Concurrent producer events receive one total order.
- Abrupt termination leaves a parseable prefix.
- Redaction removes configured secrets and authorization material.
- Missing usage remains `null`.
- OTEL is not required for JSONL operation.
- Disabled telemetry creates no files and does not affect Pi.
- Required mode fails before agent execution when JSONL cannot initialize.

### Exit gate G2

- A synthetic event sequence produces validated canonical JSONL and a terminal manifest.
- JSONL replay yields the same normalized event values.

## Milestone 3: Pi telemetry extension

### Work

- Map public Pi hooks into protocol events:

```text
session_start / session_shutdown
agent_start / agent_end / agent_settled
turn_start / turn_end
context
message_start / message_update / message_end
tool_execution_start / update / end
tool_result
session_before_compact / compact / compact_failed
model_select and extension failures where available
```

- Record one completed main-model usage event per authoritative assistant `message_end`.
- Record first-token and completion timing without persisting every cumulative streaming snapshot in canonical JSONL.
- Record turn count, provider request-attempt count where observable, retries, and stop reasons separately.
- Record context estimates and context-window fraction before model calls.
- Record tool name, timing, result size, and `isError`.
- Record nested tool `Usage` separately from main-model usage.
- Record traditional compaction reason, before/after estimates, result, and summarizer usage.
- Preserve Pi's unmodified JSON mode stream and session JSONL as separate artifacts.

### Tests

- Fixture assistant messages map all usage fields exactly.
- Reasoning remains a subset of output and is not double-counted.
- Cache hit/miss formulas match the provider contract.
- Tool failures and compaction failures are retained.
- A multi-tool turn is not counted as multiple turns.
- Retries are not counted as additional successful model calls.

### Exit gate G3

- A deterministic fake-provider Pi run produces correct canonical events, raw Pi events, and session artifacts.
- Telemetry totals match independently calculated fixture totals.

## Milestone 4: Incremental compaction and optional telemetry

### Work

- Implement or scaffold the incremental compaction strategy behind explicit configuration.
- Keep raw-history and traditional-compaction baselines selectable.
- Emit optional telemetry through `experiment:telemetry:v1` for:

```text
incremental.aux_call.started/completed/failed
incremental.capsule.started/created/failed
incremental.context_reconstructed
incremental.retrieval.started/completed/failed
```

- Give every capsule a stable run-local ID, source turn range, timestamp, token counts, schema version, and external raw-artifact references.
- Capture exact auxiliary response `Usage` returned by Pi's model registry.
- Classify auxiliary calls separately from main and traditional compaction calls.
- Ensure prior capsules are immutable.
- Make telemetry emission no-op and fail-open when telemetry-core is absent or disabled.

### Tests

- Main and auxiliary usage are never double-counted.
- Every auxiliary start has one completion or failure.
- Every capsule references a valid source range.
- Existing capsules are not rewritten.
- Compaction output and agent behavior are identical with telemetry enabled and disabled.
- Auxiliary failure follows the configured fallback policy and remains observable.

### Exit gate G4

- One fixture task produces multiple immutable capsules and exact per-role token totals.

## Milestone 5: Benchmark runner and Pi container

### Work

- Create a non-interactive runner that assigns run identity and artifact paths.
- Launch pinned vanilla Pi with extensions in this order:

```text
telemetry-core
pi-telemetry
incremental-compaction
```

- Capture stdout, stderr, Pi JSON events, Pi session JSONL, configuration, and workspace changes.
- Enforce task timeout, cancellation, resource limits, and explicit network policy.
- Finalize manifests on success, failure, timeout, and cancellation.
- Add a deterministic fake provider for keyless CI.
- Add a gated live-provider calibration command.
- Pin the base image, Bun/runtime version, Pi revision, plugin revision, and dependency lock.

### Tests

- Vanilla Pi, Pi plus telemetry, and Pi plus telemetry plus incremental compaction all start successfully.
- Disabled telemetry preserves Pi behavior.
- Timeout and process failure produce terminal manifests.
- No credentials appear in artifacts.
- Container exit status matches run status.

### Exit gate G5

- A keyless Docker smoke task produces a complete artifact directory and passes schema validation.
- A small live calibration confirms exact provider usage through Pi into JSONL.

## Milestone 6: OTEL projection

### Work

- Implement OTEL as a telemetry-core sink over canonical events.
- Map run/session activity to a root span and nested agent spans.
- Map main, auxiliary, and traditional compaction calls to generation spans.
- Map tools, capsules, compactions, retrievals, and evaluations to nested spans or events.
- Include canonical `run_id` and role fields on every relevant observation.
- Map normalized usage to non-overlapping Langfuse usage attributes.
- Implement bounded asynchronous export, retry limits, sink-health reporting, and shutdown flush.
- Implement offline JSONL-to-OTEL replay using the same mapper.
- Support a generic OTLP/HTTP traces endpoint rather than Langfuse-specific producer logic.

### Tests

- In-memory OTEL export reconstructs the expected span tree.
- Live and replayed mappings are equivalent.
- OTEL failure does not affect JSONL completeness or Pi execution.
- Required Langfuse v4 ingestion headers can be configured.

### Exit gate G6

- A local OTLP test receiver accepts a complete trace generated from a canonical fixture.
- The same trace can be replayed from finalized JSONL.

## Milestone 7: Self-hosted Langfuse Compose

### Work

- Start from the supported Langfuse v4 Compose topology and pin all images:

```text
langfuse-web
langfuse-worker
postgres
clickhouse
redis
minio
```

- Add the Pi benchmark container and, if useful, an OTEL Collector profile.
- Initialize a local organization, project, and test credentials deterministically.
- Expose only required host ports; keep storage services on an internal network.
- Store secrets outside committed Compose files.
- Configure OTLP/HTTP trace ingestion and the Langfuse v4 ingestion header.
- Add health checks and startup ordering.
- Add a replay command for traces missed during Langfuse downtime.

### Tests

- A benchmark trace appears with main and auxiliary generations, tools, and compactions.
- Token and cost attributes match canonical JSONL.
- Langfuse downtime does not fail a benchmark.
- Missed traces appear after replay.
- Compose shutdown and restart preserve Langfuse data.

### Exit gate G7

- One end-to-end containerized run is visible in Langfuse and independently verifiable from JSONL.

## Milestone 8: Parquet, pricing, and analysis

### Work

- Implement a deterministic, versioned JSONL normalizer producing:

```text
runs.parquet
turns.parquet
model_calls.parquet
tool_calls.parquet
compactions.parquet
retrievals.parquet
evaluations.parquet
```

- Add versioned pricing configurations and cost recomputation.
- Preserve provider/Pi-reported cost separately from recomputed cost.
- Add DuckDB or Polars queries for:
  - totals by run and model role;
  - context evolution by call index and elapsed time;
  - cache-hit and cache-miss tokens;
  - reasoning and non-reasoning output;
  - tool failures and compaction frequency;
  - cost per successful task;
  - quality/cost/latency comparisons.
- Generate first reproducible plots and machine-readable summary tables.

### Tests

- Normalization is deterministic and idempotent.
- JSONL totals equal Parquet totals.
- Cost fixtures match manual calculations.
- Missing fields remain nullable.
- Failed runs participate correctly in grouped cost-per-success calculations.

### Exit gate G8

- A multi-run fixture dataset produces reproducible Parquet tables, aggregates, and plots.

## Milestone 9: Benchmark qualification

### Work

- Run contract tests with telemetry and compaction independently enabled and disabled.
- Exercise raw-history, traditional-compaction, and incremental-compaction conditions.
- Run repeated seeds with fixed task order, model settings, timeouts, resources, and network policy.
- Verify complete provenance from run configuration through artifacts and results.
- Measure instrumentation overhead against a telemetry-disabled control.
- Document known provider, Pi adapter, and Langfuse limitations.

### Exit gate G9

- All three baselines pass the isolated Docker smoke benchmark.
- Every successful request has complete required usage or the run is automatically invalidated.
- Main, auxiliary, traditional-compaction, tool-nested, and evaluator usage reconcile without double counting.
- Every reported result links to a run manifest, implementation commit, configuration, and artifact checksums.

## Initial implementation slice

### Implementation status (2026-09-20)

`pi-plugins/telemetry-core` now implements an open producer protocol, arbitrary metric samples, runtime validation, redaction, canonical envelopes, memory/JSONL sinks and Pi lifecycle integration. JSONL is grouped by session and run, with separate recording files for reload/resume. Sequence numbers and elapsed time are scoped to each recording. See its README for configuration, the producer API and verified behavior.

M1/M2 remain in progress: domain-specific schemas, generated JSON Schema, usage normalization, strict benchmark-required mode, terminal manifests and compressed finalization are not implemented. G1/G2 are not yet claimed complete. The following original slice remains the milestone target.

The first coding slice stops at G2 and should be small enough to review as one coherent change:

1. Create the telemetry protocol and canonical event schemas.
2. Implement the telemetry hub and in-memory sink.
3. Implement the append-only JSONL sink and partial-file lifecycle.
4. Add redaction and null-preserving usage normalization.
5. Add unit, schema, ordering, and crash-prefix tests.
6. Add a minimal `telemetry-core` Pi extension that subscribes to the shared event channel.

Do not add Pi lifecycle mapping, incremental compaction, OTEL dependencies, Langfuse, or Docker to this first slice. Those layers begin only after the canonical event and JSONL contracts pass G2.

## Decisions deferred until their milestone

- Exact provider and model selection: resolved at M0 before live calibration.
- JSONL durability policy (`fsync` per event versus interval): resolved during M2 with overhead measurements.
- Direct OTLP export versus an OpenTelemetry Collector: resolved during M6; producers remain unaffected.
- Local filesystem versus S3/MinIO for experiment artifacts: local first, replaceable through manifest URIs.
- MLflow and Grafana: deferred according to DES-OBS-001.
