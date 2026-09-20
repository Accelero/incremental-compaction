# Incremental Compaction development guidance

This repository develops extensions and benchmarks for vanilla Pi. Keep changes focused on Pi plugin development and its supporting test infrastructure.

## Before working

- Read [ARC.md](./ARC.md) before changing architecture, event schemas, extension boundaries, or data ownership.
- Read [PLAN.md](./PLAN.md) before selecting or changing implementation milestones.
- Treat `ARC.md` and `PLAN.md` as authoritative; do not duplicate their detail here.

## Repository rules

- Treat everything under `sources/` as read-only. Never edit, rename, move, or delete it.
- Keep implementation and generated outputs outside `sources/`.
- Never commit credentials, authorization headers, private prompts, unredacted private data, or transient build artifacts.
- Use vanilla Pi terminology and public extension APIs. Do not introduce a Picode dependency.
- Preserve normal Pi behavior when telemetry or incremental compaction is disabled.

## Plugin rules

- Keep `telemetry-core`, `pi-telemetry`, and `incremental-compaction` independently installable under `pi-plugins/`.
- Send producer events through the shared Pi event channel defined in `ARC.md`; only `telemetry-core` writes telemetry sinks.
- Keep telemetry-core domain-agnostic. Producer adapters/shared domain utilities own usage normalization and preserve exact source usage; analysis owns authoritative cost calculations. Core validates generic structure, not model/provider semantics.
- Keep strategies, models, prompts, thresholds, context budgets, and retrieval policies explicit in configuration.
- Keep capsules immutable and append-only, with stable IDs and source-turn references.
- Preserve raw evidence externally where practical; compacted context must not silently become the only record.
- Record provider usage exactly as reported. Missing usage or cache fields are unknown, not zero.
- Redact secrets and sensitive payloads before persistence or export.

## Verification

- Pi is installed and available as `pi`. Test plugins directly from the repository root with `pi -e ./pi-plugins/<plugin>/index.ts`; repeat `-e` to load multiple plugins in the architecture-defined order. For incremental compaction, add `--incremental-compaction-config /absolute/path/config.json` to exercise the enabled path.

- Add focused unit, schema, and extension contract tests for changed behavior.
- Test enabled and disabled paths so instrumentation does not alter Pi semantics.
- Before every commit, run `bun run lint` from the repository root and fix all ESLint errors and warnings. Do not commit while lint issues remain or bypass rules to make the check pass. `bun run lint:fix` applies available automatic fixes; rerun lint afterwards.
- Run `bun run check` from the repository root before committing (ESLint, TypeScript, and tests), plus any relevant container smoke test.
- Do not claim an empirical improvement without a reproducible run artifact tied to its code, configuration, benchmark, and model versions.
