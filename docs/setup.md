# Running the Pi experiments

This repository develops plugins for vanilla Pi and a Docker experiment runner to compare raw history with incremental compaction. Experiments record configurations, messages, provider usage, timing, compression gains, and provenance in local JSONL and Langfuse.

## First-time setup

Install Git, **Bun 1.4.2**, and Docker Engine with the Docker Compose plugin. Run the commands below from this repository's root. Allow enough disk space for benchmark images and model downloads; the full Langfuse stack is intended for a host with roughly 4 CPUs and 16 GiB RAM.

```sh
bun install --frozen-lockfile
bun run experiments:smoke
```

The smoke command initializes local credentials if needed, builds the Pi image, starts the persistent stack, runs two fixture tasks with both raw and incremental conditions, and verifies the resulting traces through the Langfuse API. It uses a deterministic fake provider: **no provider account or paid model calls are required**. Langfuse remains running afterward.

Open **http://localhost:3000** and sign in with `LANGFUSE_ADMIN_EMAIL` and `LANGFUSE_ADMIN_PASSWORD` from your local `docker/.env`. Select the `pi-compaction` project. Login is enabled; the runner's API authentication does not sign you into the browser.

For a fixture-only check without Docker or a live Langfuse server:

```sh
bun run experiments:smoke:local
```

## Shell file tools experiments

The optional [shell-file-tools plugin](../pi-plugins/shell-file-tools/README.md) bundles
Pi-compatible read/edit CLIs, JSON feedback over Unix sockets, Pi tool-feed
rendering, and per-implementation tool metrics. Single-image bash stdout becomes
a native Pi image attachment; pipes and redirections preserve binary bytes.
`--feedback-test` exercises synthetic notices/diffs; a selectable stub mode remains.
Select `fileTools` per condition, or omit it for default Pi.

```sh
bun runner/src/suite.ts configs/experiments/file-tools-parity.json --local
bun runner/src/smoke-file-tools.ts --build
```

The second command runs isolated keyless containers with networking disabled. See
the plugin README for standalone use, configuration and SSH socket forwarding.

## Credentials and configuration

Initialization generates the infrastructure passwords, Langfuse administrator account, project API keys, and encryption secrets. You do not need to obtain these from another service. To initialize explicitly without starting anything:

```sh
bun run experiments:init
```

Run initialization once. It refuses to overwrite an existing `docker/.env`; it is not a credential-rotation command. Keep the generated configuration with the persistent stack data. Changing bootstrap values after the database has been initialized is not an account-password reset.

| File | Purpose | What a new user must configure |
| --- | --- | --- |
| `docker/.env` | Stack passwords, Langfuse browser login, project API keys, ports and URL | Defaults work locally. Read the admin credentials here. If port 3000 is occupied, change both `LANGFUSE_PORT` and `LANGFUSE_URL` before starting. `MINIO_PORT` defaults to 9090. |
| `docker/.secrets/pi.env` | Generated Langfuse OTEL authentication headers | Nothing for the bundled stack. These use the project public/secret keys, not the administrator password. |
| `docker/.secrets/provider.env` | API keys passed into task containers | Add your provider key for real model runs, as described below. |
| `docker/.secrets/pi/` | Pi authentication and custom model definitions | Populate through OpenRouter setup or Pi credential import. |
| `configs/experiments/*.json` | Tasks, model IDs, reasoning, temperature, tools, logging and compaction | Select an example or create your own suite. Never put credentials here. |

`docker/.env` and `docker/.secrets/` are Git-ignored and excluded from Docker build context. Generated credential files have restrictive permissions. Do not commit credentials or private task data. Default experiment outputs and caches under `artifacts/` are also ignored.

### OpenRouter API-key setup

After first-time stack setup:

```sh
bun run experiments:openrouter:setup
```

Edit `docker/.secrets/provider.env` locally and add your own key:

```dotenv
OPENROUTER_API_KEY=<your-openrouter-api-key>
```

