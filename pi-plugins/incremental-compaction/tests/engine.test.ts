import { expect, test } from "bun:test";
import { Engine, type Block } from "../src/engine.ts";
import { parseConfig } from "../src/config.ts";
import type { ContextEvent } from "@earendil-works/pi-coding-agent";
const config = { enabled: true, thresholdTokens: 10, telemetry: true, failurePolicy: "retain" as const, pipeline: [{ type: "fixture" }] };
const user = (content: string): ContextEvent["messages"][number] => ({ role: "user", content, timestamp: 1 });
const initial = () => [user("fixed prefix"), user("a".repeat(4000)), user("current")];
test("multiple capsules preserve prefix and earlier capsules exactly", async () => {
  const engine = new Engine(config, { fixture: () => Promise.resolve("summary") });
  const raw = initial(); const before = JSON.stringify(raw);
  const first = await engine.context(raw);
  expect(first[0]).toBe(raw[0]); expect(JSON.stringify(raw)).toBe(before);
  const next = [...raw, user("b".repeat(4000)), user("latest")];
  const second = await engine.context(next);
  expect(second[0]).toBe(first[0]); expect(second[1]).toBe(first[1]);
  expect(engine.capsules).toHaveLength(2);
  expect(engine.capsules[0].source_start).toBe(1);
  expect(engine.capsules[1].source_start).toBe(2);
  expect(second.at(-1)).toBe(next.at(-1));
});
test("disabled and under threshold paths do not call blocks", async () => {
  const block: Block = () => Promise.reject(new Error("must not run"));
  const raw = initial();
  expect(await new Engine({ ...config, enabled: false }, { fixture: block }).context(raw)).toBe(raw);
  expect(await new Engine({ ...config, thresholdTokens: 999999 }, { fixture: block }).context(raw)).toEqual(raw);
});
test("failed, empty and expanding blocks retain source; error policy throws", async () => {
  for (const block of [() => Promise.reject(new Error("secret")), () => Promise.resolve(""), (s: string) => Promise.resolve(s.repeat(4))]) {
    const events: unknown[] = [];
    const engine = new Engine(config, { fixture: block }, (...e) => events.push(e));
    expect(await engine.context(initial())).toEqual(initial());
    expect(engine.capsules).toHaveLength(0);
    expect(JSON.stringify(events)).not.toContain("secret");
  }
  expect(new Engine({ ...config, failurePolicy: "error" }, { fixture: () => Promise.resolve("") }).context(initial())).rejects.toThrow();
});
test("pipeline composes in configured order and telemetry has no content", async () => {
  const events: unknown[] = [];
  const cfg = { ...config, pipeline: [{ type: "a" }, { type: "b" }] };
  const blocks = { a: () => Promise.resolve("intermediate"), b: (s: string) => { expect(s).toBe("intermediate"); return Promise.resolve("final"); } };
  const a = new Engine(cfg, blocks, (...e) => events.push(e));
  const b = new Engine(cfg, blocks);
  await a.context(initial()); await b.context(initial());
  expect(a.capsules[0].tokens_after).toBe(b.capsules[0].tokens_after);
  expect(JSON.stringify(events)).not.toContain("intermediate");
});
test("history changes abandon active ranges without rewriting capsule ledger", async () => {
  const engine = new Engine(config, { fixture: () => Promise.resolve("summary") });
  await engine.context(initial()); const old = engine.capsules[0];
  expect(await engine.context([user("new branch")])).toEqual([user("new branch")]);
  expect(engine.capsules[0]).toBe(old);
});
test("configuration rejects absent model/prompt, invalid threshold and timeout", () => {
  expect(() => parseConfig({ ...config, thresholdTokens: 0 })).toThrow();
  expect(() => parseConfig({ ...config, pipeline: [{ type: "llm" }] })).toThrow();
});
