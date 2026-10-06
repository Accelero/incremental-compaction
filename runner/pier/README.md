# Local DeepSWE with instrumented Pi

`experiment.py` wraps the official pinned Pier `Trial` lifecycle. It does not
implement a replacement verifier. All builds, agents, and grading run in local
Docker. No GitHub Actions or remote CI are involved.

The initial configuration is `configs/experiments/deepswe-five-tools.json`:
one task per language selected by a deterministic SHA-256 ordering, three modes,
GPT-6 Luna max via this machine's Codex OAuth, provider-default temperature,
and no compaction. Mode order rotates across tasks; three variants run concurrently when resources permit.
All images are preloaded. Each trial gets two physical cores (including SMT
siblings), a two-CPU quota, and 8 GiB memory. Two physical cores and at least
6 GiB host memory are reserved. Credentials are copied into private per-trial
stores; a group starts only if the access token outlives its timeout.
The official 10800-second task limit remains; Pi stops 30 seconds earlier so its
telemetry can finalize. Five tasks are a pilot, not a full-benchmark score.

Modes:

- `default-pi`: the previous experiment's seven native Pi tools plus telemetry.
- `edit-only-cli`: remove native edit and describe `pi-file-edit` through bash.
- `bash-only-cli`: only wrapped bash, with `pi-file-read`, `pi-file-edit`, `rg`,
  `rg --files`, listing and file-writing guidance in the system prompt and tool
  description. These reuse pinned Pi editing behavior.

## Prepare

Clone upstream repositories outside `sources/`, then check out the revisions in
the experiment config. Install Pier's frozen dependencies with `uv sync --frozen
--no-dev`. Use Bun 1.4.2 and Node 22.23.2 Linux x64 binaries. Install this repo's
frozen dependencies with Bun 1.4.2 before packaging.

```bash
git clone https://github.com/datacurve-ai/pier /tmp/deepswe-pier
git -C /tmp/deepswe-pier checkout 4d3c14041d16443f3f9f460dcdf23629994a304e
git clone https://github.com/datacurve-ai/deep-swe /tmp/deepswe-tasks
git -C /tmp/deepswe-tasks checkout 0b9fabbb63b9104d678fe965e1632f2dd9eaa2ea
uv sync --project /tmp/deepswe-pier --frozen --no-dev
python3 -m runner.pier.experiment prepare --node /path/to/node --bun /path/to/bun
docker compose --env-file docker/.env -f docker/compose.yml up -d --wait
```

Preparation imports only the necessary Codex OAuth credential into
`docker/.secrets/deepswe-pi` if absent. It never prints tokens or modifies the
original Codex auth file. Runtime bundles contain no credentials. Subsequent
preparation preserves refreshed experiment credentials. Do not commit artifacts
or private credential stores.

## Run and inspect

```bash
/tmp/deepswe-pier/.venv/bin/python -m runner.pier.preload
/tmp/deepswe-pier/.venv/bin/python -m runner.pier.smoke
/tmp/deepswe-pier/.venv/bin/python -m runner.pier.experiment run --bun /path/to/bun
```

After a stopped batch, use `--resume --batch artifacts/experiments/BATCH`.
Resume preserves all graded trials and refuses to rerun an ungraded existing
trial. For an infrastructure-only verifier failure, run
`python -m runner.pier.regrade artifacts/experiments/BATCH/pier/TRIAL`; this
reuses the collected patch through Pier's official separate verifier and records
a new verification attempt without making model calls. Preloaded images are
retained when trial containers are removed.

After the source batch finishes, rerun only provider-interrupted attempts in a
new batch with `--retry-failed-from artifacts/experiments/BATCH --batch
artifacts/experiments/RETRY-BATCH`. This preserves the original results and uses
their archived runtime, configuration and preloaded images. Retry metadata links
each new run to its original run ID. Ordinary unsuccessful benchmark grades are
not selected. Up to three selected attempts run together under the same resource
limits. A retry batch can itself be continued with `--resume`.
With `--wait-for-free-slots`, retries may start while the original final group
is running: every original task/mode pair must already have started, only
terminal provider-failed attempts are selected, and each retry worker waits
until Docker reports no active container using its CPU set. Workers fill freed
slots independently, preserving a combined maximum of three isolated trials.

A new `artifacts/experiments/batch-*` contains the frozen configuration, runtime
hashes, Pier trial configs/results, original verifier rewards and reports,
submitted patches, canonical redacted Pi evidence, tool-surface audit, local
HTML/JSON/CSV reports, and Langfuse publication/verification status.

Pier runs Pi inside `/app`, preserving the official Git checkout and instruction.
The prompt requires a branch and commit; we do not silently create solution
commits on the agent's behalf. Official collection grades committed changes.
The adapter retains the image's root user, home, and toolchain paths, prepending
the pinned Pi runtime binaries. Pi configuration and credentials remain isolated
in its temporary agent directory. Telemetry goes under `/logs/agent/pi-output`,
outside `/app`; a small ownership watcher makes only these redacted logs readable
by the host for live replay.

Live Langfuse replay runs on the host. Final replay is idempotent; report scores
attach to the same task traces and experiment IDs. Content recording stays local;
Langfuse receives metadata, usage, and scores. Pier token/cost fields remain
unknown until a dedicated mapping is provided; our canonical Pi reports retain
usage and explicitly labeled catalog cost estimates. Subscription estimates are
not an API invoice. The adapter does not yet emit ATIF trajectories; use the Pi
session evidence and Langfuse for model/tool inspection.

```bash
bun runner/src/replay.ts artifacts/experiments/BATCH
bun runner/src/report.ts artifacts/experiments/BATCH --publish --dashboard
bun runner/pier/audit.ts artifacts/experiments/BATCH
bun runner/src/verify-langfuse.ts artifacts/experiments/BATCH
/tmp/deepswe-pier/.venv/bin/python -m unittest runner.pier.test_experiment runner.pier.test_environment
```
