# Paired file-tool benchmark

The multi-file follow-up uses Falcon 4.0.2 and explicit WebSocket sink registration.
It requires existing implementation, typing, tests and documentation to change;
the grader checks meaningful changes in four files as well as behavior. Both
conditions use Kimi K3 low reasoning, temperature 0, no compaction, and a matched
1200-second time limit. No artificial splitting of edits is requested.

```bash
python3 runner/benchmarks/falcon.py prepare
docker build -f docker/pi/Dockerfile --build-arg SOURCE_REVISION="$(git rev-parse HEAD)" -t incremental-compaction/pi:0.86.1 .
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

## Initial single-edit task

One freezegun keyword-regression task, two fresh workspaces, one repetition.
Both native and incremental compaction are disabled. Kimi K3 (low reasoning), sampling, prompts,
task budget, source snapshot, and container image are matched. The second
condition enables shell-file-tools with the same Pi editing algorithm.

```bash
python3 runner/benchmarks/freezegun.py prepare
docker build -f docker/pi/Dockerfile --build-arg SOURCE_REVISION="$(git rev-parse HEAD)" -t incremental-compaction/pi:0.86.1 .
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
