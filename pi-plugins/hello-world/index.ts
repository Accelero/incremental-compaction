import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";

const GREETING = "Hello from the incremental-compaction extension!";

export default function helloWorld(pi: ExtensionAPI) {
  pi.on("session_start", (_event, ctx) => {
    if (ctx.hasUI) {
      ctx.ui.notify(GREETING, "info");
    }
  });

  pi.registerCommand("hello-world", {
    description: "Show the incremental-compaction extension greeting",
    handler: (_args, ctx) => {
      if (ctx.hasUI) {
        ctx.ui.notify(GREETING, "info");
      }
      return Promise.resolve();
    },
  });
}
