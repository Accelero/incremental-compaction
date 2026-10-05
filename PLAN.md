# Shell File Tools Implementation Plan

- **Architecture:** [ARC.md](./ARC.md)
- **Status:** Ten-task, three-condition comparison in preparation
- **Date:** 2026-10-05

## Scope

Select ten tasks prioritizing multi-file implementation edits, including the same
Falcon WebSocket sink task. Execute each once in three conditions (30 runs total):
default Pi; native tools except edit with pi-file-edit through bash; and the existing
bash-only shell file-tools setup. Condition two is explicitly `mode: "edit_only"`;
it removes native edit and adds editor-only bash guidance while preserving other
native tools and normal bash result semantics. The prior behavior remains the
default `mode: "bash_only"`. Keep GPT-6.1 Sol low through the Codex subscription,
native/incremental compaction off, Luna configured low but unused, provider-default
sampling, fresh workspaces, identical budgets and local-only recording/reporting.
Validate negative and reference-positive grading controls before model execution,
preserve dataset/source/model/configuration/code provenance, and report matched
per-task outcomes with edit attempts/errors separately from parent bash operations.
No extra repetitions per condition are requested.

Setup verification: all nine Verified negative/reference controls pass; Falcon grader v3
reproduces six held-out failures and passes its saved successful patch in the
shared environment. Editor-only/native/bash-only real Pi container smoke passes
at `artifacts/file-tools-smoke/run-bM1TrR`. `bun run check` passes 132 tests;
three host grader contract tests also pass. The suite is ready to execute.

Run the same Falcon task again with `configs/experiments/file-tools-falcon-codex.json`:
main provider `openai-codex`, model `gpt-6.1-sol`, reasoning low, provider-default
sampling, and fresh workspaces. Keep both compaction modes disabled, Luna configured
low but unused, the same task/grader, plugin-only condition difference and 1200-second
budget. Use existing Pi OAuth credentials. Register the explicit model definition
without replacing existing providers or credentials. The local Codex catalog sets
the subscription context window to 272000; the public API model has a 128000-token
output limit. Pi price estimates use public API reference rates and are not
subscription charges. Record locally; disable live OTLP and report publication
until the pending publication approval is supplied.

Grader correction: v1 allowed WebSocket responders to return immediately after
sending, which closes Falcon's simulated connection before the client reads.
Version v2 holds the connection until a client acknowledgement. Regrade unchanged
workspaces, preserving v1 outputs; do not interpret those three v1 failures as
agent patch defects. Verify the lifecycle on an unmodified native WebSocket route
and reproduce the same six baseline feature failures before accepting v2 results.

The subscription pair is complete at
`artifacts/experiments/batch-9e352524-67df-4243-8fef-359517e62b0e/tool-performance.html`.
Runtime code is `536d1f8`; corrected grader code is `eb1ab22`. Both runs completed
and their unchanged patches pass all seven v2 held-out cases, 232 applicable
original tests (four skips), 29 submitted sink tests, and all four required file
changes. The native WebSocket lifecycle control passes on unmodified Falcon.

- Default Pi: 141.132 seconds, 19 model requests, 28 model-visible tool calls,
  eight successful edits across five existing files; zero edit execution errors.
- CLI: 96.448 seconds, seven model requests, six model-visible bash calls,
  six successful edits across five existing files and six CLI reads; zero CLI errors.
- All 12 CLI operations have completed events and valid parent bash correlations;
  no feedback diagnostics. Both recordings have complete tool coverage, low
  reasoning, provider-default sampling, zero auxiliary/compaction calls, and
  disabled export. The CLI grouped four edits in one editor-only bash call;
  later edit/bash calls also contain pytest, so keep those timing boundaries separate.
- This single pair is descriptive, with no evidence of a lower edit failure rate.
  CLI finished earlier in this run; model requests, batching, exploration and tests
  differ, so the result does not establish a general causal tool-speed advantage.
- Both original v1 grades and corrected v2 grades are retained. The prior Kimi
  attempt was also regraded: its saved native patch passes, while CLI stayed
  unmodified; both agent runs still ended with HTTP 402.
- `bun run check` passes 131 tests, TypeScript and lint. Reports remain local.

