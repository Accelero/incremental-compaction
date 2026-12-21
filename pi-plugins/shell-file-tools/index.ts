import { readFile, rm } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import { delimiter } from "node:path";
import { randomUUID } from "node:crypto";
import { createBashToolDefinition, createLocalBashOperations, type ExtensionAPI, type ExtensionContext, type ToolDefinition, type BashToolDetails } from "@earendil-works/pi-coding-agent";
import { Container, Text } from "@earendil-works/pi-tui";
import { FeedbackChannel } from "./src/channel.ts";
import { parseConfig, type Config } from "./src/config.ts";
import { metadataOnly, type Feedback } from "./src/protocol.ts";
import { sanitize } from "./src/privacy.ts";
import { feedbackLines } from "./src/presentation.ts";
import { captureBash } from "./src/bash.ts";
import { couldBeImage, imageResult } from "./src/image.ts";

const removed = new Set(["read", "edit", "write", "grep", "find", "ls", "powershell"]);
const removedFor = (config: Config) => config.mode === "edit_only" ? new Set(["edit"]) : removed;
const bin = fileURLToPath(new URL("./bin", import.meta.url));
const guidance = `File operations use bash. Bundled pi-file-read and pi-file-edit are on PATH; use --help for details.
Read: pi-file-read '{"path":"src/example.ts","offset":1,"limit":100}'. offset/limit are optional, lines start at 1; follow continuation notices until complete.
Edit: pi-file-edit - <<'JSON'
{"path":"src/example.ts","edits":[{"oldText":"unique original text","newText":"replacement"}]}
JSON
Edits use Pi 1.10.0 behavior. Batch separate changes to one file in edits[]. Every oldText matches a unique non-overlapping region of the ORIGINAL file; merge overlapping/nearby changes. Keep oldText small but unique. Success text is stdout; errors are stderr with nonzero exit status.
Use rg for content search and rg --files for file discovery; filter with -g 'pattern'. Add --hidden to include hidden files, --no-ignore to include ignored files, and -uuu only when intentionally including hidden, ignored and binary content. Use ordinary ls for directory listings. Write files with shell redirection and quoted heredocs such as cat > file <<'EOF' to preserve literal content.
Image reads emit binary stdout, usable in pipes/redirections. A single complete supported image reaching bash stdout is presented through Pi's native image handling. Mixed output remains text. Audio/video have no attachment support. CLI metadata/diffs are displayed separately through optional feedback.
--feedback-test is a synthetic integration fixture; it never accesses files.`;
const editGuidance = `Edit existing files through bash using bundled pi-file-edit, which is on PATH. Native edit is unavailable; other Pi tools keep their normal behavior.
pi-file-edit - <<'JSON'
{"path":"src/example.ts","edits":[{"oldText":"unique original text","newText":"replacement"}]}
JSON
Edits use Pi 1.10.0 behavior. Batch separate changes to one file in edits[]. Every oldText matches a unique non-overlapping region of the ORIGINAL file; merge overlapping/nearby changes. Keep oldText small but unique. Success text is stdout; errors are stderr with nonzero exit status. Use pi-file-edit --help for details. Metadata/diffs reach Pi through optional feedback.`;
const guidanceFor = (config: Config) => {
  const selected = config.mode === "edit_only" ? editGuidance : guidance;
  return config.implementation === "stub"
    ? `${selected}\nThis session selects STUB integration mode: normal CLI operations report not_implemented without reading or changing files. Use --feedback-test only for synthetic feedback.`
    : selected;
};

