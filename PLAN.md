# DeepSWE tool-mode pilot

- **Status:** Completed the 15-run Luna max pilot and four provider-error retries. Lint, typecheck, 135 tests, five Pier contracts, offline container smoke, request audits and Langfuse verification passed.
- **Configuration:** `configs/experiments/deepswe-five-tools.json`
- **Original batch:** `artifacts/experiments/deepswe-five-tools-luna-max-20261006`
- **Retry batch:** `artifacts/experiments/deepswe-provider-retries-luna-max-20261006`
- **Results:** All three modes solved 2/5 tasks. Native `find` failed because `fd` was unavailable; see the limitations below.
- **Runner:** Pinned official Pier, local Docker, official separate DeepSWE v1.1 verifier.
- **Model:** GPT-6 Luna max through local Codex credentials; no sampling override.
- **Conditions:** Default Pi, edit-only CLI, bash-only CLI; no compaction.
- **Subset:** One task per language selected by SHA-256 ordering before outcomes.
- **Tracking:** Canonical Pi evidence, live host replay to Langfuse, official rewards,
  usual trace-linked scores and reports, request-level tool/system-prompt audit.
- **Execution:** Preloaded images; three variants concurrently with disjoint CPU sets and memory limits, reserving two physical cores; no remote CI workflows.

See `runner/pier/README.md` for preparation, execution, and inspection.
The previous completed experiment is retained below as historical evidence.

# Comparative file-tool benchmark

- **Architecture:** [ARC.md](./ARC.md)
- **Status:** Implemented, executed, graded and reported
- **Date:** 2026-10-05

## Scope and conditions

Ten tasks, each executed once in three conditions (30 runs):

1. Default Pi: native read, bash, edit, write, grep, find and ls.
2. Editor-only CLI: remove native edit, direct edits through `pi-file-edit` via
   bash, and preserve all other native tools and their descriptions.
   Plugin configuration: `mode: "edit_only"`.
3. Bash-only CLI: the existing shell-file-tools configuration, removing native
   file tools and exposing bash with the bundled editor/reader and shell guidance.
   Plugin configuration: `mode: "bash_only"` (the backwards-compatible default).

All conditions use GPT-6.1 Sol low through the Codex subscription, provider-default
sampling, a 1200-second task limit, fresh workspaces and the same pinned source and
prompt per task. Native and incremental compaction are disabled. Luna low remains
configured but makes no calls. Telemetry and reports remain local.

## Tasks and validation

Falcon's original WebSocket sink task is repeated. Nine SWE-bench Verified issues
were selected for reference fixes changing three to six implementation files:
Django 16263, 13121, 15629, 13344; Sphinx 10673, 9461, 7590; SymPy 16597, 20438.
Agent solutions are not required to artificially match reference file counts.

`configs/experiments/file-tools-edit-heavy.json` defines the suite;
`configs/experiments/edit-heavy-sources.json` pins sources, checksums, public issue
statements and grading commands. Gold/test patches stay in host artifacts outside
agent workspaces and images. All nine original snapshots reproduce feature failures
and their reference patches pass the same selected test methods. Falcon v3 preserves
the seven v2 assertions and acknowledgement lifecycle, adding event-loop isolation
for Python 3.9; its original snapshot fails six cases and its saved passing patch
passes the control. All tasks use Python 3.9.23 and pinned dependencies.

Grading overlays pinned held-out tests on copies of submitted implementations.
This is local selected-module evaluation, not official SWE-bench scoring.
The network-free Pi container smoke covers native, editor-only and bash-only
configurations at `artifacts/file-tools-smoke/run-bM1TrR`.

## Completed results

Runtime/setup commit: `71a013fad551cf8197023a173ea1ae9a9a8274b0`.
Batch: `artifacts/experiments/batch-0277a559-131c-4836-beca-90276c414952`.
All 30 runs completed, without timeouts. The worktree was clean at launch.

| Condition | Tasks passing | Edit calls / errors | Model requests | Model tool calls | Total task seconds |
| --- | ---: | ---: | ---: | ---: | ---: |
| Default Pi | 3/10 | 40 / 0 | 132 | 144 | 725.494 |
| Editor-only CLI | 4/10 | 42 / 0 | 98 | 112 | 711.284 |
| Bash-only CLI | 5/10 | 43 / 2 | 72 | 62 | 736.619 |

The two edit errors occur in the bash-only Sphinx class-property task:
`ambiguous_match` and `overlapping_edits`. It recovers and passes held-out tests.
All 111 CLI operations have valid parent-bash correlations; no socket diagnostics,
unknown tool outcomes or incomplete recordings were found. Every recorded main
request verifies the expected tool surface, model, low reasoning and absent sampling
override. Auxiliary calls and capsules are zero; export is disabled.

