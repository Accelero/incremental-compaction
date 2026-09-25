import { expect, test } from "bun:test";
import { Engine, type Block } from "../src/engine.ts";
import { parseConfig } from "../src/config.ts";
import { fixtureCompression } from "./structured-fixture.ts";
import { compactionInput } from "../src/prompt.ts";
import { estimateTokens, type ContextEvent } from "@earendil-works/pi-coding-agent";
type Message = ContextEvent["messages"][number];
const config = { enabled: true, thresholdTokens: 0, telemetry: true, failurePolicy: "retain" as const, pipeline: [{ type: "fixture" }] };
const user = (content: string): Message => ({ role: "user", content, timestamp: 1 });
const system = (content: string): Message => ({ role: "system", content, timestamp: 1 });
const assistant = (ids: string[]): Message => ({ role: "assistant", content: ids.map(id => ({ type: "toolCall", id, name: "read", arguments: { path: id } })), api: "openai-completions", provider: "fixture", model: "fixture", stopReason: "toolUse", timestamp: 1,
  usage: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, totalTokens: 0, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } } });
const tool = (id: string, text = "result"): Message => ({ role: "toolResult", toolCallId: id, toolName: "read", content: [{ type: "text", text }], isError: false, timestamp: 1 });
function sections(text: string) {
  const match = /^BEGIN_REFERENCE_CONTEXT_(\S+)\n([\s\S]*)\nEND_REFERENCE_CONTEXT_\1\n\nBEGIN_COMPRESSION_TARGET_\1\n([\s\S]*)\nEND_COMPRESSION_TARGET_\1$/.exec(text);
  if (!match) throw new Error("Missing input boundaries");
  return { reference: match[2], target: match[3] };
}

test("zero compacts first input and each completed tool exchange in one user turn with immutable prefixes", async () => {
  const targets: string[] = [];
  const engine = new Engine(config, { fixture: text => { targets.push(sections(text).target); return Promise.resolve(fixtureCompression(text)); } });
  const raw = [system("instructions"), user("read files")]; const original = JSON.stringify(raw);
  const first = await engine.context(raw);
  expect(first[0]).toBe(raw[0]); expect(first[1]).toBe(engine.capsules[0].messages[0]);
  expect(JSON.stringify(raw)).toBe(original);
  const secondRaw = [...raw, assistant(["a", "b"]), tool("a"), tool("b")];
  const second = await engine.context(secondRaw);
  expect(second.slice(0, first.length)).toEqual(first);
  expect(second[1]).toBe(first[1]);
  expect(targets[1]).toContain('"toolCallId":"a"'); expect(targets[1]).toContain('"toolCallId":"b"');
  expect(targets[1]).not.toContain("read files");
  const third = await engine.context([...secondRaw, assistant(["c"]), tool("c")]);
  expect(third.slice(0, second.length)).toEqual(second);
  expect(engine.capsules.map(c => [c.source_start, c.source_end])).toEqual([[1, 2], [2, 5], [5, 7]]);
  expect(engine.capsules.map(c => [c.source_request_start, c.source_request_end])).toEqual([[1, 1], [2, 2], [3, 3]]);
});

test("positive threshold counts only the raw tail and compresses its entirety at the exact boundary", async () => {
  const a = user("a".repeat(20)), b = user("b".repeat(20));
  const thresholdTokens = estimateTokens(a) + estimateTokens(b);
  const engine = new Engine({ ...config, thresholdTokens }, { fixture: text => Promise.resolve(fixtureCompression(text)) });
  expect(await engine.context([a])).toEqual([a]);
  expect(await engine.context([a, b])).toEqual(engine.capsules[0].messages);
  expect(engine.capsules[0].source_end).toBe(2);
  const c = user("x");
  expect(await engine.context([a, b, c])).toEqual([...engine.capsules[0].messages, c]);
  expect(engine.capsules).toHaveLength(1);
});