Then run the small live suite:

```sh
bun run experiments:openrouter
```

This uses **Kimi K3** (`openrouter/moonshotai/kimi-k3`) as the main model and **GPT-6 Luna** (`openai-codex/gpt-6-luna`) for compaction. Kimi uses your OpenRouter API key and account credit. Luna uses Pi's saved Codex OAuth login; import an authenticated host Pi login with `bun run experiments:auth`. Both credentials are required for incremental conditions.

The setup command adds custom Luna definitions to `docker/.secrets/pi/models.json`, preserving existing keys and definitions. The Codex route uses [codex-models.json](../configs/experiments/codex-models.json); its 272,000-token context budget matches the local Codex catalog, and reasoning `off` sends effort `none`. The optional OpenRouter definition remains in [openrouter-models.json](../configs/experiments/openrouter-models.json). Pricing fields are informational API metadata, not authoritative Codex subscription costs. No image rebuild is needed after changing credentials or model definitions.

The default [OpenRouter suite](../configs/experiments/openrouter.json) is a small integration test with Kimi reasoning `low`, not a full benchmark. For two greeting requests per condition, with compaction before every request and no extra auxiliary context:

```sh
bun run experiments:run configs/experiments/openrouter-hello.json
```

### Existing Pi login or another provider

For an already authenticated host Pi installation, import its credentials and model definitions:

```sh
bun run experiments:auth
# Or select a different Pi agent directory:
bun run experiments:auth /absolute/path/to/pi/agent
```

The default source is `~/.pi/agent`. The import requires `auth.json` and copies it plus any `models.json` and `models-store.json`; it does not copy sessions or prompts. Authenticate with your host Pi first if you use this route. Alternatively, place the provider's supported API-key environment variable in `docker/.secrets/provider.env` and choose matching provider/model IDs in the suite. Custom models also need a Pi model definition in `docker/.secrets/pi/models.json`.

Each task gets a fresh Pi home populated from the private credential mount. Refreshed OAuth credentials are copied back to that store after the task. Use one suite at a time when sharing OAuth credentials; concurrent refresh coordination is not implemented.

## Define and run experiments

A suite runs **every task × every condition × every repetition**, sequentially. Each combination gets a fresh container and workspace; multiple prompts within one task share one Pi session. Each invocation creates a new batch.

Copy an existing suite into `configs/experiments/` and edit it. This complete example runs one task with incremental compaction; save it as `configs/experiments/my-suite.json`:

```json
{
  "version": 1,
  "id": "my-suite",
  "repetitions": 1,
  "tasks": [
    {
      "id": "write-greeting",
      "repo": "../../runner/fixtures/repo",
      "prompts": ["Create greeting.txt containing exactly Hello world followed by a newline. Read it back to verify it."]
    }
  ],
  "conditions": [
    {
      "id": "incremental",
      "provider": "openrouter",
      "model": "moonshotai/kimi-k3",
      "reasoning": "high",
      "temperature": 0,
      "tools": ["read", "bash", "edit", "write", "grep", "find", "ls"],
      "timeoutSeconds": 600,
      "nativeCompaction": false,
      "recordContents": true,
      "exportContents": true,
      "compaction": {
        "enabled": true,
        "thresholdTokens": 0,
        "historyContextTokens": 0,
        "telemetry": true,
        "failurePolicy": "retain",
        "pipeline": [
          { "type": "terminal", "enabled": true },
          { "type": "json", "enabled": true },
          {
            "type": "llm",
            "provider": "openai-codex",
            "model": "gpt-6-luna",
            "reasoning": "off",
            "temperature": null,
            "systemPrompt": "Compress faithfully and neutrally. Preserve exact code, data, errors, conclusions, and task requirements. Do not add advice or invent information.",
            "maxOutputTokens": 4096,
            "timeoutMs": 90000
          }
        ]
      }
    }
  ]
}
```

```sh
bun run experiments:run configs/experiments/my-suite.json
```

