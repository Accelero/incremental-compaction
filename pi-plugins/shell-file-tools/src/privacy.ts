/** Sanitize feedback before it enters Pi session entries, details or telemetry. */
export function sanitize<T>(value: T, secrets: string[]): T {
  return JSON.parse(JSON.stringify(value, (_key, item: unknown) => {
    if (typeof item !== "string") return item;
    let text = item;
    for (const secret of secrets.filter(Boolean).sort((a, b) => b.length - a.length)) text = text.split(secret).join("[REDACTED]");
    return text.replace(/\b(Bearer|Basic)\s+[^\s,;]+/gi, "$1 [REDACTED]")
      .replace(/(https?:\/\/)[^/\s:@]+:[^@\s/]+@/gi, "$1[REDACTED]@")
      .replace(/\b(?:sk-(?:or-v1-|ant-|proj-)?[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,})\b/g, "[REDACTED]")
      .replace(/((?:api[_-]?key|password|secret|access[_-]?token|refresh[_-]?token)["']?\s*[=:]\s*["']?)[^\s,;]+/gi, "$1[REDACTED]");
  })) as T;
}
