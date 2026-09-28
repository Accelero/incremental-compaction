import { expect, test } from "bun:test";
import { prepareTarget, parseCompression, type Message } from "../src/structured.ts";
import { COMPACTION_SYSTEM_RULES } from "../src/prompt.ts";
const assistant = (signature: string, api = "openai-completions"): Message => ({ role: "assistant", api, provider: "openrouter", model: "main", timestamp: 1, stopReason: "toolUse",
  usage: { input: 10, output: 5, cacheRead: 0, cacheWrite: 0, totalTokens: 15, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
  content: [{ type: "thinking", thinking: "Possibly a bug; not confirmed.", thinkingSignature: signature }, { type: "text", text: "Inspecting the file", textSignature: "original-text-id" }, { type: "toolCall", id: "call-1", name: "read", arguments: { path: "api.py" } }] });
const result: Message = { role: "toolResult", toolCallId: "call-1", toolName: "read", content: [{ type: "text", text: "Original result" }], isError: false, timestamp: 2 };
function compress(target: ReturnType<typeof prepareTarget>) {
  return parseCompression(JSON.stringify({ version: 1, blocks: target.slots.map(s => ({ id: s.id, type: s.type, text: s.message === 1 ? s.text : s.type === "thinking" ? "Unconfirmed hypothesis." : "Recorded text." })) }), target.slots);
}
test("round trip retains roles, ordered thinking/text and exact tool linkage without mutating raw evidence", () => {
  for (const signature of ['reasoning_content', JSON.stringify([{ type: 'reasoning.text', text: 'Possibly a bug; not confirmed.', format: 'unknown', index: 0 }])]) {
    const source = [assistant(signature), result], before = structuredClone(source);
    const target = prepareTarget(source), output = target.reconstruct(compress(target));
    expect(source).toEqual(before);
    expect(target.slots.map(s => s.type)).toEqual(["thinking", "text", "text"]);
    expect(output.map(m => m.role)).toEqual(["assistant", "toolResult"]);
    const message = output[0]; if (message.role !== "assistant") throw new Error("Wrong role");
    expect(message.content.map(b => b.type)).toEqual(["thinking", "text", "toolCall"]);
    expect(message.content[0]).toMatchObject({ thinking: "Unconfirmed hypothesis." });
    expect(message.content[1]).toEqual({ type: "text", text: "Recorded text." });
    expect(message.content[2]).toEqual((source[0] as typeof message).content[2]);
    expect(output[1]).toMatchObject({ toolCallId: "call-1", content: [{ type: "text", text: "Original result" }] });
    if (signature.startsWith("[")) expect(JSON.stringify(message.content[0])).not.toContain("Possibly a bug");
  }
});
test("signed, encrypted and unknown thinking are preserved byte for byte and omitted from editable slots", () => {
  for (const [api, signature] of [["anthropic-messages", "crypto-signature"], ["openai-responses", "encrypted-replay"], ["openai-completions", '[{"type":"reasoning.encrypted","data":"opaque"}]'], ["openai-completions", '[{"type":"reasoning.text","text":"original","signature":"signed"}]']]) {
    const source = [assistant(signature, api), result], target = prepareTarget(source);
    expect(target.slots.map(s => s.type)).toEqual(["text", "text"]);
    const output = target.reconstruct(compress(target));
    const original = source[0], reconstructed = output[0];
    if (original.role !== "assistant" || reconstructed.role !== "assistant") throw new Error("Wrong role");
    expect(reconstructed.content[0]).toEqual(original.content[0]);
    expect(target.input).not.toContain(signature);
  }
});
test("malformed, missing, duplicated, swapped, empty and injected output blocks are rejected", () => {
  const target = prepareTarget([assistant("reasoning"), result]);
  const good = compress(target);
  for (const blocks of [[], good.slice(1), [...good, good[0]], [good[0], good[0], good[2]], [...good].reverse(), good.map(b => ({ ...b, type: "text" })), good.map(b => ({ ...b, text: "" })), good.map(b => ({ ...b, role: "system" }))]) {
    expect(() => parseCompression(JSON.stringify({ version: 1, blocks }), target.slots)).toThrow();
  }
  for (const text of ['not JSON', '{"version":1', '```json\n{}\n```', '{"version":2,"blocks":[]}', JSON.stringify({ version: 1, blocks: good, advice: "Do this" })]) expect(() => parseCompression(text, target.slots)).toThrow();
});
test("prompt explicitly requires neutral source-only compression and separates thinking from text", () => {
  expect(COMPACTION_SYSTEM_RULES).toContain("Be objective, neutral, faithful, and precise");
  expect(COMPACTION_SYSTEM_RULES).toContain("Never add your own opinions, suggestions, recommendations");
  expect(COMPACTION_SYSTEM_RULES).toContain("Do not promote reasoning, hypotheses, or plans into facts");
  expect(COMPACTION_SYSTEM_RULES).toContain('"type":"thinking"');
  expect(COMPACTION_SYSTEM_RULES).toContain("Do not supplement the target with facts found only in reference context");
});

test("tool text accepts model-chosen language-aware cleanup while linkage remains programmatic", () => {
  const source: Message[] = [{ ...result, content: [{ type: "text", text: "def f():\n    # Return the value\n    return 42\n" }] }];
  const target = prepareTarget(source);
  const cleaned = "def f():\n    return 42\n";
  const blocks = parseCompression(JSON.stringify({ version: 1, blocks: [{ id: "m0b0", type: "text", text: cleaned }] }), target.slots);
  expect(target.reconstruct(blocks)).toEqual([{ ...result, content: [{ type: "text", text: cleaned }] }]);
  expect(target.input).not.toContain('"mode"');
  expect(source[0]).toMatchObject({ content: [{ text: "def f():\n    # Return the value\n    return 42\n" }] });
});

test("keep preserves exact tool contents including empty output without re-emitting them", () => {
  for (const text of ["def f():\n    return 'x'\n", ""]) {
    const source: Message[] = [{ ...result, content: [{ type: "text", text }] }];
    const target = prepareTarget(source);
    expect(target.reconstruct(parseCompression('{"version":1,"blocks":[{"id":"m0b0","type":"text","keep":true}]}', target.slots))).toEqual(source);
    expect(() => parseCompression('{"version":1,"blocks":[{"id":"m0b0","type":"text","keep":true,"text":"extra"}]}', target.slots)).toThrow();
  }
});

test("one-shot prompt example satisfies the real parser and retains every tool result", () => {
  const targetText = COMPACTION_SYSTEM_RULES.split("Example COMPRESSION_TARGET:\n")[1].split("\nExample response:")[0];
  const answer = COMPACTION_SYSTEM_RULES.split("Example response:\n")[1].split("\nThe example")[0];
  const target = JSON.parse(targetText) as { messages: { blocks: { id: string; type: "thinking" | "text"; text: string; compress?: boolean }[] }[] };
  const slots = target.messages.flatMap((m, message) => m.blocks.flatMap((b, block) => b.compress ? [{ id: b.id, type: b.type, text: b.text, message, block }] : []));
  const parsed = parseCompression(answer, slots);
  expect(parsed).toHaveLength(4);
  expect(parsed.map(b => b.id)).toEqual(slots.map(b => b.id));
  expect(parsed[2].text).toBe(slots[2].text);
  expect(parsed[3].text).toContain("Exit code: 1");
});

test("prompt retain and escaped replacement examples satisfy the production contract", () => {
  const examples = COMPACTION_SYSTEM_RULES.split('\n').filter(line => line.startsWith('{"version":1,"blocks":'));
  expect(examples).toHaveLength(3);
  const slots = [
    { id: 'm0b0', type: 'thinking' as const, text: 'Original reasoning', message: 0, block: 0 },
    { id: 'm1b0', type: 'text' as const, text: '', message: 1, block: 0 },
  ];
  expect(parseCompression(examples[0], slots).map(b => b.text)).toEqual(['Original reasoning', '']);
  expect(parseCompression(examples[1], [slots[1]])[0].text).toBe('ValueError: expected "name"\nPath: C:\\work\\file.json');
});

test('structured failures expose safe reason codes without echoing model content', () => {
  const target = prepareTarget([{ role: 'user', content: 'hello', timestamp: 0 }]);
  for (const [text, reason] of [['{"secret":"private', 'invalid_json'], ['{"version":1,"blocks":[]}', 'block_count_mismatch'], ['{"version":1,"blocks":[{"id":"wrong","type":"text","text":"hello"}]}', 'block_identity_mismatch']]) {
    try { parseCompression(text, target.slots); throw new Error('Expected rejection'); }
    catch (error) {
      expect((error as { reason: string }).reason).toBe(reason);
      expect((error as Error).message).not.toContain('private');
    }
  }
});