The next comparative run replaces the one-edit freezegun task with a multi-file
Falcon WebSocket sink feature. Use `configs/experiments/file-tools-falcon.json`,
Falcon 4.0.2 commit `4ac5ec6ff6c7502873bdb3b4d79af5c960126028`, and meaningful
changes to existing implementation, typing, test, and documentation files. Both
conditions use Kimi K3 low reasoning, temperature 0, a 1200-second task budget,
content recording enabled, and both compaction modes disabled. Luna's configured
auxiliary reasoning remains low; no auxiliary call is made in this comparison.
Grade the explicit local task contract with held-out tests and selected original
Falcon test modules; preserve native streamed reasoning and separate edit events
from enclosing bash calls. This is not an official SWE-bench evaluation.

The attempted pair is recorded at
`artifacts/experiments/batch-c2a7fe18-4773-44a3-902a-cfb5981ca4e5/tool-performance.html`
against benchmark setup commit `eded326`. Both conditions ended with OpenRouter
HTTP 402 (`payment_required`), so the comparison remains incomplete. Default Pi
applied seven edits without edit errors; the CLI condition completed four reads
and reached no edits. Corrected grader v2 passes the saved native patch; the
unmodified CLI workspace fails six of seven held-out cases. Original v1 grades
included three invalid lifecycle failures and are retained with the correction.
Do not compare edit failure rates or completion times from this partial pair.
Actual requests verify Kimi K3 low reasoning and temperature 0, zero auxiliary
calls, and preserved streamed reasoning. Baseline tests reproduce six failures
among seven held-out cases and pass 232 original tests (four skips).
Resume with fresh matched workspaces once the provider can accept the configured
requests. `bun run check` passes 129 tests for the new benchmark setup.

Follow-up correction complete: native Pi stream and copied session artifacts honor
`recordContents`, including unfinished requests, while retaining secret redaction.
Omitted or disabled recording keeps content masked; canonical export remains
separately controlled. Synthetic timeout tests cover both recording modes.
`bun run check` passes 128 tests; the network-free container smoke passes at
`artifacts/stream-recording-smoke/run-08fa3b66-5b72-4988-a25f-3371397a1c58/smoke.json`.
The original freezegun comparison was not rerun; its previously redacted deltas
cannot be recovered. The Falcon attempt above exercises the recording correction.

The previous implementation plan is closed. This document covers the next requested
feature: an independently installable vanilla Pi plugin that switches file operations
from Pi's built-in tools to bash, with bundled CLIs for read/edit and ordinary shell
commands for writing, searching, finding files, and listing directories.

The first implementation prepares the plugin, tool selection, prompt guidance,
CLI placeholders, and a separate feedback channel. That scaffold is complete. The
first real editor mirrors the installed vanilla Pi 0.86.1 edit behavior so the
initial comparison changes the invocation surface while keeping the edit algorithm
the same. Further editor algorithms are outside this plan.

## Required behavior

- Add `pi-plugins/shell-file-tools/` as an independently installable Pi package.
- Ship the shell CLI executables inside that package. They must not depend on
  separately installed project-specific CLI tools.
- Make the plugin explicitly selectable per experiment, independently of telemetry
  and incremental compaction. Omitting or disabling it preserves default Pi tools,
  prompts, shell environment, and behavior.
- When enabled, shadow the built-in file-operation tool surface and direct the
  agent to perform file operations through `bash`. Remove native `read`, `edit`,
  `write`, `grep`, `find`, `ls`, and `powershell` from the active tool set and prompt.
  Do not provide a PowerShell replacement; retain unrelated custom tools.
- Keep bundled read/edit CLIs in scope. Use ordinary shell commands for write,
  grep, find, and ls operations; do not add dedicated CLI wrappers for those four
  operations. The scaffold's `pi-file-write` placeholder is retired from the exposed
  command surface.
- Adapt the tool context and system prompt to describe the available shell commands,
  and explain the bundled editor's arguments, batching, results, and errors. Direct
  the model to call it through `bash`; remove conflicting native tool guidance and
  replace placeholder wording once real implementations are available.
- Tell the model to use `rg` for content search and `rg --files` for file discovery,
  with documented glob/hidden/ignored-file options when needed. Explain ordinary
  shell writing (for example a quoted heredoc/redirection) and directory listing.
- Require ripgrep on the agent shell's PATH in local and container execution. The
  current host has `rg` 15.2.0; `docker/pi/Dockerfile` already installs `ripgrep`.
  Verify availability inside actual Pi bash executions in both environments and
  document local installation requirements when it is absent.
