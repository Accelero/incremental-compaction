import { expect, test } from "bun:test";
import { createConnection, createServer } from "node:net";
import { access, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { FeedbackChannel } from "../src/channel.ts";
import { defaults, parseConfig } from "../src/config.ts";
import { FeedbackSchema, metadataOnly, parseFeedback } from "../src/protocol.ts";
import { feedbackLines } from "../src/presentation.ts";
import { sanitize } from "../src/privacy.ts";
import { feedback, cli } from "./fixtures.ts";
import type { Feedback } from "../src/protocol.ts";

async function frames(path: string, parts: string[], count: number): Promise<{ accepted: boolean; reason?: string }[]> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path); let text = "";
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("No socket acknowledgement")); }, 1000);
    socket.on("error", reject);
    socket.on("connect", () => { for (const part of parts) socket.write(part); });
    socket.on("data", data => {
      text += data.toString();
      const lines = text.split("\n").filter(Boolean);
      if (lines.length >= count) { clearTimeout(timer); socket.destroy(); resolve(lines.map(line => JSON.parse(line) as { accepted: boolean; reason?: string })); }
    });
  });
}
test("JSON schema, semantic validation, safe presentation and redaction", () => {
  expect(FeedbackSchema.type).toBe("object");
  expect(parseConfig({ enabled: false }).enabled).toBe(false);
  expect(parseConfig({}).implementation).toBe("pi_builtin");
  expect(parseConfig({}).mode).toBe("bash_only");
  expect(parseConfig({ mode: "edit_only" }).mode).toBe("edit_only");
  expect(() => parseConfig({ mode: "unknown" })).toThrow();
  for (const config of [{ enabled: "yes" }, { maxFrameBytes: 0 }, { maxImageBytes: 0 }, { maxImageBytes: 67108865 }, { implementation: "unknown" }, { extra: true }]) expect(() => parseConfig(config)).toThrow();
  const event = feedback("command"); expect(parseFeedback(event)).toEqual(event);
  for (const wrong of [{ ...event, version: 2 }, { ...event, unknown: true }, { ...event, timestamp: "invalid" }, { ...event, phase: "completed" },
    { ...event, presentation: { ...event.presentation, summary: "\u001b[31m" } }, { ...event, input: { ...event.input, files: [{ path: "x", lines: { start: 9, end: 1 } }] } }]) expect(() => parseFeedback(wrong)).toThrow();
  const done = feedback("command", { phase: "completed", result: { status: "success", exit_code: 0, duration_ms: 5, summary: "fixture", files: [{ path: "x", action: "update", additions: 1, deletions: 1 }] },
    content: { diffs: [{ path: "x", format: "unified", text: "-old\n+new", truncated: false }] } });
  expect(feedbackLines([parseFeedback(done)], true).join("\n")).toContain("-old\n+new");
  expect(feedbackLines([done], false).join("\n")).not.toContain("-old");
  expect(JSON.stringify(metadataOnly(done))).not.toContain("-old");
  expect(sanitize({ summary: "private-value Bearer abc", path: "https://user:pass@example.org" }, ["private-value"])).toEqual({ summary: "[REDACTED] Bearer [REDACTED]", path: "https://[REDACTED]@example.org" });
});
test("socket framing, lifecycle, deduplication, correlation, transition limits and private cleanup", async () => {
  const received: Feedback[] = [], codes: string[] = [];
  const channel = new FeedbackChannel({ ...defaults, maxFrameBytes: 4096 }, code => codes.push(code));
  await channel.start(); const path = channel.path;
  try {
    expect((await stat(path)).mode & 0o777).toBe(0o600);
    const command = channel.openCommand(event => received.push(event), "shell");
    const start = feedback(command), line = JSON.stringify(start) + "\n";
    const done = { ...start, event_id: "terminal", phase: "completed", sequence: 2, result: { status: "success", exit_code: 0, duration_ms: 1, summary: "fixture" } };
    const responses = await frames(path, [line.slice(0, 50), line.slice(50) + line + JSON.stringify(done) + "\n"], 3);
    expect(responses.every(r => r.accepted)).toBe(true); expect(received).toHaveLength(2);
    expect((await frames(path, [JSON.stringify({ ...start, event_id: "late", sequence: 3 }) + "\n"], 1))[0].reason).toBe("invalid_transition");
    expect((await frames(path, [JSON.stringify(feedback("stale")) + "\n"], 1))[0].reason).toBe("stale_command");
    expect((await frames(path, ['{"version":2}\n'], 1))[0].accepted).toBe(false);
    expect(channel.finishCommand(command)).toEqual([]);
    const unfinished = channel.openCommand(e => received.push(e));
    const event = feedback(unfinished);
    await frames(path, [JSON.stringify(event) + "\n"], 1);
    expect(channel.finishCommand(unfinished)).toEqual([event.operation_id]);
    expect(codes).toContain("invalid_schema");
    await new Promise<void>(resolve => { const socket = createConnection(path); socket.on("error", () => {}); socket.on("connect", () => socket.write("x".repeat(5000))); socket.on("close", resolve); });
    expect(codes).toContain("frame_limit");
  } finally { await channel.close(); }
  expect(await access(path).then(() => true, () => false)).toBe(false);
});
test("bundled CLIs emit synthetic read/diff fixtures and real stub failures without modifying files", async () => {
  const dir = await mkdtemp("/tmp/file-tools-cli-"); const channel = new FeedbackChannel(defaults), received: Feedback[] = [];
  await channel.start();
  const command = channel.openCommand(event => received.push(event));
  const env = { PATH: process.env.PATH, PI_FILE_TOOLS_SOCKET: channel.path, PI_FILE_TOOLS_COMMAND_ID: command, PI_FILE_TOOLS_IMPLEMENTATION: "stub" };
  try {
    await writeFile(join(dir, "file.txt"), "original\n");
    const results = await Promise.all([cli("read", ["--feedback-test", "file.txt"], env, dir), cli("edit", ["--feedback-test", "file.txt"], env, dir), cli("edit", ["file.txt"], env, dir)]);
    expect(results.map(r => r.code)).toEqual([0, 0, 1]);
    expect(results[0].stderr).toBe(""); expect(results[1].stdout).toContain('"files_changed":false');
    expect(results[2].stdout).toBe(""); expect(results[2].stderr).toContain("not_implemented");
    expect(received).toHaveLength(8); expect(received.filter(e => e.result)).toHaveLength(3);
    expect(received.find(e => e.operation === "edit" && e.content)?.content?.diffs?.[0].text).toContain("+new synthetic value");
    expect(await readFile(join(dir, "file.txt"), "utf8")).toBe("original\n");
    expect(channel.finishCommand(command)).toEqual([]);
  } finally { await channel.close(); await rm(dir, { recursive: true, force: true }); }
});
test("standalone and disconnected feedback never changes command streams or exit codes", async () => {
  const standalone = await cli("edit", ["file.txt"], { PATH: process.env.PATH });
  for (const socket of [undefined, "/tmp/nonexistent-pi-feedback.sock", "/root/no-access/feedback.sock"]) {
    expect(await cli("edit", ["file.txt"], { PATH: process.env.PATH, PI_FILE_TOOLS_SOCKET: socket, PI_FILE_TOOLS_COMMAND_ID: "command" })).toEqual(standalone);
  }
  const dir = await mkdtemp("/tmp/file-tools-disconnect-");
  for (const disconnect of [true, false]) {
    const server = createServer(socket => { socket.on("error", () => {}); if (disconnect) socket.destroy(); else socket.resume(); });
    const path = join(dir, `${disconnect}.sock`);
    await new Promise<void>(resolve => server.listen(path, resolve));
    try { expect(await cli("edit", ["file.txt"], { PATH: process.env.PATH, PI_FILE_TOOLS_SOCKET: path, PI_FILE_TOOLS_COMMAND_ID: "command", PI_FILE_TOOLS_FEEDBACK_TIMEOUT_MS: "10" })).toEqual(standalone); }
    finally { await new Promise<void>(resolve => server.close(() => resolve())); }
  }
  await rm(dir, { recursive: true, force: true });
  expect((await cli("read", ["--help"], { PATH: process.env.PATH })).code).toBe(0);
});

