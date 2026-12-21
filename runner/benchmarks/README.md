# Paired file-tool benchmark

The multi-file follow-up uses Falcon 4.0.2 and explicit WebSocket sink registration.
It requires existing implementation, typing, tests and documentation to change;
the grader checks meaningful changes in four files as well as behavior. Both
conditions use Kimi K3 low reasoning, temperature 0, no compaction, and a matched
1200-second time limit. No artificial splitting of edits is requested.

The subscription follow-up keeps the same task, grader and paired conditions,
using `openai-codex/gpt-6.1-sol` at low reasoning. Run
`bun runner/src/openrouter.ts` to add the model while preserving existing credentials.
Existing Pi OAuth credentials must be present in `docker/.secrets/pi/auth.json`.
Then use `configs/experiments/file-tools-falcon-codex.json` with the same image:

```bash
PI_IMAGE=incremental-compaction/falcon-tools:v1 PI_MODEL_CACHE_DIR=off PI_REPORT_PUBLISH=0 PI_TELEMETRY_OTEL_ENDPOINT='' bun runner/src/suite.ts configs/experiments/file-tools-falcon-codex.json
```

Both conditions use provider-default sampling (explicit `temperature: null`).
The explicit 272000-token context window matches the local Codex catalog; public
API rates in the model definition are Pi reference estimates, not subscription
charges. See the [model specification](https://developers.openai.com/api/docs/models/gpt-6.1-sol)
and [subscription pricing guidance](https://learn.chatgpt.com/docs/pricing).
The empty endpoint disables live OTLP; `PI_REPORT_PUBLISH=0` keeps derived reports
local as well. Omitting these overrides preserves normal telemetry defaults.

```bash
python3 runner/benchmarks/falcon.py prepare
docker build -f docker/pi/Dockerfile --build-arg SOURCE_REVISION="$(git rev-parse HEAD)" -t incremental-compaction/pi:1.10.0 .
docker build -f docker/benchmarks/falcon.Dockerfile -t incremental-compaction/falcon-tools:v1 .
python3 runner/benchmarks/falcon.py baseline
PI_IMAGE=incremental-compaction/falcon-tools:v1 bun runner/src/suite.ts configs/experiments/file-tools-falcon.json
python3 runner/benchmarks/falcon.py grade artifacts/experiments/BATCH
bun runner/src/report.ts artifacts/experiments/BATCH
```

The original sink and WebSocket test modules, the submitted sink tests, and seven
held-out behavior/type checks run in isolated grading containers. Optional media
and compiled-extension tests skip. Four meaningful existing-file changes are an
additional task requirement. This contract is a local feature task derived from
the WebSocket sink issue, not the original upstream patch or an official score.
Grader v2 holds WebSocket responders open until a client acknowledgement, so
automatic close on handler return does not race the simulator's client read.
It writes `baseline-v2` and `evaluation-v2`; prior v1 outputs remain available.

## Initial single-edit task

One freezegun keyword-regression task, two fresh workspaces, one repetition.
Both native and incremental compaction are disabled. Kimi K3 (low reasoning), sampling, prompts,
task budget, source snapshot, and container image are matched. The second
condition enables shell-file-tools with the same Pi editing algorithm.

```bash
python3 runner/benchmarks/freezegun.py prepare
docker build -f docker/pi/Dockerfile --build-arg SOURCE_REVISION="$(git rev-parse HEAD)" -t incremental-compaction/pi:1.10.0 .
docker build -f docker/benchmarks/freezegun.Dockerfile -t incremental-compaction/freezegun-tools:v1 .
python3 runner/benchmarks/freezegun.py baseline
PI_IMAGE=incremental-compaction/freezegun-tools:v1 bun runner/src/suite.ts configs/experiments/file-tools-freezegun.json
python3 runner/benchmarks/freezegun.py grade artifacts/experiments/BATCH
bun runner/src/report.ts artifacts/experiments/BATCH
```

The preparer verifies the pinned archive's SHA-256. Credentials remain in the
existing private Compose mounts. The baseline must fail four of six regression
cases and pass the original upstream suite. The grader mounts workspaces read-only,
disables network access, and evaluates the original upstream tests plus held-out
checks kept outside agent context. Optional maya support is not installed; those
upstream tests skip. Dependency versions and the resulting image ID are recorded.
This local evaluation does not claim official SWE-bench coverage.

Reports derive tool counts/outcomes/timing from the common Pi telemetry channel.
Native model tool calls and nested CLI operations are separate populations. A
CLI operation timer excludes process startup; its enclosing bash timer includes
startup, socket feedback, and all other commands in that invocation. Ordinary
shell writes/searches are bash calls and do not acquire invented logical tool
events. A successful shell command can conceal an earlier failing command unless
the shell propagates its status; CLI lifecycle events still record that failure.
One paired run is descriptive and cannot establish a reliability advantage.

## Ten-task editor ablation

`file-tools-edit-heavy.json` runs Falcon again and nine pinned SWE-bench Verified
issues. Reference implementations change three to six implementation files;
solutions need not artificially match that count. The three conditions retain
all settings except the tool surface: default Pi; only native edit removed, with
CLI edits through bash; and the full bash-only plugin. Each task runs once per
condition with GPT-6.1 Sol low, provider-default sampling, no compaction, and a
1200-second budget. Luna low is configured but makes no calls.

`edit-heavy-sources.json` pins source archives, patch checksums, public issue
statements, test commands and selection evidence. Gold/test patches are fetched
only into host artifacts outside agent workspaces and images. Dataset-server
responses are mutable: patch checksums must match the registry. Four internal
Django documentation-image symlinks are materialized as copies so fresh-workspace
copying remains safe. All tasks share Python 3.9.23 and pinned dependencies.

```bash
python3 runner/benchmarks/falcon.py prepare
python3 runner/benchmarks/edit_heavy.py prepare
docker build -f docker/pi/Dockerfile --build-arg SOURCE_REVISION="$(git rev-parse HEAD)" -t incremental-compaction/pi:1.10.0 .
docker build -f docker/benchmarks/edit-heavy.Dockerfile -t incremental-compaction/edit-heavy:v1 .
python3 runner/benchmarks/edit_heavy.py controls
python3 runner/benchmarks/falcon.py baseline --image incremental-compaction/edit-heavy:v1
PI_IMAGE=incremental-compaction/edit-heavy:v1 PI_MODEL_CACHE_DIR=off PI_REPORT_PUBLISH=0 PI_TELEMETRY_OTEL_ENDPOINT='' bun runner/src/suite.ts configs/experiments/file-tools-edit-heavy.json
python3 runner/benchmarks/edit_heavy.py grade artifacts/experiments/BATCH
PI_REPORT_PUBLISH=0 bun runner/src/report.ts artifacts/experiments/BATCH
PYTHONDONTWRITEBYTECODE=1 python3 runner/benchmarks/edit_heavy_report.py artifacts/experiments/BATCH
```

Before agents run, every original snapshot must fail feature tests and its public
reference patch must pass the same selected cases. Task grading overlays pinned
held-out tests onto an isolated copy of the agent implementation; changes to the
agent's own tests cannot weaken those tests. Django's middleware case uses the
focused deprecation middleware module, excluding unrelated long cache timing
tests. All other selected modules are those touched by the dataset test patch.
Falcon retains its existing v2 feature contract. This uses actual Verified issues
but is **local selected-module evaluation, not official SWE-bench scoring**.

Runs execute sequentially with fresh workspaces to avoid shared OAuth refresh
races and concurrent test workloads affecting timings. Conditions are run in
fixed order, so this single repetition does not control temporal effects. Compare
edit execution errors separately from task correctness, parent bash errors,
model-visible call counts and nested CLI operation timings. Reports remain local.

Falcon grader v3 adds per-case event-loop isolation for Python 3.9; its seven
behavioral assertions and lifecycle acknowledgement contract are unchanged. V2
artifacts are retained. Before this suite, the v3 original snapshot reproduces
six failures and the unchanged previously successful patch passes all checks.

The tool report also audits successful editor events against existing-file changes.
It flags direct shell appends and native writes separately; generated/new files do
not acquire invented editor calls. Runtime verification checks every recorded
main request for low reasoning, default sampling and the expected tool set, plus
CLI parent correlation, socket diagnostics and zero auxiliary/capsule calls.