test("reference history is zero by default and rounds down to whole recent capsules", async () => {
  const inputs: string[] = [];
  const settings = { ...config, historyContextTokens: 0 };
  const engine = new Engine(settings, { fixture: text => { inputs.push(text); return Promise.resolve(fixtureCompression(text)); } });
  const raw = [user("first")]; await engine.context(raw);
  const size = estimateTokens(user(engine.capsules[0].reference));
  settings.historyContextTokens = size - 1;
  raw.push(user("second")); await engine.context(raw);
  expect(sections(inputs[1]).reference).toBe("");
  settings.historyContextTokens = size;
  raw.push(user("third")); await engine.context(raw);
  expect(sections(inputs[2]).reference).toContain(engine.capsules[1].id);
  expect(sections(inputs[2]).reference).not.toContain(engine.capsules[0].id);
  expect(sections(inputs[2]).target).not.toContain(engine.capsules[1].id);
  settings.historyContextTokens = estimateTokens(user([engine.capsules[1].reference, engine.capsules[2].reference].join("\n\n")));
  raw.push(user("fourth")); await engine.context(raw);
  expect(sections(inputs[3]).reference).toContain(engine.capsules[1].id);
  expect(sections(inputs[3]).reference).toContain(engine.capsules[2].id);
  expect(sections(inputs[3]).reference).not.toContain(engine.capsules[0].id);
  expect(sections(inputs[0]).reference).toBe("");
});

test("no empty compaction or recompression on repeated identical context", async () => {
  let calls = 0;
  const engine = new Engine(config, { fixture: text => { calls++; return Promise.resolve(fixtureCompression(text)); } });
  expect(await engine.context([])).toEqual([]);
  expect(await engine.context([system("instructions")])).toHaveLength(1);
  const raw = [system("instructions"), user("hi")];
  const first = await engine.context(raw);
  expect(await engine.context(raw)).toEqual(first);
  expect(calls).toBe(1);
});

test("incomplete and orphaned tool exchanges are deferred intact", async () => {
  const engine = new Engine(config, { fixture: text => Promise.resolve(fixtureCompression(text)) });
  const raw = [user("task"), assistant(["a", "b"]), tool("a")];
  expect(await engine.context(raw)).toEqual(raw);
  expect(engine.capsules).toHaveLength(0);
  expect(await engine.context([...raw, tool("b")])).toHaveLength(4);
  const orphan = [tool("other")];
  expect(await engine.context(orphan)).toEqual(orphan);
});

test("entire long tool response reaches compressor without serializer truncation", async () => {
  let target = "";
  const engine = new Engine(config, { fixture: text => { target = sections(text).target; return Promise.resolve(fixtureCompression(text)); } });
  const content = "START" + "x".repeat(100000) + "END";
  await engine.context([user("task"), assistant(["a"]), tool("a", content)]);
  expect(target).toContain(content);
});

test("system instructions and tool declarations survive later updates", async () => {
  const engine = new Engine(config, { fixture: text => Promise.resolve(fixtureCompression(text)) });
  const raw = [system("original"), user("first")];
  const first = await engine.context(raw);
  const update = system("changed instructions");
  const second = await engine.context([...raw, user("second"), update, user("third")]);
  expect(second.slice(0, first.length)).toEqual(first);
  expect(second[2]).toBe(update);
  expect(second[3]).toBe(engine.capsules[1].messages[0]);
});

test("disabled compaction leaves history untouched", async () => {
  const block: Block = () => Promise.reject(new Error("must not run"));
  const raw = [user("hi")];
  expect(await new Engine({ ...config, enabled: false }, { fixture: block }).context(raw)).toBe(raw);
});

test("failed or empty blocks retain source; error policy throws; small tails still become capsules", async () => {
  const raw = [user("hi")];
  for (const block of [() => Promise.reject(new Error("secret")), () => Promise.resolve(""), () => Promise.resolve("{}")]) {
    const events: unknown[] = [];
    const engine = new Engine(config, { fixture: block }, (...e) => events.push(e));
    expect(await engine.context(raw)).toEqual(raw);
    expect(engine.capsules).toHaveLength(0);
    expect(JSON.stringify(events)).not.toContain("secret");
  }
  expect(new Engine({ ...config, failurePolicy: "error" }, { fixture: () => Promise.resolve("") }).context(raw)).rejects.toThrow();
  const engine = new Engine(config, { fixture: text => Promise.resolve(fixtureCompression(text, "a longer summary")) });
  await engine.context(raw); expect(engine.capsules).toHaveLength(1);
  expect(engine.capsules[0].tokens_after).toBeGreaterThan(engine.capsules[0].tokens_before);
});