test("forwarded Unix stream path preserves JSON feedback and acknowledgements", async () => {
  const channel = new FeedbackChannel(defaults), received: Feedback[] = [];
  await channel.start();
  const dir = await mkdtemp("/tmp/file-tools-forward-");
  const path = join(dir, "forwarded.sock"), command = channel.openCommand(event => received.push(event));
  const relay = createServer(incoming => {
    const target = createConnection(channel.path);
    incoming.on("error", () => target.destroy()); target.on("error", () => incoming.destroy());
    incoming.on("close", () => target.destroy()); target.on("close", () => incoming.destroy());
    incoming.pipe(target); target.pipe(incoming);
  });
  await new Promise<void>(resolve => relay.listen(path, resolve));
  try {
    const result = await cli("edit", ["--feedback-test", "remote.txt"], { PATH: process.env.PATH, PI_FILE_TOOLS_SOCKET: path, PI_FILE_TOOLS_COMMAND_ID: command });
    expect(result.code).toBe(0); expect(result.stderr).toBe("");
    expect(received.map(event => event.phase)).toEqual(["started", "updated", "completed"]);
    expect(received.every(event => event.command_id === command)).toBe(true);
    expect(channel.finishCommand(command)).toEqual([]);
  } finally { await new Promise<void>(resolve => relay.close(() => resolve())); await channel.close(); await rm(dir, { recursive: true, force: true }); }
});

test("operation and event caps reject excess work and terminal-only delivery stays valid", async () => {
  const channel = new FeedbackChannel({ ...defaults, maxOperationsPerCommand: 1, maxEventsPerCommand: 2 });
  await channel.start();
  try {
    const command = channel.openCommand(() => {}), start = feedback(command);
    expect((await frames(channel.path, [JSON.stringify(start) + "\n"], 1))[0].accepted).toBe(true);
    expect((await frames(channel.path, [JSON.stringify(feedback(command)) + "\n"], 1))[0].reason).toBe("operation_limit");
    const done = { ...start, event_id: "done", phase: "completed", sequence: 2, result: { status: "success", exit_code: 0, duration_ms: 1, summary: "synthetic" } };
    expect((await frames(channel.path, [JSON.stringify(done) + "\n"], 1))[0].accepted).toBe(true);
    expect((await frames(channel.path, [JSON.stringify(feedback(command)) + "\n"], 1))[0].reason).toBe("event_limit");
    channel.finishCommand(command);
    const next = channel.openCommand(() => {});
    expect((await frames(channel.path, [JSON.stringify({ ...done, command_id: next }) + "\n"], 1))[0].accepted).toBe(true);
    expect(channel.finishCommand(next)).toEqual([]);
  } finally { await channel.close(); }
});
