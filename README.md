
# Incremental Compaction

Incremental Compaction evaluates whether immutable semantic-turn capsules can preserve agent quality while improving context growth, prompt-cache reuse, token use, cost, latency, and performance. The experiments instrument Pi through the Picode agent harness, build incremental compaction into it, and run reproducible benchmark tasks inside isolated Docker containers.

The initial comparison is raw history vs. mutable rolling summary vs. immutable capsules. Configurations vary compaction prompts, thresholds, models, and retrieval policies; each run records its exact code, container, configuration, metrics, and artifacts.

Read [AGENTS.md](AGENTS.md) before adding the runner, plugin, benchmarks, or analysis pipeline. Project reference notes in `sources/` are read-only.
