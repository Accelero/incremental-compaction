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