- Put the bundled CLIs on PATH in the agent's shell executions. Keep session-specific
  environment changes scoped to that Pi session and its child processes.
- Keep stdout for command output, stderr for errors, and exit codes for success or
  failure. Do not mix feedback events into stdin, stdout, or stderr.
- Preserve binary pipes and redirections. Recognize a single complete supported
  image in captured bash stdout and translate it through native Pi image handling;
  mixed output remains text. Audio and video attachments are out of scope.
- CLIs also work as standalone commands outside Pi. Socket discovery and feedback
  are optional; missing environment variables or an unavailable socket must not
  crash the CLI, block the operation, or require a running harness.
- Provide a separate local channel from CLI processes back to the running Pi plugin.
  It must support human feedback such as file-read notices and edit diffs while the
  agent continues to receive normal CLI output.
- Make feedback visible in the Pi session without adding feedback-only messages to
  the model's conversation. Support interactive display and headless session evidence.
- Route optional telemetry through `experiment:telemetry:v1`; only telemetry-core
  writes telemetry sinks. Redact sensitive data before persistence/export. File
  contents and diffs require the stack's explicit content-recording policy.

## CLI-to-Pi feedback channel

### Transport and discovery

Use a local Unix domain socket for the initial Linux/container implementation.
The plugin owns the listener; CLI processes are clients. This channel carries
feedback only and never requests permission to perform or delegates file edits
to the harness. The CLI remains responsible for the file operation.

- Create one socket per enabled Pi session in a private temporary directory
  (directory mode `0700`, socket mode `0600`). Do not share a global socket.
- Inject `PI_FILE_TOOLS_SOCKET` and a harness-issued
  `PI_FILE_TOOLS_COMMAND_ID` into each shell invocation, alongside the bundled CLI
  PATH entry. Do not modify the parent process's global environment.
- Outside Pi, neither variable is required. If discovery/correlation information
  is absent, skip feedback and execute the command normally. A configured socket
  that is missing, inaccessible, stale, or disconnected is also nonfatal.
- Map the command ID to Pi's shell tool-call ID in the harness. A single shell
  command may launch several CLIs; each CLI operation has its own operation ID.
  Parallel commands must retain their own correlation. Interactive user shell
  invocations, if supported, receive command IDs without fabricated model tool IDs.
- Close the listener and connections and remove temporary resources on shutdown,
  reload, or disable. Start a fresh listener when the session changes. Limit
  connections and pending events and bound connection/acknowledgement waits.

### SSH forwarding

Support the same wire contract over OpenSSH Unix socket forwarding. For local Pi
and remote CLIs, use `ssh -R remote_socket:local_socket`; for remote Pi and local
CLIs, use `ssh -L local_socket:remote_socket`. The operator provides private socket
directories, permitted SSH forwarding, the bundled CLIs/Node runtime on the CLI
host, and explicit socket path/command-ID environment propagation. The plugin
does not manage remote hosts or SSH connections. Validate forwarded-path behavior
with a Unix stream relay in local tests. Tunnel loss follows the same nonfatal
standalone behavior. No additional SSH deployment milestone is planned.

### Wire contract

Use UTF-8 newline-delimited JSON over the socket. Handle split reads and multiple
frames per read. The contract is independent of the eventual CLI argument syntax
and edit algorithm.

Each event includes protocol `version`, unique `event_id`, `command_id`,
`operation_id`, `operation` (such as `read` or `edit`), and `phase`
(`started`, `updated`, `completed`, or `failed`), plus a timestamp and per-operation
sequence number. Tool presentation is structured JSON, not a preformatted log
string: Pi must have enough information to reconstruct a typical tool entry in
both the session log and the live terminal feed.
Completed events describe operations that actually succeeded. Placeholder
operations report failure with `not_implemented`; they never emit successful
read/edit events.

Define and validate a versioned JSON Schema covering these fields:

| Field group | Information supplied to Pi |
| --- | --- |
| Identity | Event/command/operation IDs, CLI name and implementation, operation kind, timestamp, sequence number; harness supplies session and shell tool-call correlation |
| Presentation | Tool label, concise input summary, presentation kind such as `read` or `edit`; Pi owns colors, icons, layout, and collapsed/expanded rendering |
| Input | Structured non-content parameters, working directory, affected file paths and requested line/byte ranges; future implementation-specific parameters require explicit schema additions |
| Progress | Running state, completed/total work when known, concise progress summary; unknown counts stay unknown |
| Result | Success/error/cancelled status, exit code, elapsed time, output summary, returned read ranges/counts, and per-file edit actions and change statistics |
| Error | Stable error code and bounded user-facing message, with relevant file/location when available; exclude credentials and private stack traces |
| Content | Optional read previews, edit diffs, and content-bearing arguments/results, identified separately from metadata and subject to recording policy |