To compare with raw history, duplicate the condition, set its `id` to `raw`, and set `compaction.enabled` to `false`. Keep other settings identical. For compaction-only experiments, include only the incremental condition. IDs must be unique within tasks or conditions and contain letters, digits, dots, underscores, or hyphens, starting with a letter or digit.

| Setting | Behavior |
| --- | --- |
| Task `repo` | Source snapshot path, resolved relative to the suite JSON. Copied independently for every run. |
| Task `prompts` | Ordered user prompts in one Pi session. Software benchmark tasks normally use one issue prompt. |
| `provider`, `model`, `reasoning` | Explicit main-model selection. Supported reasoning depends on the provider/model. |
| `temperature` | Main-model sampling temperature; defaults to 0. Auxiliary temperature is configured separately and also defaults to 0 in suites. Explicit `null` omits the parameter; use it for Codex Luna. |
| `tools`, `timeoutSeconds` | Enabled Pi tools and task timeout. An empty tools list disables tools. |
| `nativeCompaction` | Pi's native compaction; defaults to disabled for these experiments. |
| `thresholdTokens` | Estimated uncompressed-tail token threshold. `0` compacts before every API request, including tool continuations and the first prompt. |
| `historyContextTokens` | Auxiliary context budget for whole older compressed groups. `0` sends only the new tail; extra context is not itself recompressed. |
| `failurePolicy` | `retain` keeps a failed range unchanged and finalizes it without retrying that range; `error` fails the operation. |
| Pipeline `enabled` | Enables/disables individual stages. Terminal and JSON filters run before the auxiliary model. |
| LLM stage | Auxiliary provider/model, reasoning, temperature, prompt, output-token limit and timeout in milliseconds. |

The terminal stage removes ANSI color/style escape sequences. It is not a general ASCII-art or log-line remover. The JSON stage removes whitespace outside strings in valid whole JSON tool payloads, preserving literal values. Both operate on tool-result payload text, not tool IDs, arguments, or the plugin's prompt framing. Stage events report estimated token and character gains and duration.

The auxiliary `systemPrompt` is combined with the mandatory structured-output and fidelity rules in [prompt.ts](../pi-plugins/incremental-compaction/src/prompt.ts). Tool IDs and other structural fields are restored programmatically. Finalized history stays immutable.

### Preparing software benchmarks

The runner does not automatically download a benchmark, prepare repositories, or grade solutions. For SWE-bench-style tasks:

1. Obtain the task's issue prompt, required base revision, and official evaluation tests.
2. Prepare a source snapshot at that revision and set the task's `repo` to its path. Put the issue prompt in `prompts`.
3. Prepare a compatible Pi task image containing the benchmark's language/runtime dependencies. Select it with `PI_IMAGE` below. A benchmark image alone is not necessarily a compatible Pi runner image; see [the Docker setup](../docker/README.md).
4. Run the suite, then evaluate each resulting `workspace/` with the benchmark's tests in its required environment. Record pass/fail separately from runner completion.

Workspace copying excludes `.git`, `node_modules`, `.env`, `.env.*`, and `.secrets`, and rejects symlinks and special files. Supply a self-contained snapshot and install required dependencies in the task image or prepare them explicitly. The runner uses one selected image per batch; tasks requiring different images need separate invocations or additional orchestration.

The committed `swebench-live-*-pair.json` configurations document previous experiments, but their prepared snapshots and grading scripts under ignored `artifacts/` are local run inputs, not a ready-to-run benchmark installation in a fresh clone. A manifest status of `completed` means Pi finished normally, **not that the task passed its tests**.

## Results, messages, and Langfuse

The runner prints the new batch directory:

```text
artifacts/experiments/batch-<uuid>/
  manifest.json
  <condition>/<replicate>/<task>/
    workspace/                         task copy, including agent changes
    output/
      manifest.json                    task status and provenance
      runner.<recording>.jsonl          controller events
      telemetry/<session>/<run>/*.jsonl plugin events and source usage
      pi.events.redacted.jsonl          native Pi event stream
      sessions/*.json                   native session entries
```

