
# Incremental Compaction

Incremental Compaction evaluates whether immutable semantic-turn capsules can preserve agent quality while improving context growth, prompt-cache reuse, token use, cost, latency, and performance. The project develops extensions for vanilla Pi and a benchmark runner for reproducible tasks inside isolated Docker containers.

The initial comparison is raw history vs. mutable rolling summary vs. immutable capsules. Configurations vary compaction prompts, thresholds, models, and retrieval policies; each run records its exact code, container, configuration, metrics, and artifacts.

Read [AGENTS.md](AGENTS.md) before adding the runner, plugin, benchmarks, or analysis pipeline. Project reference notes in `sources/` are read-only.

Telemetry-core accepts arbitrary plugin events and metrics and owns structural validation, redaction, ordering, and persistence. Producer adapters own Pi/provider usage interpretation, preserving source usage alongside any versioned normalized view. Shared domain utilities keep those mappings consistent; analysis owns authoritative cost calculations. See [ARC.md](ARC.md) for ownership and [the telemetry interface](pi-plugins/telemetry-core/INTERFACE.md) for integration.

## Development checks

Use Bun 1.4.2. From the repository root:

```sh
bun install --frozen-lockfile
bun run check
```

`check` runs repository-wide ESLint, TypeScript checking, and all plugin tests. Individual commands are `bun run lint`, `bun run lint:fix`, `bun run typecheck`, and `bun run test`. GitHub Actions runs the same check on pushes and pull requests.

ESLint uses the recommended type-aware TypeScript rules for production code and tests, with additional checks for non-null assertions, type imports, exhaustive switches, and strict equality. It catches unhandled promises and unsafe `any` usage; warnings and unused suppression comments fail the check. The root configuration excludes read-only `sources/`, dependencies, and generated outputs. Add new TypeScript source directories to the root `tsconfig.json` (or give them their own project configuration) so typed linting can analyze them.

The root lockfile pins the repository development tools. The telemetry extension retains its own package and lockfile for standalone development; root checks cover both extensions without requiring separate plugin installs.

## Container experiments

See [docker/README.md](docker/README.md) for the disposable Pi task runner and
persistent Langfuse stack. `bun run experiments:smoke` builds the image, runs a free
fixture suite in fresh containers, and verifies its Langfuse experiment traces.
Suite JSON files select tasks, prompts, models, reasoning, compaction settings and
repetitions. Completion scoring remains unset until a benchmark is chosen.
