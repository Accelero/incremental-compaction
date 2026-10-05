import { createServer, type Server, type Socket } from "node:net";
import { mkdtemp, chmod, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import type { Config } from "./config.ts";
import { parseFeedback, type Feedback } from "./protocol.ts";

interface Operation { sequence: number; terminal: boolean; identity: string }
interface Command { events: Set<string>; operations: Map<string, Operation>; toolCallId?: string; receive: (event: Feedback) => void }
export class FeedbackChannel {
  readonly commands = new Map<string, Command>();
  private readonly sockets = new Set<Socket>();
  private server?: Server;
  private directory?: string;
  path = "";
  constructor(private readonly config: Config, private readonly diagnostic: (code: string) => void = () => {}) {}
  async start() {
    this.directory = await mkdtemp(join(tmpdir(), "pi-files-"));
    await chmod(this.directory, 0o700);
    this.path = join(this.directory, "feedback.sock");
    const server = this.server = createServer(socket => this.connect(socket));
    try {
      await new Promise<void>((resolve, reject) => {
        server.once("error", reject); server.listen(this.path, () => { server.off("error", reject); resolve(); });
      });
      server.on("error", () => this.diagnostic("listener_error"));
      await chmod(this.path, 0o600); server.unref();
    } catch (error) { await this.close(); throw error; }
  }
  openCommand(receive: (event: Feedback) => void, toolCallId?: string): string {
    const id = randomUUID();
    this.commands.set(id, { receive, toolCallId, events: new Set(), operations: new Map() });
    return id;
  }
  finishCommand(id: string) {
    const command = this.commands.get(id);
    this.commands.delete(id);
    return [...command?.operations.entries() ?? []].filter(([, state]) => !state.terminal).map(([operationId]) => operationId);
  }
  private connect(socket: Socket) {
    socket.on("error", () => {});
    if (this.sockets.size >= this.config.maxConnections) { socket.destroy(); this.diagnostic("connection_limit"); return; }
    this.sockets.add(socket); socket.unref();
    socket.setTimeout(this.config.feedbackTimeoutMs * 4, () => socket.destroy());
    socket.on("close", () => this.sockets.delete(socket));
    let pending = Buffer.alloc(0), frames = 0;
    socket.on("data", chunk => {
      pending = Buffer.concat([pending, typeof chunk === "string" ? Buffer.from(chunk) : chunk]);
      let newline: number;
      while ((newline = pending.indexOf(10)) !== -1) {
        if (newline > this.config.maxFrameBytes || ++frames > this.config.maxEventsPerCommand) { socket.destroy(); this.diagnostic("frame_limit"); return; }
        const line = pending.subarray(0, newline).toString("utf8"); pending = pending.subarray(newline + 1);
        let eventId = "", accepted = false, reason = "invalid_event";
        try {
          const event = parseFeedback(JSON.parse(line) as unknown); eventId = event.event_id;
          const command = this.commands.get(event.command_id);
          if (!command) throw new Error("stale_command");
          if (command.events.has(event.event_id)) { accepted = true; }
          else {
            if (command.events.size >= this.config.maxEventsPerCommand) throw new Error("event_limit");
            const state = command.operations.get(event.operation_id);
            if (!state && command.operations.size >= this.config.maxOperationsPerCommand) throw new Error("operation_limit");
            const identity = JSON.stringify([event.tool, event.operation, event.implementation, event.implementation_version, event.synthetic]);
            if (state && (state.terminal || event.sequence <= state.sequence || state.identity !== identity || event.phase === "started")) throw new Error("invalid_transition");
            command.receive(event);
            command.events.add(event.event_id);
            command.operations.set(event.operation_id, { sequence: event.sequence, terminal: event.phase === "completed" || event.phase === "failed", identity });
            accepted = true;
          }
        } catch (error) {
          const codes = ["invalid_schema", "invalid_event", "invalid_outcome", "invalid_range", "invalid_progress", "stale_command", "event_limit", "operation_limit", "invalid_transition"];
          reason = error instanceof Error && codes.includes(error.message) ? error.message : "invalid_event";
          this.diagnostic(reason);
        }
        socket.write(JSON.stringify({ version: 1, event_id: eventId, accepted, ...(accepted ? {} : { reason }) }) + "\n");
      }
      if (pending.length > this.config.maxFrameBytes) { socket.destroy(); this.diagnostic("frame_limit"); }
    });
  }
  async close() {
    for (const socket of this.sockets) socket.destroy();
    this.sockets.clear(); this.commands.clear();
    if (this.server?.listening) await new Promise<void>(resolve => this.server?.close(() => resolve()));
    this.server = undefined;
    if (this.directory) await rm(this.directory, { recursive: true, force: true });
    this.directory = undefined; this.path = "";
  }
}
