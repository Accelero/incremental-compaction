import type { JsonValue } from "./protocol.ts";

const sensitiveKey = /^(authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|.*(?:api[-_]?key|password|passwd|secret|token)|env|environment|prompt|messages|content|tool[-_]?result)$/i;
export interface RedactionOptions { keys?: string[]; values?: string[] }

/** Producers must emit allowlisted telemetry, never arbitrary private conversation text. */
export function redact(value: JsonValue, options: RedactionOptions = {}): JsonValue {
  const keys = new Set((options.keys ?? []).map(k => k.toLowerCase()));
  const secrets = (options.values ?? []).filter(Boolean).sort((a, b) => b.length - a.length);
  const visit = (v: JsonValue): JsonValue => {
    if (typeof v === "string") {
      for (const secret of secrets) v = v.split(secret).join("[REDACTED]");
      return v.replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [REDACTED]");
    }
    if (Array.isArray(v)) return v.map(visit);
    if (v !== null && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, item]) => [
        k, sensitiveKey.test(k) || keys.has(k.toLowerCase())
          || (/^(input|output)$/i.test(k) && item !== null && typeof item !== "number")
          ? "[REDACTED]" : visit(item),
      ]));
    }
    return v;
  };
  return visit(value);
}
