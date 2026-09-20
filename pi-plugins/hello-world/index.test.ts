import { expect, test } from "bun:test";

import extension from "./index.ts";

test("registers a startup greeting and hello-world command", async () => {
  const handlers = new Map<string, (event: unknown, ctx: unknown) => unknown>();
  const commands = new Map<string, { handler: (args: string, ctx: unknown) => unknown }>();

  const pi = {
    on(event: string, handler: (event: unknown, ctx: unknown) => unknown) {
      handlers.set(event, handler);
    },
    registerCommand(name: string, command: { handler: (args: string, ctx: unknown) => unknown }) {
      commands.set(name, command);
    },
  };

  extension(pi as never);

  expect(handlers.has("session_start")).toBe(true);
  expect(commands.has("hello-world")).toBe(true);

  const notifications: string[] = [];
  const ctx = {
    hasUI: true,
    ui: {
      notify(message: string) {
        notifications.push(message);
      },
    },
  };

  await handlers.get("session_start")?.({}, ctx);
  await commands.get("hello-world")?.handler("", ctx);

  expect(notifications).toEqual([
    "Hello from the incremental-compaction extension!",
    "Hello from the incremental-compaction extension!",
  ]);
});
