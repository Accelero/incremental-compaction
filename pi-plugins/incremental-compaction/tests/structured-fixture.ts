/** Deterministic compressor for contract tests; never used for real model calls. */
export function fixtureCompression(input: string, summary = "summary") {
  const match = /BEGIN_COMPRESSION_TARGET_(\S+)\n([\s\S]*)\nEND_COMPRESSION_TARGET_\1/.exec(input);
  if (!match) throw new Error("Missing target");
  const target = JSON.parse(match[2]) as { blocks?: { id: string; type: string; keep?: boolean }[]; messages?: { role: string; blocks: { id: string; type: string; compress?: boolean }[] }[] };
  const blocks = target.blocks ?? target.messages?.flatMap(m => m.blocks.filter(b => b.compress).map(b => ({ ...b, keep: m.role === "toolResult" }))) ?? [];
  return JSON.stringify({ version: 1, blocks: blocks.map(b => ({ id: b.id, type: b.type, ...(b.keep ? { keep: true } : { text: summary }) })) });
}