The batch manifest groups runs and their statuses. Task manifests record configuration, code/image identity, hashes, and export health. Workspace files are local artifacts; they are not automatically uploaded to Langfuse.

`recordContents: true` retains message/tool content in local logs, including native Pi streaming deltas and copied session entries. Streaming evidence is retained even when a request times out before its final response. `exportContents: true` additionally sends canonical content records to Langfuse and requires recording to be enabled; native stream/session artifacts remain local. Set both to `true` to inspect the actual requests and responses, as the live examples do. Omitted switches default to off. Secret redaction still applies, and the native log filename retains `redacted` even when content recording is enabled. Content-enabled logs can contain source files and task data; use public or otherwise appropriate experiment inputs.

In Langfuse, open **Experiments** to compare conditions and inspect task traces. Each Pi invocation is a Langfuse session, with a task root trace and child main-model, auxiliary-model, and tool observations. Batch, condition, and repetition are metadata; the batch is not the session ID.

JSONL preserves provider-reported usage, including available cache and reasoning fields. Missing fields are unknown, not zero. Exported Pi cost values are model-catalog estimates; compare them with current provider rates or billing before treating them as actual spend. Compaction-stage token gains are estimates, distinct from provider-billed tokens.

```sh
bun run experiments:verify artifacts/experiments/batch-<uuid>

# Re-export recorded telemetry after a Langfuse outage:
bun run experiments:replay artifacts/experiments/batch-<uuid>
bun run experiments:verify artifacts/experiments/batch-<uuid>
```

Ingestion is asynchronous. Verification waits up to two minutes per task by default; set `LANGFUSE_VERIFY_TIMEOUT_MS` to increase that window.

## Stack operation and cache reuse

PostgreSQL holds application metadata, ClickHouse stores observations, Redis handles queues/cache, and MinIO provides object storage. Langfuse web and worker use these services. Docker named volumes preserve their data between runs.

```sh
# Start an initialized stack:
docker compose --env-file docker/.env -f docker/compose.yml up -d --wait

# Rebuild after changing plugin or runner code:
docker compose --env-file docker/.env -f docker/compose.yml build --build-arg SOURCE_REVISION="$(git rev-parse HEAD)" pi-agent

# Inspect services and recent logs:
docker compose --env-file docker/.env -f docker/compose.yml ps
docker compose --env-file docker/.env -f docker/compose.yml logs --tail=100 langfuse-web langfuse-worker

# Stop services, retaining stored experiment history:
docker compose --env-file docker/.env -f docker/compose.yml down
```

Suite JSON changes do not require an image rebuild. The runner pins the selected image ID for the duration of a batch. Avoid `down -v` unless you intend to delete the stack's named-volume data. Published ports bind to localhost; on a remote host, use port forwarding to access the UI locally.

Optional host-side overrides:

| Environment variable | Default and purpose |
| --- | --- |
| `PI_IMAGE` | `incremental-compaction/pi:1.10.0`; select an already built compatible task image. |
| `PI_EXPERIMENT_OUTPUT` | `artifacts/experiments`; change the output base directory. |
| `PI_MODEL_CACHE_DIR` | `artifacts/cache/huggingface`; select the shared Hugging Face download cache, or `off` to disable it. |

For example:

```sh
PI_IMAGE=my-benchmark-pi:latest PI_EXPERIMENT_OUTPUT=/absolute/path/results bun run experiments:run configs/experiments/my-suite.json
```

Docker suite runs mount the shared Hugging Face cache at `/model-cache` and set the Hub, Transformers, and Xet cache variables. Downloads can be reused across fresh task containers while workspaces remain separate. Authentication files are not shared through this cache. New models/revisions still download, and metadata checks can still access the network; this does not enable offline mode or cache every package manager. Use consistent cache preparation when comparing timings. Direct Compose task invocations do not automatically receive the runner's cache mount.