Require the applicable fields for each event phase and operation. A terminal event
must stand on its own for display if its start/update event was not delivered.
Support multiple affected files and multiple operations within one shell call.
Do not require irrelevant fields or invent values for unavailable information.

Example terminal event from the initial stub:

```json
{
  "version": 1,
  "event_id": "evt_unique",
  "command_id": "cmd_from_harness",
  "operation_id": "op_unique",
  "sequence": 2,
  "timestamp": "2026-10-05T12:00:00Z",
  "tool": "pi-file-edit",
  "operation": "edit",
  "phase": "failed",
  "implementation": "stub",
  "implementation_version": "0.1.0",
  "synthetic": false,
  "presentation": {
    "kind": "edit",
    "label": "Edit",
    "summary": "Edit src/example.ts"
  },
  "input": {
    "cwd": "/workspace",
    "files": [{ "path": "src/example.ts" }]
  },
  "result": {
    "status": "error",
    "exit_code": 1,
    "duration_ms": 3,
    "summary": "Editing is not implemented; no files changed"
  },
  "error": {
    "code": "not_implemented",
    "message": "The edit CLI is a placeholder"
  }
}
```

The receiver validates version, fields, sizes, and active command correlation,
deduplicates event IDs within bounded session state, and supplies session and Pi
tool-call identifiers from its own mapping. Reject malformed, oversized,
unsupported, or stale events. File contents, patches, diffs, and arbitrary error
text are content payloads, not metadata; define a separate bounded feedback
content field for interactive rendering and policy-controlled recording. Each
diff identifies its file, format (initially unified diff), and text; edit metadata
separately carries additions/deletions and create/update/delete/rename actions.
Any preview omission or truncation must be explicit, with its reason and original
size when known. Never imply a partial preview is the complete operation result.
CLIs send data without ANSI escapes or terminal control sequences; the harness
renders text safely and consistently with its terminal theme.

Return an acknowledgement on the same socket identifying the event and whether
it was accepted or rejected. Acceptance means the plugin accepted feedback; it
does not certify the file operation or guarantee durable telemetry. The client
waits for an acknowledgement within a configured deadline before closing, so
normal CLI exit does not race feedback delivery.

### Routing and failure behavior

- Show a tool-style entry on start, update that operation's progress, and finalize
  it with success/failure/cancellation, timing, file information, and an expandable
  result or diff. Keep entries correlated to their enclosing shell invocation.
  Use the same structured metadata for session-log inspection and terminal display;
  Pi must not infer operation details by parsing stdout or stderr.
- Render read notices and edit diffs through Pi's public UI APIs. Record sanitized
  metadata through native custom session entries for headless session evidence.
  These entries are data, not conversation messages. Do not use `sendMessage`
  merely to display feedback: custom messages also become model context.
- Emit optional producer events through `experiment:telemetry:v1`, correlated to
  the shell tool call and CLI operation. Keep metadata recording independent of
  content recording. Only explicitly permitted, redacted content can be persisted
  or exported; ordinary session entries remain metadata-only.
- Feedback delivery is best-effort and independent of file-operation results.
  A missing listener, timeout, rejection, or telemetry outage must not change a
  successful edit's exit code, retry an edit, or contaminate command streams.
  Surface receiver-side failures as bounded harness diagnostics where possible.
- Catch feedback connection, serialization, write, acknowledgement, and disconnect
  failures within the optional feedback client. Do not let unhandled socket errors
  terminate the CLI. Standalone operation uses the same file-operation code and
  stdout/stderr/exit-code contract as operation under Pi; only feedback is omitted.
  Stubs still report `not_implemented`, rather than failing because Pi is absent.
- Configure protocol size/queue limits and delivery timeouts explicitly. This
  local channel is session isolation and observability, not a security boundary
  against processes already running as the same OS user.

## Comparing edit reliability with default Pi

The experiment objective is to measure whether a real CLI edit implementation
produces fewer execution failures than Pi's default edit tool on the same tasks.
Use the existing telemetry stack and shared event channel for both conditions.

