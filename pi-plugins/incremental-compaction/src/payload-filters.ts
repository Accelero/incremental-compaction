import type { Message } from "./structured.ts";

export type PayloadFilter = (text: string) => string;

/** Remove presentation-only SGR styling, not cursor commands, hyperlinks or text. */
export const terminal: PayloadFilter = text => text.split("\x1b").map((part, index) => index === 0 ? part : /^\[[0-9;:]*m/.test(part) ? part.replace(/^\[[0-9;:]*m/, "") : "\x1b" + part).join("");

/** Validate JSON, then remove only JSON whitespace outside string literals.
 * Never serialize parsed values: large numbers, duplicate keys and escapes stay exact.
 */
export const json: PayloadFilter = text => {
  try { JSON.parse(text); } catch { return text; }
  let quoted = false, escaped = false, output = "";
  for (const char of text) {
    if (quoted) {
      output += char;
      if (escaped) escaped = false;
      else if (char === "\\") escaped = true;
      else if (char === '"') quoted = false;
    } else if (char === '"') { quoted = true; output += char; }
    else if (!" \t\r\n".includes(char)) output += char;
  }
  return output;
};

/** Registry of deterministic filters. They only receive individual tool text payloads. */
export const payloadFilters: Readonly<Record<string, PayloadFilter>> = { terminal, json };
export function filterToolPayloads(messages: Message[], filter: PayloadFilter): Message[] {
  return messages.map(message => message.role !== "toolResult" ? message : {
    ...message,
    content: message.content.map(block => block.type === "text" ? { ...block, text: filter(block.text) } : block),
  });
}
