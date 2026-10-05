# Shell file tools

An optional vanilla Pi extension that replaces the active read/edit/write/grep/find/ls
surface with shell-based file CLIs. Bash retains Pi's execution, output truncation,
timeout, cancellation and standard rendering. Other custom tools remain available.
The package bundles its CLIs; no separate tool installation is required. Pi and Node.js
are required. Current CLIs are placeholders: **no actual reads or edits are performed**.

## Run

From the repository root:

```bash
pi -e ./pi-plugins/shell-file-tools/index.ts \
  --shell-file-tools-config "$PWD/configs/file-tools/stub.json"
```

Omit the config flag, use `{"enabled":false}`, or omit the extension for default Pi.
Configuration is fixed for the extension runtime; use `/reload` after changing configuration.
There is no runtime tool-mode toggle. When enabled, bash is activated and native file
operations are removed from the active set and provider prompt. This is tool selection,
not a filesystem sandbox: ordinary shell commands remain available.

With telemetry/compaction, load extensions in this order:

```bash
pi -e ./pi-plugins/telemetry-core/index.ts \
  -e ./pi-plugins/pi-telemetry/index.ts \
  -e ./pi-plugins/incremental-compaction/index.ts \
  -e ./pi-plugins/shell-file-tools/index.ts \
  --shell-file-tools-config "$PWD/configs/file-tools/stub.json"
```

Inside Pi's bash tool (and interactive `!` shell), the package's `bin/` is on PATH:

```bash
pi-file-read --help
pi-file-edit path/to/file
pi-file-write path/to/file
pi-file-edit --feedback-test fixture.txt
```

Normal operations print `not_implemented` to stderr, leave stdout empty, and exit 1.
`--feedback-test` emits explicitly synthetic started/progress/success events, a read
preview or unified edit diff, prints a small synthetic JSON result to stdout and exits
0. It neither reads nor changes the named file. Synthetic and stub outcomes are
excluded from reliability rates. Arguments are provisional, not a future editing API.

Standalone use works too:

```bash
./pi-plugins/shell-file-tools/bin/pi-file-edit --help
./pi-plugins/shell-file-tools/bin/pi-file-edit --feedback-test fixture.txt
```

No socket or Pi environment is required. Missing/inaccessible/disconnected sockets,
rejected events and acknowledgement timeouts never crash CLIs or change their streams
or operation exit codes. The optional feedback client is `lib/feedback.mjs` and can be
reused by future implementations; file-operation code remains in the CLI process.
If Pi cannot start its listener, it reports a feedback diagnostic and still exposes
the bundled commands on PATH; the CLIs run with standalone behavior.

## Feedback protocol and presentation

The plugin creates a private temporary directory (0700) and Unix socket (0600) for
its session. It injects `PI_FILE_TOOLS_SOCKET`, `PI_FILE_TOOLS_COMMAND_ID` and
`PI_FILE_TOOLS_FEEDBACK_TIMEOUT_MS` into each child shell only. It does not mutate
Pi's parent PATH/environment. The protocol is UTF-8 NDJSON with JSON acknowledgements.
`src/protocol.ts` defines its TypeBox schema and validation; `feedback.schema.json`
is the matching distributable JSON Schema. Version 1 includes identity, operation,
phase, sequence, timestamp, implementation/version, synthetic flag, presentation,
input file/range information, progress, terminal result, structured error and optional
content (diffs/previews). Terminal events contain enough metadata for standalone display.

Each CLI operation gets its own ID; many operations may belong to one shell call.
The server validates active command IDs, versions, structure, outcome consistency,
transition ordering, size and operation/event limits. Duplicate IDs are acknowledged
without re-recording. Acknowledgements indicate acceptance, not durable sink delivery
or proof that an edit was correct. `configs/file-tools/stub.json` lists all limits.
Display retention evicts oldest command previews when its byte/command cap is reached;
canonical metadata is independent of that transient display cache.

Model shell calls show operation status, timing and file information beneath the
normal shell result, with expanded details/diffs in Pi's tool feed. Interactive user
shell commands also produce notifications and a bounded preview widget. Sanitized
metadata is appended as `shell-file-tools.feedback` custom **data entries** in the
native session log. Metadata-only tool details support replay of shell results,
including failed calls; custom data entries retain received lifecycle metadata.
No custom conversation messages or feedback text are injected into model-visible
shell output. Normal stdout/stderr remain the model's CLI results.

Preview/diff content is transient by default. Only `PI_TELEMETRY_RECORD_CONTENTS=1`
authorizes sanitized canonical content recording; export additionally requires
`PI_TELEMETRY_EXPORT_CONTENTS=1`. Session data entries and shell details remain
metadata-only. Known environment secrets and the runner's explicit redaction values
are sanitized before session persistence/emission. Event schemas reject terminal
escape/control characters. Future implementations must keep private content in the
content field, rather than placing it in summaries or metadata.

## SSH forwarding

OpenSSH can forward the same JSON channel without protocol changes. For Pi on the
local host and CLIs on a remote host:

```bash
ssh -N -o ExitOnForwardFailure=yes \
  -R /remote/private/feedback.sock:/local/private/feedback.sock user@host
```

Both private parent directories must exist; the local path is Pi's current socket.
The SSH server must permit stream-local forwarding. Set the remote command's
`PI_FILE_TOOLS_SOCKET` to the remote path and propagate the harness-issued command ID
and timeout. Deploy this package's CLI files and Node.js on the remote host. Reverse
this arrangement with `-L local_socket:remote_socket` when Pi runs remotely. Keep the
tunnel alive for the command; clean up the forwarded listener path afterwards.

The extension does not manage SSH connections or remote execution. Its local wrapper
must enclose the SSH shell invocation to correlate feedback; arbitrary remote command
IDs are rejected. Tunnel loss disables feedback while standalone operations continue.
Tests exercise the protocol through a separate Unix stream relay; a real SSH host is
not required for the local contract suite.

## Experiments and metrics

Set a condition's `fileTools` to `{"enabled":true,"implementation":"stub"}` to load
and enable the extension, or omit it for the baseline. `enabled:false` tests the
loaded-but-disabled path. All options from the plugin config are supported here.
`configs/experiments/file-tools-smoke.json` runs the real keyless Pi runner with default
Pi and shell placeholders. It intentionally exercises native and placeholder errors;
it is integration evidence, not an improvement benchmark.

```bash
bun runner/src/suite.ts configs/experiments/file-tools-smoke.json --local
```

The plugin emits `tool_call.started/completed` through `experiment:telemetry:v1`,
using the same contract as pi-telemetry. Only telemetry-core writes telemetry sinks.
CLI tool IDs differ from their parent bash call; logical name, actual CLI name,
implementation/version, native/CLI surface, outcome and synthetic flag stay explicit.
Langfuse tool observations are named `tool/edit`, `tool/read`, etc., with CLI operations
nested beneath their shell observation and error status on failures.

Reports include per-implementation `tool_metrics`, cancellation/unknown counts and
latency, and calculate execution failure rate from summed successful/failed real
operations. Shell calls and synthetic/stub outcomes do not contribute to edit rates.
Known feedback diagnostics/incomplete operations invalidate coverage. Feedback is
best-effort: unobserved calls cannot be reconstructed from silence, so empirical
comparisons require verified recording coverage and reproducible artifacts. Execution
success and semantic edit correctness are separate measurements.

Container smoke (network disabled, synthetic workspaces, evidence under `artifacts/file-tools-smoke/`):

```bash
bun runner/src/smoke-file-tools.ts --build
```