- Default Pi already produces `tool_call.started` and `tool_call.completed` through
  pi-telemetry, with `tool_name`, `is_error`, `duration_ms`, and tool-call correlation.
- The shell-file-tools plugin translates accepted CLI lifecycle events into the
  same domain event family on `experiment:telemetry:v1`. Do not fabricate native
  Pi `tool_execution_*` hooks. Core validates/persists both producers identically.
- Give each CLI operation its own canonical `tool_call_id` and retain the enclosing
  shell ID separately as `parent_tool_call_id`. Include `operation_id` and model-call
  correlation when available. A CLI operation is not its parent shell execution.
- Normalize the logical `tool_name` to the operation (`edit`, `read`, or `write`),
  while preserving the actual CLI/tool name, implementation and version, and
  invocation surface (`native` or `cli`) in separate fields. Annotate baseline
  built-in calls with their Pi implementation/version using producer-side mapping.
  Record plugin selection and CLI implementation in experiment configuration and
  provenance. These telemetry additions must not change default Pi tool behavior.
- Emit one terminal `tool_call.completed` per observed CLI operation, including
  failures, with the same `is_error` semantics as native tool execution. Also retain
  explicit outcome, exit code, duration, and structured error code where known.
  Progress and socket acknowledgements do not count as additional calls.
- Extend reports and the Langfuse projection to compare logical edit operations by
  implementation/condition. Preserve native shell observations, with CLI operations
  nested beneath them, but exclude shell calls and feedback/content observations
  from edit attempt/failure counts. Make aggregate counts explicit about their
  invocation surface to avoid counting both parent and child as one edit attempt.
- Report successful edits, failed edits, execution failure rate
  (`failed / (successful + failed)`), failures per task, and execution latency.
  Aggregate counts before calculating overall rates; do not average task rates.
  Track cancellation, missing outcomes, and known feedback-delivery problems
  separately. Missing events are not evidence of success or of zero failures;
  flag incomplete coverage rather than claiming an improvement from those runs.
- Compare matched tasks, model/settings, budgets, and repetitions, with only the
  configured tool condition changed. Record retries as separate attempts. Stub
  `not_implemented` outcomes validate instrumentation but are excluded from claims
  about actual edit reliability.
- Execution success does not establish that an edit is correct. Use separate
  repository tests/task evaluation to measure correctness and overall success.
  Preserve reproducible run artifacts and configuration/version provenance for
  any claimed improvement.

## First implementation: scaffold and placeholders

1. Establish the plugin package, explicit enable/disable configuration, and loading
   through public Pi extension APIs. Record the resulting extension/channel design
   in `ARC.md` before implementation changes its boundaries.
2. Replace the active built-in file-operation surface with shell-oriented tool
   context and prompt guidance. Integrate selection into the benchmark runner so
   default Pi and shell file tools can be compared under separate conditions.
3. Bundle executable CLI stubs, including an edit/apply-patch entry point and a read
   entry point available for future edit implementations that need it. Expose their
   help through the agent shell. Operation stubs report that they are unimplemented
   using stderr and a nonzero exit code; they do not modify files or claim success.
4. Implement the separate feedback channel and its Pi receiver. Define a versioned
   event contract, operation correlation, validation, bounded payload handling,
   session lifecycle cleanup, and display integration. Exercise notices and diff
   rendering with synthetic fixtures, without implying that stubs performed edits.
5. Document installation, experiment selection, CLI discovery, placeholder behavior,
   and how future CLI implementations will report feedback through the channel.
6. Add the common tool-event mapping, per-implementation edit reports, and Langfuse
   tool projection needed for the reliability comparison. Validate with fixtures;
   run real comparisons after an actual edit implementation exists.

## Pi-compatible CLI tools and shell context

The following decisions supersede the scaffold's placeholder command surface and
are implemented. Explicit stub mode remains available for synthetic integration
checks; `pi_builtin` is the default enabled implementation.

| Native operation | Enabled plugin behavior |
| --- | --- |
| `read` | Bundled reader CLI; preserve the Pi read contract when implementing it. |
| `edit` | Bundled `pi-file-edit` CLI invoked through `bash`, mirroring Pi 0.86.1. |
| `write` | Ordinary shell writing, including quoted heredocs/redirection. |
| `grep` | `rg` through `bash`. |
| `find` | `rg --files` with appropriate glob filters, or ordinary shell commands. |
| `ls` | Ordinary shell directory listing. |
| `powershell` | Removed from the enabled tool set and tool context, with no replacement. |
| `bash` | Remains the execution tool and carries the CLI usage guidance. |

