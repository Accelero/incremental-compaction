import { expect, test, spyOn } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createEventBus, SessionManager, type createBashToolDefinition, type ExtensionAPI, type ExtensionToolContext } from "@earendil-works/pi-coding-agent";
import type { TelemetryEvent } from "../../telemetry-core/src/protocol.ts";
import extension from "../index.ts";
import { FeedbackChannel } from "../src/channel.ts";

test("enabled plugin shadows file tools, preserves shell semantics, records metadata and stays out of model content", async () => {
  const dir = await mkdtemp("/tmp/file-tools-extension-");
  const path = join(dir, "config.json"); await writeFile(path, JSON.stringify({ enabled: true }));
  const envBefore = process.env.PI_FILE_TOOLS_SOCKET;
  for (const [enabled, telemetry, unavailable, mode] of [[undefined, true, false, "bash_only"], [false, true, false, "bash_only"], [true, true, false, "bash_only"], [true, false, false, "bash_only"], [true, true, true, "bash_only"], [true, true, false, "edit_only"], [true, true, true, "edit_only"]] as const) {
    const hooks = new Map<string, (event: unknown, ctx: ExtensionToolContext) => unknown>();
    const bus = createEventBus(), events: TelemetryEvent[] = [], entries: unknown[] = [];
    bus.on("experiment:telemetry:v1", (event: unknown) => events.push(event as TelemetryEvent));
    let active = ["read", "edit", "write", "bash", "grep", "find", "ls", "powershell", "custom"], bash: ReturnType<typeof createBashToolDefinition> | undefined;
    if (enabled !== undefined) await writeFile(path, JSON.stringify({ enabled, telemetry, implementation: "stub", mode }));
    const ctx = { cwd: dir, hasUI: false, sessionManager: SessionManager.inMemory(dir) } as unknown as ExtensionToolContext;
    extension({ registerFlag() {}, exec: () => Promise.resolve({ code: 0, stdout: "/usr/bin/rg", stderr: "" }), getFlag: () => enabled === undefined ? undefined : path, events: bus,
      on: (name: string, handler: (event: unknown, ctx: ExtensionToolContext) => unknown) => hooks.set(name, handler),
      registerTool: (tool: ReturnType<typeof createBashToolDefinition>) => { bash = tool; }, getActiveTools: () => active,
      setActiveTools: (names: string[]) => { active = names; }, appendEntry: (_type: string, data: unknown) => entries.push(data),
    } as unknown as ExtensionAPI);
    const hook = (name: string, event: unknown = {}) => { const fn = hooks.get(name); if (!fn) throw new Error(name); return fn(event, ctx); };
    const listener = unavailable ? spyOn(FeedbackChannel.prototype, "start").mockRejectedValue(new Error("Unavailable")) : undefined;
    try {
      await hook("session_start");
      const prompt = { systemPromptOptions: { selectedTools: [...active], sections: {} as Record<string, string> } };
      await hook("before_agent_start", prompt);
      if (!enabled) { expect(bash).toBeUndefined(); expect(active).toContain("edit"); expect(prompt.systemPromptOptions.sections).toEqual({}); continue; }
      expect(active).toEqual(mode === "edit_only" ? ["read", "write", "bash", "grep", "find", "ls", "powershell", "custom"] : ["bash", "custom"]);
      expect(prompt.systemPromptOptions.selectedTools).toEqual(active);
      expect(prompt.systemPromptOptions.sections.shell_file_tools).toContain("pi-file-edit");
      if (mode === "edit_only") {
        expect(prompt.systemPromptOptions.sections.shell_file_tools).not.toContain("pi-file-read");
        expect(prompt.systemPromptOptions.sections.shell_file_tools).not.toContain("File operations use bash");
      }
      const tool = bash as unknown as ReturnType<typeof createBashToolDefinition>;
      const result = await tool.execute("parent", { command: "pi-file-edit --feedback-test fixture.txt" }, undefined, undefined, ctx);
      expect(JSON.stringify(result.content)).not.toContain("old synthetic value");
      expect(JSON.stringify(result.details)).not.toContain("old synthetic value"); expect(JSON.stringify(entries)).not.toContain("old synthetic value");
      if (unavailable) {
        expect(events.some(e => e.event_type === "shell_file_tools.feedback_diagnostic")).toBe(true);
        expect(JSON.stringify(result.content)).toContain("files_changed");
        continue;
      }
      expect(events.filter(e => e.event_type === "tool_call.completed")).toHaveLength(telemetry ? 1 : 0);
      if (telemetry) expect(events.find(e => e.event_type === "tool_call.completed")?.correlation).toMatchObject({ parent_tool_call_id: "parent" });
      if (telemetry) expect(events.find(e => e.event_type === "tool_call.completed")?.payload).toMatchObject({ tool_name: "edit", invocation_surface: "cli", synthetic: true });
      const failure = await tool.execute("stub-parent", { command: "pi-file-edit fixture.txt" }, undefined, undefined, ctx);
      expect(failure).toMatchObject({ isError: true, structuredContent: { exit_code: 1 } });
      expect(events.filter(e => e.event_type === "tool_call.completed")).toHaveLength(telemetry ? 2 : 0);
      if (telemetry) expect(events.filter(e => e.event_type === "tool_call.completed")[1].payload).toMatchObject({ is_error: true, error_code: "not_implemented" });
      expect(process.env.PI_FILE_TOOLS_SOCKET).toBe(envBefore);
    } finally { await hook("session_shutdown"); listener?.mockRestore(); bus.clear(); }
  }
  await rm(dir, { recursive: true, force: true });
}, 15_000);

test('missing ripgrep reports the prerequisite without applying a partial tool or prompt switch', async () => {
  const dir = await mkdtemp('/tmp/pi-file-tools-prerequisite-'), bus = createEventBus();
  const previous = process.env.PATH;
  const path = join(dir, 'config.json'); await writeFile(path, JSON.stringify({ enabled: true }));
  const hooks = new Map<string, (event: unknown, ctx: ExtensionToolContext) => unknown>();
  let registered = false, selected = ['read', 'edit', 'bash'];
  const ctx = { cwd: dir, hasUI: false, sessionManager: SessionManager.inMemory(dir) } as unknown as ExtensionToolContext;
  extension({ registerFlag() {}, getFlag: () => path, events: bus,
    on: (name: string, handler: (event: unknown, ctx: ExtensionToolContext) => unknown) => hooks.set(name, handler),
    registerTool: () => { registered = true; }, getActiveTools: () => selected, setActiveTools: (tools: string[]) => { selected = tools; }, appendEntry() {},
  } as unknown as ExtensionAPI);
  try {
    process.env.PATH = dir;
    const error: unknown = await Promise.resolve(hooks.get('session_start')?.({}, ctx)).catch((e: unknown) => e);
    expect(String(error)).toContain('requires ripgrep'); expect(registered).toBe(false); expect(selected).toEqual(['read', 'edit', 'bash']);
    const prompt = { systemPromptOptions: { selectedTools: [...selected], sections: {} } };
    await hooks.get('before_agent_start')?.(prompt, ctx);
    expect(prompt.systemPromptOptions.selectedTools).toEqual(selected); expect(prompt.systemPromptOptions.sections).toEqual({});
  } finally {
    process.env.PATH = previous; await hooks.get('session_shutdown')?.({}, ctx); bus.clear(); await rm(dir, { recursive: true, force: true });
  }
});