## Development and reference

```sh
bun run check
```

This runs ESLint, TypeScript checking, and tests. Individual commands are `bun run lint`, `bun run lint:fix`, `bun run typecheck`, and `bun run test`. Run checks before committing and the relevant container smoke when changing runtime behavior.

Read [AGENTS.md](../AGENTS.md), [ARC.md](../ARC.md), and [PLAN.md](../PLAN.md) before implementation changes. `sources/` is read-only. The independently installable plugins live under `pi-plugins/`; only telemetry-core writes telemetry sinks. See [the telemetry interface](../pi-plugins/telemetry-core/INTERFACE.md) and [Docker details](../docker/README.md) for implementation contracts and container internals.

## Automatic experiment reports and dashboards

Every suite now writes `report.html`, `report.json`, `report.csv`,
`report-tokens.svg`, and `report-cost.svg` into its batch directory, including
handled failures and cancellations. Open the HTML directly in your browser.
The output base also contains `report-dashboard.html`, linking reports across
batches in execution order. Reports include main/auxiliary token accounting,
cache usage, cost estimates, context trajectories, turns, tool calls, compression
failure counts/reasons and per-stage gains. JSON retains nullable totals, known
subtotals and coverage; missing measurements are not zero.

Docker suites automatically publish derived scores to the existing Langfuse task
roots and create **Incremental Compaction · experiment reports v1** under
**Dashboards**. Main/auxiliary usage and catalog cost charts use original OTEL
generations; reporting does not create duplicate generations. Each condition and
repetition is still a separate experiment, linked by batch metadata, and each Pi
invocation remains its own session. Use **Experiments** to compare configurations.

Langfuse score time charts use publication time, so historical backfills appear
when published. The local history dashboard uses original execution times.
Compression attempts and failures are separate dashboard totals: divide their
sums for overall failure rate, rather than averaging per-task percentages.

Rebuild reports without any model calls:

```sh
bun run experiments:report artifacts/experiments/batch-<uuid>

# Backfill all batches within a campaign, publish scores, and provision the dashboard:
bun run experiments:report artifacts/experiments/my-campaign --recursive --publish --dashboard
```

`--publish` is explicit for manual reporting; local fixture suites do not publish.
Set `PI_REPORT_PUBLISH=0` to disable automatic publication for Docker suites.
Publication uses the generated Langfuse credentials from `docker/.env`.
`report-publication.json` records export status; rerun with `--publish` after an
outage. Stable score IDs make retries idempotent. Reporting/export failure does
not change the task result. Dashboard provisioning uses Langfuse's version-dependent
`/api/public/unstable` API; local reports still work without it.

Costs default to **Pi catalog estimates, not actual charges**. For reproducible
repricing, supply `--pricing /path/pricing.json`, or set `PI_REPORT_PRICING` for
automatic reports. The file has this shape (rates below are illustrative):

```json
{
  "id": "my-provider-rates-YYYY-MM-DD",
  "source": "URL or description of the rate snapshot",
  "currency": "USD",
  "models": {
    "provider/model-id": {
      "input": 1.0,
      "output": 2.0,
      "cache_read": 0.1,
      "cache_write": 1.0
    }
  }
}
```

Rates are USD per million tokens; include every main/auxiliary model used. Missing
rates produce unknown derived costs, not a fallback price. Derived and catalog
costs remain separate. This simple rate table does not model tiered/provider-route
pricing or claim invoice accuracy.

A grader can write `output/evaluation.json` for each task:

```json
{
  "resolved": true,
  "evaluator": "my-test-grader/v1",
  "scope": "Exact test suite and revision evaluated"
}
```

Regenerate reports after grading. The existing SWE module grader's
`output/evaluation/result.json` is also supported, preserving its restricted scope;
its local success is not presented as an official full-benchmark score. Without
evaluation evidence, success stays unknown. Grouped cost per solved task includes
costs of failures and requires complete evaluation and derived cost coverage.
