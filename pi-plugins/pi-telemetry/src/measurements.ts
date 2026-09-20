import { mapPiUsage } from "@incremental-compaction/usage/pi";

/** Preserve Pi evidence separately from the versioned domain projection. */
export function usagePayload(value: unknown, piVersion: string, successful: boolean) {
  const { source_usage, ...mapping } = mapPiUsage(value, { piVersion, successful });
  return { pi_usage: source_usage, ...mapping };
}
/** UTF-8 JSON bytes, not a tokenizer estimate. Unserializable results remain unknown. */
export function jsonBytes(value: unknown): number | null {
  try {
    const json = JSON.stringify(value);
    return json === undefined ? null : new TextEncoder().encode(json).byteLength;
  } catch { return null; }
}