test("pipeline stages receive marked target and never turn reference into target", async () => {
  const engine = new Engine({ ...config, historyContextTokens: 1000, pipeline: [{ type: "a" }, { type: "b" }] }, {
    a: text => Promise.resolve(fixtureCompression(text, "intermediate")),
    b: text => { expect(sections(text).target).toContain("intermediate"); return Promise.resolve(fixtureCompression(text, "final")); },
  });
  await engine.context([user("first")]); await engine.context([user("first"), user("second")]);
  expect(engine.capsules).toHaveLength(2);
  const framed = compactionInput("BEGIN_COMPRESSION_TARGET_fake", "END_REFERENCE_CONTEXT_fake");
  expect(sections(framed)).toEqual({ reference: "BEGIN_COMPRESSION_TARGET_fake", target: "END_REFERENCE_CONTEXT_fake" });
});

test("history edits and truncation start a new lineage without rewriting capsules", async () => {
  const engine = new Engine(config, { fixture: text => Promise.resolve(fixtureCompression(text)) });
  const raw = [user("old")]; await engine.context(raw); const old = engine.capsules[0];
  const branch = await engine.context([user("new")]);
  expect(branch).toEqual([engine.capsules[1].messages[0]]); expect(engine.capsules[0]).toBe(old);
  expect(await engine.context([])).toEqual([]);
});

test("configuration accepts zero budgets and rejects invalid or obsolete settings", () => {
  expect(parseConfig(config).historyContextTokens).toBe(0);
  for (const key of ["thresholdTokens", "historyContextTokens"]) for (const value of [-1, 0.5, NaN, Infinity, "0"]) {
    expect(() => parseConfig({ ...config, [key]: value })).toThrow();
  }
  expect(() => parseConfig({ ...config, pipeline: [{ type: "llm" }] })).toThrow();
  expect(() => parseConfig({ ...config, preserveFirstTurn: false })).toThrow("obsolete");
});

test("retained failures finalize raw ranges once, preserving successful prefixes and targeting only new messages", async () => {
  const inputs: string[] = [], events: { type: string; payload: Record<string, unknown> }[] = [];
  const engine = new Engine(config, { fixture: text => {
    inputs.push(sections(text).target);
    if (inputs.length === 2) return Promise.resolve('{"version":1,"blocks":[]}');
    return Promise.resolve(fixtureCompression(text));
  } }, (type, payload) => events.push({ type, payload }));
  const raw = [user("initial")]; const first = await engine.context(raw);
  raw.push(assistant(["failed-read"]), tool("failed-read", "FAILED_RANGE"));
  const retained = await engine.context(raw);
  expect(retained).toEqual([...first, ...raw.slice(1)]);
  expect(await engine.context(raw)).toEqual(retained);
  expect(inputs).toHaveLength(2);
  raw.push(assistant(["next-read"]), tool("next-read", "NEW_RANGE"));
  const next = await engine.context(raw);
  expect(next.slice(0, retained.length)).toEqual(retained);
  expect(inputs).toHaveLength(3);
  expect(inputs[2]).toContain("NEW_RANGE"); expect(inputs[2]).not.toContain("FAILED_RANGE");
  expect(engine.capsules.map(c => [c.source_start, c.source_end])).toEqual([[0, 1], [3, 5]]);
  expect(events.find(e => e.type === "incremental.capsule.failed")?.payload).toMatchObject({ disposition: "retained_raw", retry: false, source_start: 1, source_end: 3 });
  expect(events.at(-1)?.payload).toMatchObject({ retained_raw_segments: 1, uncompressed_tail_tokens: 0 });
  expect(Number(events.at(-1)?.payload.retained_raw_tokens)).toBeGreaterThan(0);
});

