import { convertToLlm, type ContextEvent } from "@earendil-works/pi-coding-agent";
import type { ThinkingContent } from "@earendil-works/pi-ai";
export type Message = ContextEvent["messages"][number];
type Replacement = { id: string; type: "text" | "thinking"; text: string };
type Slot = Replacement & { message: number; block: number };

// These signatures are field names/replay JSON, not cryptographic signatures.
function editableThinking(message: Message, block: ThinkingContent): boolean {
  if (message.role !== "assistant" || message.api !== "openai-completions" || block.redacted || !block.thinking.trim()) return false;
  const signature = block.thinkingSignature;
  if (["reasoning", "reasoning_content", "reasoning_text"].includes(signature ?? "")) return true;
  try {
    const details: unknown = JSON.parse(signature ?? "");
    if (!Array.isArray(details) || details.length !== 1) return false;
    const entry: unknown = details[0];
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) return false;
    const detail = entry as Record<string, unknown>;
    return detail.type === "reasoning.text" && typeof detail.text === "string" && Object.keys(detail).every(k => ["type", "text", "format", "index", "id"].includes(k));
  } catch { return false; }
}
function replaceThinking(block: ThinkingContent, text: string): ThinkingContent {
  const signature = block.thinkingSignature ?? "";
  if (signature.trimStart().startsWith("[")) {
    const details = JSON.parse(signature) as { text: string }[];
    details[0].text = text;
    return { ...block, thinking: text, thinkingSignature: JSON.stringify(details) };
  }
  return { ...block, thinking: text };
}

/** Fixed roles and block identities are owned by the plugin, never by the compressor. */
export function prepareTarget(source: Message[]) {
  const messages = structuredClone(convertToLlm(source));
  const slots: Slot[] = [];
  const view = messages.map((message, m) => {
    const blocks = typeof message.content === "string" ? [{ type: "text" as const, text: message.content }] : message.content;
    return { role: message.role, ...(message.role === "toolResult" ? { toolCallId: message.toolCallId, toolName: message.toolName, isError: message.isError } : {}), blocks: blocks.map((block, b) => {
      const editable = block.type === "text" || (block.type === "thinking" && editableThinking(message, block));
      const id = `m${m}b${b}`;
      if (editable && (block.type === "text" || block.type === "thinking")) {
        const text = block.type === "text" ? block.text : block.thinking;
        slots.push({ id, type: block.type, text, message: m, block: b });
        return { id, type: block.type, text, compress: true };
      }
      if (block.type === "toolCall") return { type: block.type, id: block.id, name: block.name, arguments: block.arguments, preserve: true };
      // Do not send opaque signatures or binary images to a text compressor.
      return { type: block.type, preserve: true, ...(block.type === "thinking" && !block.redacted ? { text: block.thinking } : {}) };
    }) };
  });
  return {
    input: JSON.stringify({ version: 1, messages: view }),
    slots,
    reconstruct(replacements: Replacement[]): Message[] {
      const output = structuredClone(messages);
      for (const [i, slot] of slots.entries()) {
        const message = output[slot.message];
        const text = replacements[i].text;
        if (typeof message.content === "string") message.content = text;
        else {
          const block = message.content[slot.block];
          if (block.type === "thinking") message.content[slot.block] = replaceThinking(block, text);
          else if (block.type === "text") message.content[slot.block] = { type: "text", text };
        }
      }
      return output;
    },
  };
}

export class CompressionFormatError extends Error {
  constructor(readonly reason: string, message: string) { super(message); }
}

/** Reject malformed/truncated output, missing/extra IDs, role injection and type swaps. */
export function parseCompression(text: string, slots: readonly Slot[]): Replacement[] {
  let value: unknown;
  try { value = JSON.parse(text) as unknown; }
  catch { throw new CompressionFormatError("invalid_json", "Invalid structured compression JSON"); }
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new CompressionFormatError("invalid_schema", "Invalid structured compression");
  const object = value as Record<string, unknown>;
  if (object.version !== 1 || Object.keys(object).some(k => !["version", "blocks"].includes(k)) || !Array.isArray(object.blocks)) throw new CompressionFormatError("invalid_schema", "Invalid structured compression");
  if (object.blocks.length !== slots.length) throw new CompressionFormatError("block_count_mismatch", "Invalid structured compression");
  return object.blocks.map((entry: unknown, index) => {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) throw new CompressionFormatError("invalid_block", "Invalid compression block");
    const block = entry as Record<string, unknown>, expected = slots[index];
    if (Object.keys(block).length !== 3) throw new CompressionFormatError("invalid_block", "Invalid compression block");
    if (block.id !== expected.id || block.type !== expected.type) throw new CompressionFormatError("block_identity_mismatch", "Invalid compression block");
    if (block.keep === true) return { id: expected.id, type: expected.type, text: expected.text };
    if (typeof block.text !== "string" || !block.text.trim()) throw new CompressionFormatError("invalid_block", "Invalid compression block");
    return { id: expected.id, type: expected.type, text: block.text };
  });
}

export function freezeDeep<T>(value: T): T {
  if (value && typeof value === "object") { for (const child of Object.values(value)) freezeDeep(child); Object.freeze(value); }
  return value;
}
