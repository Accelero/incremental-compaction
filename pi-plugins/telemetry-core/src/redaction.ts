import type { JsonValue } from "./protocol.ts";

const sensitiveKey = /^(authorization|proxy[-_]?authorization|cookie|set[-_]?cookie|.*(?:api[-_]?key|password|passwd|secret|token)|env|environment|prompt|messages|content|tool[-_]?result)$/i;
export interface RedactionOptions { keys?: string[]; values?: string[]; allowContent?: boolean }
const credentialKey = /^(authorization|proxy[-_]?authorization|headers|errorMessage|stack|cookie|set[-_]?cookie|.*(?:api[-_]?key|password|passwd|secret|token)|env|environment)$/i;

/** Producers must emit allowlisted telemetry, never arbitrary private conversation text. */
export function redact(value: JsonValue, options: RedactionOptions = {}): JsonValue {
  const keys = new Set((options.keys ?? []).map(k => k.toLowerCase()));
  const secrets = (options.values ?? []).filter(Boolean).sort((a, b) => b.length - a.length);
  const visit = (v: JsonValue): JsonValue => {
    if (typeof v === "string") {
      for (const secret of secrets) v = v.split(secret).join("[REDACTED]");
      return v.replace(/(https?:\/\/)[^/\s:@]+:[^@\s/]+@/gi, "$1[REDACTED]@")
        .replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, "$1 [REDACTED]")
        .replace(/\b(?:sk-(?:or-v1-|ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g, "[REDACTED]")
        .replace(/((?:api[_-]?key|password|secret|access[_-]?token|refresh[_-]?token)["']?\s*[=:]\s*["']?)[^\s,;]+/gi, "$1[REDACTED]");
    }
    if (Array.isArray(v)) return v.map(visit);
    if (v !== null && typeof v === "object") {
      return Object.fromEntries(Object.entries(v).map(([k, item]) => [
        k, (options.allowContent ? credentialKey : sensitiveKey).test(k) || keys.has(k.toLowerCase())
          || (!options.allowContent && /^(input|output)$/i.test(k) && item !== null && typeof item !== "number")
          ? "[REDACTED]" : visit(item),
      ]));
    }
    return v;
  };
  return visit(value);
}
