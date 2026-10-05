import { expect, test, spyOn } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { createEventBus, SessionManager, type createBashToolDefinition, type ExtensionAPI, type ExtensionContext } from "@earendil-works/pi-coding-agent";
import type { TelemetryEvent } from "../../telemetry-core/src/protocol.ts";
import extension from "../index.ts";
import { FeedbackChannel } from "../src/channel.ts";

test("enabled plugin shadows file tools, preserves shell semantics, records metadata and stays out of model content", async () => {
  const dir = await mkdtemp("/tmp/file-tools-extension-");
  const path = join(dir, "config.json"); await writeFile(path, JSON.stringify({ enabled: true }));
  const envBefore = process.env.PI_FILE_TOOLS_SOCKET;
  for (const [enabled, telemetry, unavailable] of [[undefined, true, false], [false, true, false], [true, true, false], [true, false, false], [true, true, true]] as const) {
    const hooks = new Map<string, (event: unknown, ctx: ExtensionContext) => unknown>();
    const bus = createEventBus(), events: TelemetryEvent[] = [], entries: unknown[] = [];
    bus.on("experiment:telemetry:v1", (event: unknown) => events.push(event as TelemetryEvent));
    let active = ["read", "edit", "write", "bash", "grep", "custom"], bash: ReturnType<typeof createBashToolDefinition> | undefined;
    if (enabled !== undefined) await writeFile(path, JSON.stringify({ enabled, telemetry }));
    const ctx = { cwd: dir, hasUI: false, sessionManager: SessionManager.inMemory(dir) } as unknown as ExtensionContext;
    extension({ registerFlag() {}, getFlag: () => enabled === undefined ? undefined : path, events: bus,
      on: (name: string, handler: (event: unknown, ctx: ExtensionContext) => unknown) => hooks.set(name, handler),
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
      expect(active).toEqual(["bash", "custom"]); expect(prompt.systemPromptOptions.sections.shell_file_tools).toContain("pi-file-edit");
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
      const failure = await tool.execute("stub-parent", { command: "pi-file-edit fixture.txt" }, undefined, undefined, ctx).catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(events.filter(e => e.event_type === "tool_call.completed")).toHaveLength(telemetry ? 2 : 0);
      if (telemetry) expect(events.filter(e => e.event_type === "tool_call.completed")[1].payload).toMatchObject({ is_error: true, error_code: "not_implemented" });
      expect(process.env.PI_FILE_TOOLS_SOCKET).toBe(envBefore);
    } finally { await hook("session_shutdown"); listener?.mockRestore(); bus.clear(); }
  }
  await rm(dir, { recursive: true, force: true });
});
