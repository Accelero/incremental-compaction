import { randomUUID } from "node:crypto";
import type { Feedback } from "../src/protocol.ts";
export function feedback(commandId: string, overrides: Partial<Feedback> = {}): Feedback {
  return { version: 1, event_id: randomUUID(), command_id: commandId, operation_id: randomUUID(), sequence: 1, timestamp: new Date().toISOString(),
    tool: "pi-file-edit", operation: "edit", phase: "started", implementation: "fixture", implementation_version: "0.1.0", synthetic: true,
    presentation: { kind: "edit", label: "Edit", summary: "Edit fixture.txt" }, input: { cwd: "/workspace", files: [{ path: "fixture.txt" }] }, ...overrides };
}
export async function cli(operation: string, args: string[], env: NodeJS.ProcessEnv, cwd?: string) {
  const path = `${import.meta.dir}/../bin/pi-file-${operation}`;
  const child = Bun.spawn([path, ...args], { env, cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe" });
  const timer = setTimeout(() => child.kill(), 3000);
  try {
    const [code, stdout, stderr] = await Promise.all([child.exited, new Response(child.stdout).arrayBuffer().then(bytes => Buffer.from(bytes).toString('utf8')), new Response(child.stderr).text()]);
    return { code, stdout, stderr };
  } finally { clearTimeout(timer); }
}