1. Update enabled tool selection and structured prompt guidance to implement the
   mapping above. Preserve the existing omitted/disabled paths and unrelated tools.
2. Implement the editor against the pinned Pi 0.86.1 contract, preferably reusing
   its public tool factory/operations rather than maintaining a divergent matcher.
   Its semantic arguments are `path` and a nonempty `edits` array of
   `{ oldText, newText }`; document the shell argument/input encoding explicitly.
3. Mirror Pi's complete edit behavior: exact-first matching and the same fallback
   normalization, uniqueness and overlap checks, all replacements matched against
   the original file, no-change errors, BOM/line-ending handling, path resolution,
   compatibility argument preparation, and per-file mutation ordering across calls.
   Preserve native result/error wording rather than adding recovery heuristics.
4. Return native success text on stdout and operation errors on stderr with a
   nonzero exit code. Send structured edit metadata and policy-controlled display
   diff/unified patch through the existing optional Unix JSON feedback channel.
   Feedback failures never alter file edits, streams, or operation exit codes.
5. Keep text reads aligned with Pi's path/offset/limit, truncation, continuation,
   and error behavior. For image reads, expose binary stdout that remains usable
   in pipes and redirections; translate captured output into native Pi attachments
   according to the image contract below. Document this CLI transport difference
   when assessing native read parity.
6. Retire the dedicated write placeholder, verify `rg` on the actual child PATH,
   and document model-facing shell examples and installation prerequisites.
   Ordinary shell commands remain native bash observations; do not fabricate CLI
   read/write/edit events by guessing operations from shell command text.
7. Add differential fixtures against the installed native Pi tools, including
   matching failures, normalization, overlapping edits, multi-edit batching,
   no-ops, BOM/CRLF, file errors, and concurrent mutations. Run default native edit
   and the Pi-compatible CLI condition in the comparative benchmark.
   Record the Pi version, tool implementation, prompt, and invocation surface.

### Bash stdout image handling

This behavior is implemented for the enabled plugin. Reuse native Pi image processing,
model capability handling, and tool-result content blocks through public APIs;
do not implement a parallel image transport or provider-specific message builder.

- Capture stdout and stderr separately as raw bytes before text decoding or
  truncation. Stderr remains text and does not prevent image recognition on stdout.
  Keep capture bounded, with explicit size limits and temporary-file cleanup.
- Recognize an image only when the entire captured stdout stream validates as one
  complete image in a format supported by Pi. A signature alone or an individual
  stream chunk is insufficient. Do not extract embedded images or split multiple
  images from mixed output.
- For that single-image case, use Pi's native image processing and return a native
  image block in the enclosing bash tool result when supported. Include a short
  text label stating that the following attachment represents stdout, alongside
  stderr and command status as applicable. The existing tool-call ID associates
  the attachment with the command; no separate model call or custom conversation
  message is needed. Use Pi's native fallback when the model cannot accept images.
- Treat mixed content, invalid or incomplete image data, audio, video, and all
  other output as text using Pi's existing decoding and truncation behavior.
  Add no audio or video attachment support.
- Preserve shell pipeline and redirection semantics without changing bytes passed
  between programs. Inspect only output reaching the harness: `cat image.png`
  may produce an attachment, while `cat image.png > copy.png` does not. In a pipe,
  inspect the consumer's final stdout, not an upstream producer's output.
- The reader's image stdout contains image bytes alone, with any diagnostics on
  stderr. Reuse Pi processing at the harness presentation boundary; do not prefix
  binary stdout with a notice or encode it as base64 text. The optional Unix JSON
  socket continues to carry operation metadata/display feedback, not image bytes
  used as model input. Reading, piping, or redirecting a file does not by itself
  cause an image attachment.
- Keep telemetry content persistence/export subject to existing recording policy;
  translating stdout for the model does not authorize recording its image content
  through the metadata feedback channel.

Verify complete-image detection across fragmented reads, separate stderr,
text/mixed/multiple-image/invalid-image fallback, supported and unsupported models,
native Pi image processing, byte-preserving pipes/redirections, size limits,
cancellation and cleanup, and unchanged omitted/disabled-plugin behavior.

