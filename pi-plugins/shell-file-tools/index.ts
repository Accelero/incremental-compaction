import { readFile } from "node:fs/promises";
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

const removed = new Set(["read", "edit", "write", "grep", "find", "ls"]);
const bin = fileURLToPath(new URL("./bin", import.meta.url));
const guidance = "File operations use shell commands through bash. Bundled pi-file-read, pi-file-edit and pi-file-write are placeholders on PATH: use --help for their interface. Normal operations fail with not_implemented and never read/change files. --feedback-test is an explicitly synthetic IPC/UI integration test, not a real file operation. Use ordinary shell commands (cat, sed, rg, ls, find) for actual inspection; real editing CLI implementations will be provided later. CLI feedback is displayed separately and does not replace stdout/stderr.";

export default function shellFileTools(pi: ExtensionAPI) {
  pi.registerFlag("shell-file-tools-config", { type: "string", description: "Shell file tools JSON config; absent means default Pi tools" });
  let channel: FeedbackChannel | undefined, config: Config | undefined, context: ExtensionContext | undefined;
  let configured = false;
  let secrets: string[] = [], lastModelId: string | undefined;
  const display = new Map<string, Map<string, Feedback>>();
  const toolCommands = new Map<string, string>();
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
    PI_FILE_TOOLS_SOCKET: channel?.path, PI_FILE_TOOLS_COMMAND_ID: commandId, PI_FILE_TOOLS_FEEDBACK_TIMEOUT_MS: String(config?.feedbackTimeoutMs ?? 250) });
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
    await channel?.close(); channel = undefined; display.clear(); toolCommands.clear(); lastModelId = undefined; context = ctx;
    if (!configured) {
      const path = pi.getFlag("shell-file-tools-config");
      config = typeof path === "string" && path ? parseConfig(JSON.parse(await readFile(path, "utf8")) as unknown) : undefined;
      configured = true;
    }
    if (!config?.enabled) return;
    secrets = Object.entries(process.env).flatMap(([key, value]) => /KEY|TOKEN|SECRET|PASSWORD|HEADERS/i.test(key) && value ? [value] : []);
    if (process.env.PI_TELEMETRY_REDACT_VALUES_FILE) {
      const values: unknown = JSON.parse(await readFile(process.env.PI_TELEMETRY_REDACT_VALUES_FILE, "utf8"));
      if (Array.isArray(values)) secrets.push(...values.filter((v): v is string => typeof v === "string"));
    }
    channel = new FeedbackChannel(config, diagnostic);
    try { await channel.start(); }
    catch { channel = undefined; diagnostic("listener_unavailable"); }
    const base = createBashToolDefinition(ctx.cwd);
    type Details = BashToolDetails & { fileTools?: { command_id: string; operations: Feedback[] } };
    type RenderState = Parameters<NonNullable<typeof base.renderResult>>[3]["state"];
    const definition: ToolDefinition<typeof base.parameters, Details | undefined, RenderState> = { ...base,
      description: `${base.description}\n${guidance}`,
      promptSnippet: "Execute shell commands and bundled file CLIs",
      promptGuidelines: [...base.promptGuidelines ?? [], guidance],
      execute: async (id, params, signal, onUpdate, toolCtx) => {
        if (!config?.enabled) return base.execute(id, params, signal, onUpdate, toolCtx);
        const modelId = lastModelId;
        let refresh = () => {};
        const commandId = channel?.openCommand(event => { receive(commandId, id, modelId)(event); refresh(); }, id) ?? randomUUID();
        toolCommands.set(id, commandId);
        while (toolCommands.size > config.maxDisplayCommands) { const key = toolCommands.keys().next().value; if (key) toolCommands.delete(key); }
        const wrapped = createBashToolDefinition(toolCtx.cwd, { spawnHook: spawn => ({ ...spawn, env: environment(spawn.env, commandId) }) });
        type Result = Awaited<ReturnType<typeof base.execute>>;
        let latest: Result = { content: [], details: undefined };
        const decorate = (result: Result) => ({ ...result, details: { ...result.details, fileTools: { command_id: commandId,
          operations: [...display.get(commandId)?.values() ?? []].map(metadataOnly) } } });
        refresh = () => { try { onUpdate?.(decorate(latest)); } catch { /* UI optional */ } };
        try {
          const result = await wrapped.execute(id, params, signal, update => { latest = update; refresh(); }, toolCtx);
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
    pi.setActiveTools([...new Set([...pi.getActiveTools().filter(name => !removed.has(name)), "bash"])]);
  });
  pi.on("before_agent_start", event => {
    if (!config?.enabled) return;
    event.systemPromptOptions.selectedTools = [...new Set([...event.systemPromptOptions.selectedTools.filter(name => !removed.has(name)), "bash"])];
    event.systemPromptOptions.sections.shell_file_tools = guidance;
  });
  pi.on("tool_result", event => {
    if (!config?.enabled || event.toolName !== "bash") return;
    const commandId = toolCommands.get(event.toolCallId);
    if (!commandId) return;
    const details = event.details && typeof event.details === "object" && !Array.isArray(event.details) ? event.details : {};
    return { details: { ...details, fileTools: { command_id: commandId,
      operations: [...display.get(commandId)?.values() ?? []].map(metadataOnly) } } };
  });
  pi.on("user_bash", () => {
    if (!config?.enabled) return;
    return { operations: { exec: async (command, cwd, options) => {
      const active = channel;
      const commandId = active?.openCommand(event => receive(commandId)(event)) ?? randomUUID();
      try { return await createLocalBashOperations().exec(command, cwd, { ...options, env: environment(options.env ?? process.env, commandId) }); }
      finally { finish(commandId); }
    } } };
  });
  pi.on("session_shutdown", async () => {
    for (const command of channel?.commands.keys() ?? []) finish(command);
    await channel?.close(); channel = undefined; display.clear(); toolCommands.clear();
    if (context?.hasUI) { context.ui.setWidget("shell-file-tools", undefined); context.ui.setStatus("shell-file-tools", undefined); }
    context = undefined;
  });
}
