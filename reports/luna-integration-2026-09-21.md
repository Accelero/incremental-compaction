# Luna integration report — 2026-09-21

All three plugins ran together through the installed **Pi 0.86.1 CLI**, in architecture order, on `main`. Main and auxiliary calls used **openai-codex / gpt-5.6-luna**, reasoning **off**. Nine live conditions passed; the keyless regression suite passes **49 tests**, ESLint and TypeScript.

## Live results

| Condition | Main calls | Successful auxiliary calls | Capsules | Canonical events | Result |
| --- | ---: | ---: | ---: | ---: | --- |
| Incremental, threshold 80 | 4 | 2 | 2 | 50 | Both capsules reduced their source segment |
| Threshold 100,000 | 3 | 0 | 0 | 32 | History retained; no auxiliary call |
| Compaction disabled | 3 | 0 | 0 | 29 | Ordinary Pi context |
| Two sequential LLM blocks | 3 | 2 | 1 | 38 | Pipeline completed |
| Missing auxiliary model, retain policy | 3 | 0 | 0 | 36 | Failure recorded; main continued |
| OTEL endpoint unavailable | 3 | 1 | 1 | 36 | JSONL and compaction continued |
| Telemetry disabled | 3 | Not recorded | Not recorded | 0 | Main completed; neither sink produced data |
| Recall after two capsules | 4 | 2 | 2 | 50 | Main returned `ORBIT blue` |
| Successful and failed read tools | 4 | 0 | 0 | 42 | Both tools and error status recorded |

The recall run put the project facts in the middle turns, not the preserved initial prompt or final question. This checks that facts survived replacement with capsules. All six observed capsules reduced a **223-token estimated source segment to 30 estimated tokens**, including the capsule wrapper. These are Pi estimates for synthetic segments, not a benchmark claim about quality, savings or provider caching.

The live pipeline used a 64-token auxiliary output cap and 30-second timeout. All calls returned without thinking deltas. Completed usage contained an explicit **reasoning: 0**, which survived normalization and export. No chain-of-thought content is needed to account for reasoning usage. Missing reasoning is still null in fixtures; reported nonzero counts survive in both producer adapters. A live reasoning-enabled run remains deferred as requested.

## Data and export verification

- Canonical JSONL has continuous recording sequences, run/session/operation correlation, lifecycle events, main and auxiliary usage, first-token timing, context estimates, capsule source indices/digests, reconstruction estimates, and tool timing/error metadata.
- Every main usage object matched the corresponding native Pi `message_end` usage exactly. Auxiliary source usage is retained separately, with the shared mapping version and completeness fields. Main and auxiliary calls are counted separately.
- **277 canonical events** from healthy export conditions matched the received OTLP payloads exactly, including `session.ended`. The outage condition retained another **36** locally. Telemetry-disabled produced no canonical/exported events.
- Replaying the outage JSONL exported all **36 events**, with zero failed/dropped events and identical canonical content.
- Native Pi JSON streams, session files, configurations, commands, manifests and OTLP receiver payloads remain under `artifacts/integration-luna/`. Only synthetic task content was used. A scan against the actual access/refresh credential values found no matches in artifacts.

The 34 successful model calls recorded across these final conditions total **6,796 input + 321 output = 7,117 tokens**, including seven auxiliary calls. Reasoning and cache counts were explicitly zero. Their Pi-reported cost sums to **$0.0017444**; this is source-reported cost, not independently priced billing. These totals exclude calibration/debug runs and the telemetry-disabled condition, whose auxiliary usage was deliberately unobserved. They are not a total invoice for this session.

## Changes made

1. Added an opt-in, bounded OTLP/HTTP JSON exporter in telemetry-core, called only after canonical append, with timeouts, failure counters and replay. Export failures do not stop JSONL or Pi.
2. Fixed a shutdown-order bug discovered live: core flushes before producer shutdown hooks, so it originally lost the final exported event. Producers can now await the optional protocol `flushTelemetry` helper after their last event; pi-telemetry does so.
3. Added explicit auxiliary `reasoning` configuration. Replaced its provisional usage mapper with the shared mapper, preserving exact `usage_reported`, unknown fields, reasoning counts, mapping provenance and completeness.
4. Added a reproducible live CLI driver and keyless three-plugin regression coverage, including disabled/absent-core behavior and the final OTLP shutdown event.

Initial startup also exposed stale local `file:` package installations. `bun install --frozen-lockfile` from the root restored the declared protocol/usage packages. Pi's home configuration is read-only in this environment, so the runs used an isolated writable copy. The copied OAuth token was refreshed through Pi after the first calibration returned an expired-token error; credentials were not added to the repository.

## Limits and remaining work

This verifies **generic OTLP transport to a local test receiver**, not a deployed collector or Langfuse UI. The exporter preserves events as zero-duration spans with a full redacted canonical JSON attribute. Nested generation spans, Langfuse usage attributes, automatic export retry/backoff, durable export-health events and remote attribute-size qualification remain open. JSONL is authoritative; backend attribute limits can truncate a large projected event.

Pi telemetry samples context before the later incremental hook; use `incremental.context_reconstructed` for the post-replacement estimate. Neither is an exact provider tokenizer measurement. Cache hits were zero, so live cache-hit accounting is not qualified. Transport retry counts and generic nested-tool model usage remain unavailable through the current public hooks. Capsules remain in memory, with source indices and hashes in telemetry and raw evidence in Pi sessions; durable capsule restoration/artifacts are not implemented.

The live matrix exercises retain fallback through an unavailable model. Timeout, empty/truncated/nonreducing responses, error policy and history divergence have focused fixture coverage, not separate paid live qualification. Native traditional compaction and retrieval were not exercised live. There is no container/Compose smoke infrastructure in this repository to run. Benchmark-required gating, full provenance finalization, pricing analysis and the remaining PLAN gates are not claimed complete.

## Reproduce and inspect

From the repository root, with an authenticated writable Pi agent directory:

```sh
bun install --frozen-lockfile
bun run check
PI_CODING_AGENT_DIR=/path/to/writable/pi-agent node scripts/integration-luna.mjs artifacts/luna-new-run
```

Use a new output directory each time. An optional third argument selects one condition, for example `recall` or `tool-calls`. The default now runs all nine conditions. Each uses the actual CLI and all three explicit `-e` paths. The driver records the command, config, native stream, sessions, JSONL, received OTLP, source hashes and artifact checksums. Its receiver implements the OTLP JSON request/response shape described by the [OTLP specification](https://opentelemetry.io/docs/specs/otlp/).

Evidence:

- [Seven-condition manifest](../artifacts/integration-luna/matrix-v2/manifest.json)
- [Recall manifest](../artifacts/integration-luna/recall/manifest.json)
- [Tool manifest](../artifacts/integration-luna/tool-calls/manifest.json)
- [Replay result](../artifacts/integration-luna/replay/result.json)
- [Final evidence index and source hashes](../artifacts/integration-luna/evidence-index.json)
- [Check output](../artifacts/integration-luna/check.log)

Base commit: `cdda43af34352eb8e342936a0202644203f0b14c`, with uncommitted integration changes on `main`. Later manifests include source hashes; the first seven-condition run recorded the base commit and dirty status rather than a complete source snapshot. The final evidence index includes the patch and source hashes. Artifacts are ignored by Git and have not been committed.
