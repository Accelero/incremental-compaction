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

### OpenRouter Kimi K3 with Codex GPT-6 Luna compaction

From the repository root, using Bun 1.4.2:

```sh
bun run experiments:openrouter:setup
# Edit docker/.secrets/provider.env and set OPENROUTER_API_KEY to your key.
bun run experiments:auth  # Import an authenticated host Pi Codex login.
bun run experiments:openrouter
```

The dedicated [suite](../configs/experiments/openrouter.json) runs both raw and
incremental conditions using `openrouter/moonshotai/kimi-k3` with `low` reasoning.
Compaction uses `openai-codex/gpt-6-luna` with reasoning `off`, a 256-token
output cap, and a 60-second timeout. This is a small live smoke suite with an
80-token compaction threshold, not a production benchmark configuration.

Setup preserves existing credentials and model definitions. It adds Luna routes to
`docker/.secrets/pi/models.json`, because Pi 0.86.1's bundled catalog lacks it.
Compose loads `OPENROUTER_API_KEY` from the ignored `provider.env`; each task
copies the custom model configuration and Pi OAuth credentials into its fresh Pi
home. Kimi uses OpenRouter credit; Luna uses the saved Codex login. No image
rebuild is needed after credential/model changes. Keep credentials in the ignored
secret files, never in suite JSON or commands.

The [Codex Luna definition](../configs/experiments/codex-models.json) maps `off` to
`reasoning.effort: "none"`. Its context budget is 272,000 tokens, matching this
machine's Codex catalog. The optional [OpenRouter definition](../configs/experiments/openrouter-models.json)
remains available for explicitly configured API-key-only runs. Prices are
informational API metadata, not authoritative Codex subscription costs.

For a two-request greeting test per condition:

```sh
docker compose --env-file docker/.env -f docker/compose.yml build pi-agent
bun run experiments:run configs/experiments/openrouter-hello.json
```

This suite disables tools and uses `thresholdTokens: 0` and
`historyContextTokens: 0`. Each new tail is compressed before sending it, including
request one's initial prompt. Verify two successful `model_call.completed` events
per condition, two auxiliary completions and two capsule creations in the
incremental condition, and outgoing `incremental.request_context` capsule counts
of `[1, 2]` (raw: `[0, 0]`). Failed compaction does not qualify as a successful
integration test even if Pi continues. The keyless request-loop contract test also
exercises actual tool calls within one user turn and checks the serialized HTTP
message prefix remains unchanged across three main requests.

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
Each native Pi session is a Langfuse session; the batch ID remains metadata. No evaluation scores are invented:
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

## Request and response content recording

Benchmark conditions now explicitly set `recordContents: true` and
`exportContents: true`, enabling content in both local JSONL and Langfuse.
Canonical `output/telemetry/.../events.*.jsonl` files record:

- `model_call.request_content`: main provider request body after compaction.
- `model_call.response_content`: Pi's returned assistant message.
- `incremental.aux_call.request_content` and `.response_content`: compression
  requests (including reference/target markers) and replies.
- `tool_call.result_content`: tool results, including those compressed afterward.

Each event includes the call/tool correlation IDs, `content_record: true`, a
`redaction_applied` marker and `payload.body`. Requests are snapshots from Pi's
public provider-payload hooks; no HTTP authentication headers are captured.
Response bodies are Pi-normalized messages. Providers that bypass public payload
hooks (including the deterministic smoke fixture) cannot supply wire-body evidence.

Files remain Git-ignored and mode 0600. Known secrets, credential fields and common
credential patterns are removed; ordinary benchmark content is retained. Raw Pi
stream/session artifacts remain redacted as before. Recording does not reconstruct
content omitted from earlier runs. It does not guarantee arbitrary secret formats
can be detected, so use isolated public benchmark workspaces.

To also view sanitized content in Langfuse, set `exportContents: true` on the
condition. Content appears in linked input/output observations under each model
call or tool, without duplicating token usage. The switch requires
`recordContents: true`; otherwise suite validation fails. Local-only content is
excluded from live OTEL and replay. Leave both options absent/false for the normal
metadata-only behavior. For direct Pi use, the equivalent environment variables
are `PI_TELEMETRY_RECORD_CONTENTS=1` and `PI_TELEMETRY_EXPORT_CONTENTS=1`.

Experiment conditions support optional `temperature` (0–2). The runner loads a
sampling extension before telemetry to set this field on each main provider
payload, independently of compaction. LLM compaction pipeline blocks separately
support `temperature`, passed through Pi's stream options. The suite parser defaults
omitted main and auxiliary temperatures to 0. Explicit `null` omits the parameter;
Codex Luna blocks use this because Codex rejects temperature. Numeric overrides remain supported.
Standalone Pi/plugin usage outside the runner preserves provider defaults on omission. Recorded request contents
show the value sent; `temperature_requested` metadata is not confirmation that a
provider honored it. In particular, Luna does not advertise temperature support.

### Shared Hugging Face download cache

Docker suites reuse `artifacts/cache/huggingface/` across fresh task containers.
Only Hub downloads and Xet chunks are mounted at `/model-cache`; credentials,
Pi sessions, workspaces and outputs remain separate. The runner sets
`HF_HUB_CACHE`, legacy `HUGGINGFACE_HUB_CACHE` / `TRANSFORMERS_CACHE`, and
`HF_XET_CACHE`, so changing the task's temporary HOME does not lose downloaded
models. Direct `docker compose run` invocations do not configure this runner mount.

Override the host location with `PI_MODEL_CACHE_DIR=/absolute/path` (relative
paths resolve from the repository), or use `PI_MODEL_CACHE_DIR=off` for isolated
cold-cache experiments. The runner creates directories as the user who also runs
the task containers. Default cache contents are Git-ignored.

New models/revisions still need an initial download, and online libraries may
check remote metadata. This does not force offline mode. Existing running
containers are unchanged; subsequently launched suites use the shared cache.
The batch manifest and run metadata record whether sharing is enabled. Compare
latency using consistent warm-cache conditions; cache reuse changes download time.