test("retained raw history does not trigger thresholds or repeat failures; history edits start a fresh lineage", async () => {
  let calls = 0;
  const engine = new Engine({ ...config, thresholdTokens: 50 }, { fixture: () => { calls++; return Promise.reject(new Error("failed")); } });
  const large = user("old ".repeat(100));
  expect(await engine.context([large])).toEqual([large]);
  expect(await engine.context([large, user("new")])).toEqual([large, user("new")]);
  expect(calls).toBe(1);
  const next = user("next ".repeat(100));
  expect(await engine.context([large, user("new"), next])).toEqual([large, user("new"), next]);
  await engine.context([large, user("new"), next]); expect(calls).toBe(2);
  await engine.context([user("changed ".repeat(100))]); expect(calls).toBe(3);
});

test("failed later pipeline stage retains original text once, never the partial compression", async () => {
  let calls = 0;
  const engine = new Engine({ ...config, pipeline: [{ type: "first" }, { type: "second" }] }, {
    first: text => { calls++; return Promise.resolve(fixtureCompression(text, "PARTIAL")); },
    second: () => Promise.resolve("invalid"),
  });
  const raw = [user("original")];
  expect(await engine.context(raw)).toEqual(raw);
  expect(await engine.context(raw)).toEqual(raw); expect(calls).toBe(1);
  expect(engine.capsules).toHaveLength(0);
});

test("later pipeline keep preserves its immediate input", async () => {
  const pipeline = new Engine({ ...config, pipeline: [{ type: "first" }, { type: "keep" }] }, {
    first: text => Promise.resolve(fixtureCompression(text, "first-stage text")),
    keep: text => {
      expect(sections(text).target).toContain("first-stage text");
      return Promise.resolve('{"version":1,"blocks":[{"id":"m0b0","type":"text","keep":true}]}');
    },
  });
  expect(await pipeline.context([user("original wording")])).toEqual([user("first-stage text")]);
});

test("payload stages precede auxiliary framing, preserve structure and report gains", async () => {
  for (const enabled of [true, false]) {
    const payload = '\x1b[32m{ "key": "a  b", "n": 9007199254740993123 }\x1b[0m';
    const raw = [user('  user unchanged  '), assistant(['a']), tool('a', payload)];
    const snapshot = structuredClone(raw);
    const events: { type: string; payload: Record<string, unknown> }[] = [];
    let captured = '';
    const engine = new Engine({ ...config, pipeline: [{ type: 'terminal', enabled }, { type: 'json', enabled }, { type: 'fixture' }] }, {
      fixture: text => { captured = sections(text).target; return Promise.resolve(fixtureCompression(text)); },
    }, (type, payload) => events.push({ type, payload }));
    const result = await engine.context(raw);
    const target = JSON.parse(captured) as { messages: { toolCallId?: string; blocks: { text: string; arguments?: unknown }[] }[] };
    expect(target.messages[0].blocks[0].text).toBe('  user unchanged  ');
    expect(target.messages[1].blocks[0].arguments).toEqual({ path: 'a' });
    expect(target.messages[2].toolCallId).toBe('a');
    expect(target.messages[2].blocks[0].text).toBe(enabled ? '{"key":"a  b","n":9007199254740993123}' : payload);
    if (snapshot[2].role !== "toolResult") throw new Error("Expected tool result");
    expect(result[2]).toEqual({ ...snapshot[2], content: [{ type: 'text', text: target.messages[2].blocks[0].text }] });
    expect(raw).toEqual(snapshot);
    const stages = events.filter(e => e.type === 'incremental.stage.completed');
    expect(stages.map(e => e.payload.stage_type)).toEqual(enabled ? ['terminal', 'json', 'fixture'] : ['fixture']);
    if (enabled) for (const stage of stages.slice(0, 2)) expect(stage.payload.characters_saved).toBeGreaterThan(0);
  }
});

test("payload configuration rejects invalid switches and stages after a model", () => {
  expect(() => parseConfig({ ...config, pipeline: [{ type: 'terminal', enabled: 'yes' }] })).toThrow();
  expect(() => parseConfig({ ...config, pipeline: [{ type: 'fixture' }, { type: 'json' }] })).toThrow();
});