One bash-only Sphinx run appends to two existing test files directly with `cat`,
violating editor guidance. All implementation changes have successful editor events;
the two test changes are flagged in `edit-path-audit.json` and the report. The grader
restores pinned tests, so those appends cannot weaken held-out grading. Reported edit
rates describe observed editor calls, not every filesystem mutation.

The CLI conditions use fewer model/tool calls, but total times are similar and
there is no observed reduction in edit failure rate. Native/CLI edit timers have
different boundaries; parent bash includes startup and possibly tests. All three
conditions use the same Pi editing algorithm. Fixed order, one run per task and
condition, and the flagged bypass preclude a general causal improvement claim.

## Reproduce and inspect

See `runner/benchmarks/README.md` for preparation, build, control, execution and
report commands. `edit_heavy.py` grades, `edit_heavy_audit.py` audits file changes,
and `edit_heavy_report.py` rebuilds the detailed tool comparison. Artifacts include
HTML, JSON and CSV reports, raw redacted events/session streams, per-task grades,
source/control snapshots, evidence hashes and portable report/audit scripts.

`bun run check` passes lint, TypeScript and all 132 Pi/runner tests; four focused
host grader/auditor tests also pass. Generated run artifacts remain uncommitted.

## Official DeepSWE pilot (2026-10-06)

The local Pier integration is implemented; the first five-task pilot completed in
`artifacts/experiments/deepswe-five-tools-luna-max-20261006`. The pinned suite in
`configs/experiments/deepswe-five-tools.json` uses GPT-6 Luna max with the same
three tool modes. Five task, agent and official verifier images and the Pier
proxy are preloaded before execution. Three variants run concurrently on
separate CPU sets with two-CPU quotas and 8 GiB limits; two physical cores and
at least 6 GiB are reserved for the host. No hosted CI is used.

Pier owns task execution and separate official verification. Canonical Pi
telemetry is replayed live to local Langfuse. The original batch's final replay,
report, tool/system-prompt audit and Langfuse verification all passed; 387 report
scores were submitted to the local dashboard.
See `runner/pier/README.md` for preparation, execution and recovery commands.

The integration passes lint, TypeScript, 135 Pi/runner tests, five Python
contract tests and the offline container smoke test. The pilot has encountered
provider-failed attempts, retained as failures with unknown missing usage.
Two Go verifier infrastructure failures were recovered by grading the original
saved patches again, without repeating model calls. These limitations must
remain visible in the final comparison; no improvement claim is established.
All four provider-interrupted attempts were rerun at the user's request in
`artifacts/experiments/deepswe-provider-retries-luna-max-20261006`, preserving
original evidence and using the original frozen runtime. Retry workers wait
for free CPU sets, allowing the final original group and retries to share the
three isolated slots without overlapping allocations. The retry batch completed
without provider errors; all four recordings have complete model/tool evidence.
Replay, reporting, tool/system-prompt audit and Langfuse verification passed;
104 retry report scores were submitted. Original attempts remain unchanged.

The first attempt passed 2/5 tasks in each mode (Go and Python). All three
JavaScript patches passed 74/79 new tests and all existing tests. Vanilla Rust
passed 100/104 new tests and 249/250 existing tests; both Rust CLI attempts were
interrupted by provider errors. TypeScript passed 32/38 new tests for vanilla and
37/38 for edit-only, with all existing tests passing; bash-only was interrupted.
Vanilla JavaScript was also interrupted despite producing a committed patch.
These four provider errors make the initial aggregate unsuitable for a clean
comparison. The original report remains separate from the requested retry report.

The retries passed 74/79 new tests for vanilla JavaScript, 100/104 new and
249/250 existing tests for both Rust CLI modes, and 32/38 new tests with all
172 existing tests for bash-only TypeScript. None resolved the full task;
using the completed retries leaves all three modes at 2/5 tasks solved.
Reports are `report.html` and `report.json` under each batch directory above.

The original 15 attempts made 1,026 model calls, versus 302 calls across 30 runs
in the prior Sol-low pilot. Average recorded agent duration was 20.7 minutes
versus 1.2 minutes in the prior summary. Model-request spans account for about
87% of original DeepSWE agent time. Known original usage totals 87.2 million
tokens, including 84.0 million cache-read tokens, 2.43 million uncached input
tokens and 817,000 output tokens (553,000 reasoning tokens included in output).
Usage for the four failed requests remains unknown; retries are additional.
Model, reasoning effort and benchmark tasks all changed, so this is not a
controlled Sol-versus-Luna comparison. Longer uncompacted conversations also
increase repeated context; maximum observed original context was 245,808 tokens.

The final aggregation is `comparison-with-retries.json` in the original batch.
Reviewing recorded failures exposed a setup limitation: native `find` could not
access or download `fd`. This caused seven vanilla and eight edit-only tool
failures across the selected completed runs, already included in their error
counts. Bash-only uses `rg --files`. These native-tool dependency failures affect
the comparison and must be addressed before a new controlled run.