## Pi-compatible implementation completion evidence

- Bundled read/edit CLIs accept a JSON argument or `-` for JSON on stdin. They use
  Pi 0.86.1 public factories and preserve native text/error wording. The editor
  supports native compatibility argument preparation and per-file cross-process
  locking independently of the feedback socket.
- Enabled sessions remove native read/edit/write/grep/find/ls/powershell, retire
  the write CLI, verify `rg` using the actual child bash environment, and provide
  shell/CLI prompt guidance. Omitted/disabled sessions retain default behavior.
- Raw image stdout preserves pipes/redirections. Single-image detection covers
  PNG/JPEG/GIF/WebP/BMP boundaries, delegates decoding/conversion/resizing and
  model capability handling to native Pi, and preserves image/error association
  in bash results. Mixed/invalid/oversized output retains native text handling.
  Raw stdout/stderr capture defaults to 16 MiB each, configurable up to 64 MiB;
  exceeding that limit disables attachment translation, not command execution.
- Differential and integration tests cover edit normalization, uniqueness,
  overlaps, batching, no-ops, BOM/CRLF, errors, text read truncation/continuation,
  concurrent processes, editing with a read-only parent directory, standalone
  execution, optional socket feedback, missing-ripgrep startup behavior, image
  formats, fragmented output, stderr, cancellation, and binary pipes/redirections.
  An installed-Pi model-loop fixture confirms the image reaches the next request
  in its correlated bash tool result.
- `bun run check` passes ESLint, TypeScript and 125 tests across 30 files.
- The local paired fixture report is
  `artifacts/experiments/batch-0296b8a0-2947-4b08-8e16-da12bd8ae1be/report.html`.
  Both native and CLI surfaces record one successful and one intentionally failed
  real edit, with complete telemetry coverage and the same resulting file.
- Container smoke runs scaffold and real parity suites with networking disabled;
  final completion evidence is indexed at
  `artifacts/file-tools-smoke/run-otFFLg/smoke.json`. These
  controlled fixtures verify integration/parity, not empirical reliability gains.
  The comparative task benchmark is complete below.

## Comparative benchmark: complete

Run one real task once with default Pi tools and once with the Pi-compatible shell
CLIs. Disable incremental and native compaction in both conditions. Use matched
source snapshots, main model, sampling settings, tools, and time budgets; only
plugin selection and its required model-facing guidance differ.

- Configuration: `configs/experiments/file-tools-freezegun.json`.
- Task: freezegun 1.5.4's `func` keyword regression, pinned to commit
  `2bb47113a5f9f290d26630c92732e58f49557179`. This is a local regression task,
  not an official full SWE-bench evaluation.
- Model: OpenRouter `moonshotai/kimi-k3`, low reasoning, temperature 0;
  one repetition per condition and a 600-second task timeout. Luna auxiliary
  reasoning is always low; compaction is disabled here and makes no auxiliary calls.
- Prepare a verified public source archive and a shared dependency-pinned Docker
  image. Run fresh task workspaces through the existing suite runner and telemetry.
- Validate that the unmodified baseline fails the held-out regression checks.
  Grade both resulting workspaces with those checks and the pinned upstream tests;
  save exit codes, JUnit results, and evaluation provenance outside model context.
- Report tool attempts, execution errors, unknown outcomes, observed recovery
  attempts, latency, task correctness, and total task time. Keep logical CLI
  operations separate from enclosing bash calls. CLI operation timers exclude
  Node startup; enclosing bash timers include it. Do not compare those boundaries
  as if they measured the same thing.
- Preserve configuration, source/code/image hashes, canonical events, and a
  rebuildable report. One paired task is descriptive evidence, not a reliable
  estimate of comparative failure rates.

### Comparative run evidence (2026-10-05)

- Clean benchmark code revision: `1278a91ec5c66179a97517e0cd1be688812398cf`.
  Batch: `artifacts/experiments/batch-5e036dc5-40b4-43ac-8f81-d24bb7032574`.
  Both conditions have the same task fingerprint, runtime code hash, and image ID.
- Kimi K3 requested low reasoning and temperature 0 in both conditions.
  Incremental and native compaction are disabled; zero capsules and auxiliary calls.
- Default Pi completed in 40.630 seconds: four model-visible tool calls,
  one successful edit, zero tool errors. Native edit execution took 17.124 ms.
