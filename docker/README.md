# Disposable Pi tasks with persistent Langfuse

The runner executes each task in a new `docker compose run --rm` Pi container. It
copies the task repository to a separate workspace before each condition/repetition;
the original repository is never mounted writable. Langfuse and its databases keep
their state in named volumes, so experiments remain available between task runs.

## Start with the free smoke suite

Requirements: Docker Engine with Docker Compose, Bun 1.4.2, Git, and enough memory
for the Langfuse stack. Langfuse recommends 4 cores and 16 GiB for its Compose host.
Run these commands from the repository root:

```sh
bun install --frozen-lockfile
bun run experiments:smoke
```

This initializes local secrets if needed, builds the Pi image, starts Langfuse,
runs four fresh containers (two tasks × two conditions), then queries Langfuse to
check the task traces and experiment-item links. It uses a deterministic fake
provider, so no model account or paid model calls are needed. It leaves Langfuse
running at **http://localhost:3000**. The generated administrator email/password
are in `docker/.env`; that file and `docker/.secrets/` are ignored by Git and excluded
from the image. The full container smoke passed on 2026-09-21: four isolated tasks,
two experiments, expected compaction capsules, and API-verified Langfuse traces.
Evidence: `artifacts/experiments/batch-ac9628d6-81e8-4d2b-af2e-d5d41cea8729/`.
Langfuse web explicitly binds to `0.0.0.0` so its localhost health check succeeds.

For a local runner-only smoke without Docker:

```sh
bun run experiments:smoke:local
```

This uses the actual Pi CLI and isolated workspace directories but **not** containers
or a Langfuse server. It is restricted to fixture conditions. `bun run check` also
runs this path against a local OTLP test receiver and checks experiment attributes,
root/generation/tool relationships, usage, capsule creation and workspace isolation.

## Use Luna or another connected provider

Import only Pi's authentication and model configuration, never sessions or prompts:

```sh
bun run experiments:auth /path/to/your/pi/agent
bun run experiments:run configs/experiments/luna.json
```

Omit the auth path to use `~/.pi/agent`. Alternatively, put a provider API key in
`docker/.secrets/provider.env` and select its provider/model IDs in the suite. The
Luna example uses `openai-codex/gpt-5.6-luna` and reasoning `off` for both models.
Its auxiliary calls are capped at 64 output tokens. Unlike the fixture suite, it
makes real model requests.

Each container gets a fresh Pi home. Provider configuration is copied from the
private credential mount; refreshed OAuth credentials are copied back there after
the task, outside experiment artifacts. Runs within a suite are sequential. Use
one suite at a time with a shared OAuth credential store; parallel execution and
credential-refresh coordination are not implemented.

## Define a suite and vary parameters

Start from [smoke.json](../configs/experiments/smoke.json) or
[luna.json](../configs/experiments/luna.json). A suite has a stable `id`, a
`repetitions` count, `tasks`, and `conditions`. Each task has:

- `id`: a stable local dataset item identifier;
- `repo`: a local repository/snapshot path, relative to the suite JSON file;
- `prompts`: ordered user prompts delivered to one Pi session in that task's container.

Each condition specifies `provider`, `model`, `reasoning`, enabled `tools`,
`timeoutSeconds`, and the complete `compaction` configuration. Change thresholds,
auxiliary models, reasoning, system prompts, output limits, timeout, failure policy,
or pipeline length there. An optional `nativeCompaction: true` enables Pi's native
compaction; it is off in the smoke conditions. `fixture: true` is only for the
included fake provider. Unknown model IDs are not silently replaced.

For each invocation the runner creates:

```text
batch (new UUID)
  experiment = one condition × one repetition
    task trace = one task in one fresh container
      main generations, auxiliary generations, tools, capsules, lifecycle events
```

Each task occurs once per experiment. Repetitions receive separate experiment IDs.
Experiment names include suite, condition, repetition and a batch suffix. The suite
ID and task IDs are local dataset correlation IDs; the runner does not create a
managed Langfuse dataset. The experiment context and item/root IDs are propagated
to every span, as required by Langfuse's direct-OTEL experiment ingestion.

Open **Experiments** in Langfuse to compare conditions and open an item to inspect
its trace. Batch, condition, replicate, model, reasoning, threshold, pipeline settings,
prompt hashes, image ID and runtime code hash are included as filterable metadata.
The batch ID is also the Langfuse session ID. No evaluation scores are invented:
`evaluation` and benchmark eligibility remain unset until a benchmark/evaluator is
chosen. A task marked `completed` means Pi finished normally, not that the benchmark
problem was solved.

You can edit the suite between invocations without rebuilding the image. If plugin
or runner code changes, rebuild it. The controller resolves the image ID at startup
and uses that immutable ID for every task in the batch, even if its tag is rebuilt.

## Artifacts and data handling

Each invocation prints its artifact directory, defaulting to
`artifacts/experiments/batch-<uuid>/`. Set `PI_EXPERIMENT_OUTPUT` to change the base.