export default function shellFileTools(pi: ExtensionAPI) {
  pi.registerFlag("shell-file-tools-config", { type: "string", description: "Shell file tools JSON config; absent means default Pi tools" });
  let channel: FeedbackChannel | undefined, config: Config | undefined, context: ExtensionContext | undefined;
  let configured = false, ready = false;
  let secrets: string[] = [], lastModelId: string | undefined;
  const display = new Map<string, Map<string, Feedback>>();
  const toolCommands = new Map<string, string>();
  const imageErrors = new Set<string>();
  const emit = (event_type: string, payload: Record<string, unknown>, correlation: Record<string, string>, content = false) => {
    if (!config?.telemetry || !context) return;
    try {
      pi.events.emit("experiment:telemetry:v1", { schema_version: "1.0.0", source: "shell-file-tools", session_id: context.sessionManager.getSessionId(),
        event_type, correlation, payload: sanitize(payload, secrets), ...(content ? { content_record: true, local_only: process.env.PI_TELEMETRY_EXPORT_CONTENTS !== "1" } : {}) });
    } catch { /* optional telemetry */ }
  };
  const diagnostic = (code: string, correlation: Record<string, string> = {}) => {
    emit("shell_file_tools.feedback_diagnostic", { code, coverage: "incomplete" }, correlation);
    try { if (context?.hasUI) context.ui.setStatus("shell-file-tools", `File feedback: ${code}`); } catch { /* UI optional */ }
  };
  const receive = (commandId: string, parentId?: string, modelId?: string) => (original: Feedback) => {
    const event = sanitize(original, secrets), metadata = metadataOnly(event);
    const correlation = { command_id: commandId, operation_id: event.operation_id, tool_call_id: `cli:${commandId}:${event.operation_id}`,
      ...(parentId ? { parent_tool_call_id: parentId } : {}), ...(modelId ? { model_call_id: modelId } : {}) };
    const operations = display.get(commandId) ?? new Map<string, Feedback>();
    operations.set(event.operation_id, event); display.set(commandId, operations);
    while (display.size > (config?.maxDisplayCommands ?? 64)) { const key = display.keys().next().value; if (key) display.delete(key); }
    // Bound retained preview content independently of the metadata ledger.
    while (Buffer.byteLength(JSON.stringify([...display.values()].flatMap(m => [...m.values()]))) > (config?.maxDisplayBytes ?? 1048576)) {
      const key = display.keys().next().value; if (key) display.delete(key); else break;
    }
    try { pi.appendEntry("shell-file-tools.feedback", { ...metadata, correlation }); } catch { diagnostic("session_record_failed", correlation); }
    const payload = { tool_name: event.operation, actual_tool_name: event.tool, invocation_surface: "cli", implementation: event.implementation,
      implementation_version: event.implementation_version, synthetic: event.synthetic, feedback: metadata,
      ...(event.result ? { outcome: event.result.status, is_error: event.result.status === "error", duration_ms: event.result.duration_ms, exit_code: event.result.exit_code } : {}),
      ...(event.error ? { error_code: event.error.code } : {}) };
    if (event.phase === "started") emit("tool_call.started", payload, correlation);
    else if (event.phase === "completed" || event.phase === "failed") emit("tool_call.completed", payload, correlation);
    if (event.content && process.env.PI_TELEMETRY_RECORD_CONTENTS === "1") emit("tool_call.result_content", { tool_name: event.operation, redaction_applied: true, body: event.content }, correlation, true);
    if (!parentId && context?.hasUI && event.result) {
      try { context.ui.notify(feedbackLines([event], false).join("\n"), event.result.status === "error" ? "error" : "info");
        if (event.content) context.ui.setWidget("shell-file-tools", feedbackLines([event], true).slice(0, 40));
      } catch { /* UI optional */ }
    }
  };
  const environment = (env: NodeJS.ProcessEnv, commandId: string) => ({ ...env, PATH: `${bin}${delimiter}${env.PATH ?? ""}`,
    PI_FILE_TOOLS_SOCKET: channel?.path, PI_FILE_TOOLS_COMMAND_ID: commandId, PI_FILE_TOOLS_FEEDBACK_TIMEOUT_MS: String(config?.feedbackTimeoutMs ?? 250),
    PI_FILE_TOOLS_IMPLEMENTATION: config?.implementation });
  const finish = (commandId: string) => {
    const incomplete = channel?.finishCommand(commandId) ?? [];
    for (const operationId of incomplete) {
      diagnostic("missing_terminal", { command_id: commandId, operation_id: operationId, tool_call_id: `cli:${commandId}:${operationId}` });
      const row = display.get(commandId)?.get(operationId);
      if (row) emit("tool_call.incomplete", { tool_name: row.operation, implementation: row.implementation, invocation_surface: "cli", synthetic: row.synthetic }, { tool_call_id: `cli:${commandId}:${operationId}`, command_id: commandId });
    }
  };
  pi.events.on("experiment:telemetry:v1", (value: unknown) => {
    if (!value || typeof value !== "object") return;
    const event = value as { event_type?: string; source?: string; correlation?: { model_call_id?: string } };
    if (event.source === "pi-telemetry" && event.event_type === "model_call.completed") lastModelId = event.correlation?.model_call_id;
  });
  pi.on("session_start", async (_event, ctx) => {
    ready = false;
    await channel?.close(); channel = undefined; display.clear(); toolCommands.clear(); imageErrors.clear(); lastModelId = undefined; context = ctx;
    if (!configured) {
      const path = pi.getFlag("shell-file-tools-config");
      config = typeof path === "string" && path ? parseConfig(JSON.parse(await readFile(path, "utf8")) as unknown) : undefined;
      configured = true;
    }
    if (!config?.enabled) return;
    if (config.mode === "bash_only") {
      try {
        const result = await createLocalBashOperations().exec("command -v rg", ctx.cwd, {
          env: environment(process.env, "prerequisite"), onData: () => {},
        });
        if (result.exitCode !== 0) throw new Error("ripgrep unavailable");
      } catch { throw new Error("shell-file-tools requires ripgrep (rg) on the agent bash PATH. Install ripgrep before enabling this plugin."); }
    }
    secrets = Object.entries(process.env).flatMap(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD|HEADERS/i.test(key) && value ? [value] : []);
    if (process.env.PI_TELEMETRY_REDACT_VALUES_FILE) {
      const values: unknown = JSON.parse(await readFile(process.env.PI_TELEMETRY_REDACT_VALUES_FILE, "utf8"));
      if (Array.isArray(values)) secrets.push(...values.filter((v): v is string => typeof v === "string"));
    }
    channel = new FeedbackChannel(config, diagnostic);
    try { await channel.start(); }
    catch { channel = undefined; diagnostic("listener_unavailable"); }
    const base = createBashToolDefinition(ctx.cwd);
    const toolGuidance = guidanceFor(config);
    type Details = BashToolDetails & { fileTools?: { command_id: string; operations: Feedback[] } };
    type RenderState = Parameters<NonNullable<typeof base.renderResult>>[3]["state"];
    const definition: ToolDefinition<typeof base.parameters, Details | undefined, RenderState> = { ...base,
      description: `${base.description}\n${config.mode === "bash_only" ? "Single-image stdout is returned as a native Pi image attachment.\n" : ""}${toolGuidance}`,
      promptSnippet: config.mode === "edit_only" ? "Execute shell commands and bundled editor" : "Execute shell commands and bundled file CLIs",
      promptGuidelines: [...base.promptGuidelines ?? [], toolGuidance],
      execute: async (id, params, signal, onUpdate, toolCtx) => {
        if (!ready || !config?.enabled) return base.execute(id, params, signal, onUpdate, toolCtx);
        const modelId = lastModelId;
        let refresh = () => {};
        const commandId = channel?.openCommand(event => { receive(commandId, id, modelId)(event); refresh(); }, id) ?? randomUUID();
        toolCommands.set(id, commandId);
        while (toolCommands.size > config.maxDisplayCommands) { const key = toolCommands.keys().next().value; if (key) toolCommands.delete(key); }
        type Result = Awaited<ReturnType<typeof base.execute>>;
        let latest: Result = { content: [], details: undefined };
        const decorate = (result: Result) => ({ ...result, details: { ...result.details, fileTools: { command_id: commandId,
          operations: [...display.get(commandId)?.values() ?? []].map(metadataOnly) } } });
        refresh = () => { try { onUpdate?.(decorate(latest)); } catch { /* UI optional */ } };
        if (config.mode === "edit_only") {
          const wrapped = createBashToolDefinition(toolCtx.cwd, { spawnHook: spawn => ({ ...spawn, env: environment(spawn.env, commandId) }) });
          try {
            return decorate(await wrapped.execute(id, params, signal, update => { latest = update; refresh(); }, toolCtx));
          } finally { finish(commandId); }
        }
        const capture = captureBash(config.maxImageBytes);
        const wrapped = createBashToolDefinition(toolCtx.cwd, { operations: { exec: async (command, cwd, options) => {
          await capture.operations.exec(command, cwd, options);
          // Format all output with Pi first; restore the actual status after image translation.
          return { exitCode: 0 };
        } },
          spawnHook: spawn => ({ ...spawn, env: environment(spawn.env, commandId) }) });
        const attachImage = async (result?: Result) => {
          const stdout = capture.stdout(), stderr = capture.stderr(), code = capture.exitCode();
          if (!stdout || !stderr || code === null || signal?.aborted) return;
          const image = await imageResult(stdout, toolCtx, signal);
          if (!image) return;
          const textFormatter = createBashToolDefinition(toolCtx.cwd, { operations: { exec: (_command, _cwd, { onData }) => {
            onData(stderr); return Promise.resolve({ exitCode: 0 });
          } } });
          const stderrResult = await textFormatter.execute(id, { command: "" }, signal, undefined, toolCtx);
          if (result?.details?.fullOutputPath) await rm(result.details.fullOutputPath, { force: true });
          if (code !== 0) imageErrors.add(id);
          return decorate({ content: [...image.content, { type: "text", text: `${stderr.length ? `stderr:\n${stderrResult.content.filter(b => b.type === "text").map(b => b.text).join("\n")}\n` : ""}Command exited with code ${code}` }],
            details: stderrResult.details });
        };
        try {
          const result = await wrapped.execute(id, params, signal, update => {
            // Partial bytes are not an image. Keep binary candidates out of live text previews.
            const bytes = capture.stdout();
            if (!bytes || !couldBeImage(bytes)) { latest = update; refresh(); }
          }, toolCtx);
          const image = await attachImage(result);
          if (image) return image;
          const exitCode = capture.exitCode();
          if (exitCode !== 0) {
            return decorate({ ...result, isError: true,
              content: [...result.content, { type: "text", text: `Command exited with code ${exitCode}` }],
              structuredContent: { ...(typeof result.structuredContent === "object" ? result.structuredContent : {}), exit_code: exitCode } });
          }
          return decorate(result);
        } finally { finish(commandId); }
      },
      renderResult: (result, options, theme, renderCtx) => {
        const component = new Container();
        const native = base.renderResult?.(result, options, theme, renderCtx);
        if (native) component.addChild(native);
        const details = result.details;
        const commandId = details?.fileTools?.command_id ?? toolCommands.get(renderCtx.toolCallId);
        const rows = commandId ? [...display.get(commandId)?.values() ?? details?.fileTools?.operations ?? []] : [];
        const lines = feedbackLines(rows, options.expanded);
        if (lines.length) component.addChild(new Text(lines.join("\n"), 0, 0));
        return component;
      },
    };
    pi.registerTool(definition);
    const excluded = removedFor(config);
    pi.setActiveTools([...new Set([...pi.getActiveTools().filter(name => !excluded.has(name)), "bash"])]);
    ready = true;
  });
  pi.on("before_agent_start", event => {
    if (!ready || !config?.enabled) return;
    const excluded = removedFor(config);
    event.systemPromptOptions.selectedTools = [...new Set([...event.systemPromptOptions.selectedTools.filter(name => !excluded.has(name)), "bash"])];
    event.systemPromptOptions.sections.shell_file_tools = guidanceFor(config);
  });
  pi.on("tool_result", event => {
    if (!ready || !config?.enabled || event.toolName !== "bash") return;
    const imageError = imageErrors.delete(event.toolCallId);
    const commandId = toolCommands.get(event.toolCallId);
    if (!commandId) return imageError ? { isError: true } : undefined;
    const details = event.details && typeof event.details === "object" && !Array.isArray(event.details) ? event.details : {};
    return { ...(imageError ? { isError: true } : {}), details: { ...details, fileTools: { command_id: commandId,
      operations: [...display.get(commandId)?.values() ?? []].map(metadataOnly) } } };
  });
  pi.on("user_bash", () => {
    if (!ready || !config?.enabled) return;
    return { operations: { exec: async (command, cwd, options) => {
      const active = channel;
      const commandId = active?.openCommand(event => receive(commandId)(event)) ?? randomUUID();
      try { return await createLocalBashOperations().exec(command, cwd, { ...options, env: environment(options.env ?? process.env, commandId) }); }
      finally { finish(commandId); }
    } } };
  });
  pi.on("session_shutdown", async () => {
    for (const command of channel?.commands.keys() ?? []) finish(command);
    await channel?.close(); channel = undefined; display.clear(); toolCommands.clear(); imageErrors.clear();
    ready = false;
    if (context?.hasUI) { context.ui.setWidget("shell-file-tools", undefined); context.ui.setStatus("shell-file-tools", undefined); }
    context = undefined;
  });
}