- Shell CLI reached the 600-second task limit while streaming model reasoning
  after its edit: three model-visible bash calls, one nested successful CLI edit,
  zero tool errors. CLI operation timing was 11.357 ms; its enclosing bash call
  took 285.282 ms. Three model requests completed and one remained unfinished;
  unfinished-request usage is unknown. Tool event coverage is complete.
- Both resulting fixes pass six held-out regression cases and 134 original
  upstream tests; six upstream cases skip. The unmodified baseline fails four
  regression cases and passes the original suite. Correctness passes independently
  of the CLI agent's timeout; this is not an official SWE-bench score.
- Native and CLI tool observations, counts, and CLI-to-bash nesting are verified
  in Langfuse. Canonical JSONL, source/configuration/image hashes, baseline and
  grading evidence, and report rebuild scripts are retained in the batch.
- Focused report: `tool-performance.html` and `tool-performance.json` in that batch;
  full report: `report.html`. One paired task establishes no edit-reliability gain.
  The observed task-time difference includes model behavior and does not establish
  a general causal tool-performance regression.
- Repository verification: `bun run check` passes 126 tests, TypeScript, and lint.

## Scaffold completion evidence

The optional package, bundled placeholders, Unix JSON feedback bridge, native Pi
presentation/session metadata, shared-channel telemetry, and runner/report selection
are implemented. Ordinary placeholder calls return `not_implemented`; explicit
`--feedback-test` calls produce synthetic integration feedback without accessing files.

- `bun run check` passes ESLint, TypeScript and 113 tests, including installed Pi,
  omitted/disabled/enabled configuration, standalone/socket-failure behavior,
  redaction/content policy, forwarding relay and tool metrics/projection contracts.
- The isolated Docker smoke passes both default Pi and shell placeholder conditions
  with networking disabled and unchanged fixture files. Final runtime evidence:
  `artifacts/file-tools-smoke/run-fOZsdc/smoke.json` and its indexed task manifests.
- The local runner also completes both conditions and produces per-tool reports:
  `artifacts/experiments/batch-cf7561bd-7800-4062-b492-39f32d098ba5/report.html`.
- Real SSH host forwarding and real edit reliability comparisons were not run.
  The local Unix relay verifies the forwarded wire contract; the Pi-compatible
  editor and revised shell guidance are completed above. Comparative benchmark
  runs are completed in the comparative benchmark above.

## Verification and completion criteria for the scaffold

- Focused unit/schema tests cover configuration and feedback validation.
- Extension contract tests exercise enabled, disabled, and omitted-plugin paths,
  tool selection, adapted prompt context, and preservation of unrelated tools.
- Real shell tests prove that bundled stubs are on PATH, help works, errors use
  stderr, operation exit codes are nonzero, and files remain unchanged.
- Run CLIs directly outside Pi with no socket variables, nonexistent/inaccessible
  sockets, and sockets that disconnect mid-delivery. Verify there are no crashes
  or feedback errors in command streams and operation results remain identical.
  Repeat these standalone contracts for each future real edit implementation.
- Integration tests prove that CLI feedback reaches Pi separately from process
  streams, display-only feedback does not enter model context, optional telemetry
  respects recording/redaction policy, and session shutdown removes channel resources.
- Channel tests cover fragmented frames, concurrent CLI operations, correlation,
  duplicate/malformed/oversized events, acknowledgements, unavailable listeners,
  delivery timeouts, and cleanup on session changes. Delivery failures preserve
  operation exit codes and never cause a second edit.
- Presentation/schema fixtures cover reads, successful edits and diffs, multi-file
  edits, progress, errors, cancellation, stub failures, omitted previews, and terminal
  events received without their start. Verify tool-style log/feed rendering and
  that content-bearing fields do not leak into metadata-only recordings.
- Comparison fixtures verify native and CLI edit success/failure accounting through
  the same telemetry channel, one terminal count per operation, parent shell
  exclusion, missing-outcome handling, and Langfuse naming/nesting/error mapping.
- Exercise the plugin directly with installed `pi` and verify runner selection,
  including the relevant container smoke path.
- Run `bun run check` and resolve all lint, TypeScript, and test failures. Before any
  commit, run `bun run lint` from the repository root and the required checks.
- Deliver the switchable plugin and bundled CLI scaffolding; the Pi-compatible
  editor and revised shell guidance are completed in the milestone above.