```text
manifest.json                         batch identity and task statuses
<condition>/<replicate>/<task>/
  workspace/                          disposable task copy and resulting edits
  output/
    manifest.json                     terminal task status and provenance
    runner.<recording>.jsonl           canonical control-plane events
    telemetry/<session>/<run>/*.jsonl  canonical plugin events
    pi.events.redacted.jsonl          redacted native Pi event stream
    sessions/*.json                   redacted native session entries
```

Manifests contain input/output workspace hashes, configuration/prompt hashes,
image ID, runtime source hashes/versions, per-recording artifacts, completion status
and export health. Credential files are never placed in artifacts. Private message
text, tool arguments/results, system prompts and streaming deltas are redacted from
native event/session artifacts and are not exported to Langfuse. The exact source
usage objects remain in canonical events. Repository copies and generated task
files remain local artifacts; they are not uploaded to Langfuse.

The workspace snapshot excludes `.git`, `node_modules`, `.env`, `.env.*` and
`.secrets`, and rejects symlinks or special files rather than following them into
host paths. Supply a self-contained source snapshot. Git history/submodules and
preinstalled task dependencies are not copied; add required tooling/dependencies to
a benchmark image or prepare the task snapshot when selecting a benchmark.

The image contains Node 26.9.0, Bun 1.4.2, Pi 0.86.1, Git, Python, ripgrep and the
three plugins. Images are pinned by registry digest in [images.lock.json](images.lock.json).
APT tool packages are installed at build time; the built image ID is recorded as
execution evidence. Tasks have 2 CPUs, 2 GiB RAM, a 256-process limit, a writable
512 MiB `/tmp`, a read-only root filesystem, no capabilities and no Docker socket.
Only their workspace, output and credential mounts are writable. The host controller
owns Docker. Pi's automatic extensions, skills, prompt templates and context files
are disabled; task instructions come from the suite prompts.

Task tools have network access for model requests and dependency retrieval. The Pi
container shares a network with Langfuse web but not the database network. All
host-published ports bind to loopback. This is a local experimental setup; benchmark
network restrictions and multi-tenant isolation are not qualified here.

## Operate and verify the stack

```sh
# Initialize secrets explicitly (refuses to overwrite an existing configuration)
bun run experiments:init

# Start only persistent infrastructure
 docker compose --env-file docker/.env -f docker/compose.yml up -d --wait

# Rebuild Pi after code changes
SOURCE_REVISION=$(git rev-parse HEAD) docker compose --env-file docker/.env -f docker/compose.yml build pi-agent

# Execute a custom suite
bun run experiments:run /absolute/path/suite.json

# Verify that Langfuse exposes each task root, generations and experiment-item link
bun run experiments:verify artifacts/experiments/batch-<uuid>

# Recover exports after Langfuse downtime, using the same projection and stable IDs
bun run experiments:replay artifacts/experiments/batch-<uuid>
bun run experiments:verify artifacts/experiments/batch-<uuid>

# Stop infrastructure while retaining experiment history
 docker compose --env-file docker/.env -f docker/compose.yml down
```

Ingestion is asynchronous. Verification waits up to two minutes per task by default;
set `LANGFUSE_VERIFY_TIMEOUT_MS` for a larger window or rerun verification later.
It uses Observations API v2 and the experiment-items API. It does not treat HTTP
export acceptance as proof of UI visibility. `down` preserves data; `down -v`
explicitly deletes named-volume history.

## Implementation boundaries

Core exports OTLP/HTTP JSON to `/api/public/otel/v1/traces` using Basic project
authentication and `x-langfuse-ingestion-version: 4`. Core remains domain-agnostic:
[the external projection](../shared/otel/pi-langfuse.ts) consumes normalized producer
usage, creates task roots and generation/tool observations, and attaches experiment
metadata. Unknown events keep their canonical JSON and generic observation.

Usage buckets do not overlap: reported reasoning is split out of output only in the
Langfuse projection; the original normalized/source usage is unchanged. Unknown
reasoning remains unknown. Cost pricing is still analysis-owned; Langfuse's inferred
prices are not authoritative benchmark costs. Pi's context timing includes hook
work, and context estimates remain estimates.

A timeout or process failure gets a terminal manifest, with missing usage marked
incomplete. Export failure is fail-open and separately marked degraded. Hard kills
can leave an unfinished trace until recovery; JSONL is replayable evidence. The
runner currently supports serial local-file suites, not a distributed scheduler,
managed-dataset synchronization, evaluators, or an adversarial sandbox. Those can
be added when the benchmark requirements are selected.

Sources: [Langfuse Compose deployment](https://langfuse.com/self-hosting/deployment/docker-compose),
[headless initialization](https://langfuse.com/self-hosting/administration/headless-initialization),
[OTEL attributes and authentication](https://langfuse.com/integrations/native/opentelemetry),
[experiment attributes](https://langfuse.com/integrations/native/opentelemetry/experiments),
[public API](https://api.reference.langfuse.com/).
