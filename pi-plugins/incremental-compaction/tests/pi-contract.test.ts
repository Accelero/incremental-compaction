import { expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createEventBus, DefaultResourceLoader, ExtensionRunner, SessionManager, SettingsManager } from "@earendil-works/pi-coding-agent";
test("pinned vanilla Pi loads standalone extension and disabled context remains unchanged", async () => {
  const cwd = mkdtempSync(join(tmpdir(), "incremental-contract-"));
  try {
    const loader = new DefaultResourceLoader({ cwd, agentDir: join(cwd, "agent"), eventBus: createEventBus(), settingsManager: SettingsManager.inMemory(), noExtensions: true, noSkills: true, noThemes: true, noPromptTemplates: true, noContextFiles: true, additionalExtensionPaths: [resolve(import.meta.dir, "../index.ts")] });
    await loader.reload();
    const loaded = loader.getExtensions(); expect(loaded.errors).toEqual([]); expect(loaded.extensions).toHaveLength(1);
    const runner = new ExtensionRunner(loaded.extensions, loaded.runtime, cwd, SessionManager.inMemory(cwd), {} as never);
    const errors: unknown[] = []; runner.onError(e => errors.push(e));
    await runner.emit({ type: "session_start", reason: "startup" });
    const messages = [{ role: "user" as const, content: "hello", timestamp: 1 }];
    expect(await runner.emitContext(messages)).toEqual(messages);
    await runner.emit({ type: "session_shutdown", reason: "quit" });
    expect(errors).toEqual([]); loaded.runtime.invalidate();
  } finally { rmSync(cwd, { recursive: true, force: true }); }
});
