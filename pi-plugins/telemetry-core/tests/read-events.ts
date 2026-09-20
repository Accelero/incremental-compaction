import { readFileSync } from "node:fs";
import { type CanonicalEvent } from "../src/protocol.ts";
import { validateEvent } from "../src/validation.ts";

/** Check the persisted envelope as well as the producer data before asserting on fields. */
export function readEvents(path: string): CanonicalEvent[] {
  return readFileSync(path, "utf8").trimEnd().split("\n").map(line => {
    const value: unknown = JSON.parse(line);
    if (typeof value !== "object" || value === null) throw new Error("Expected event object");
    const {
      event_id, run_id, recording_id, session_id, sequence, wall_time, monotonic_ns, ...producer
    } = value as Record<string, unknown>;
    if (typeof event_id !== "string" || !event_id
      || typeof run_id !== "string" || !run_id
      || typeof recording_id !== "string" || !recording_id
      || typeof session_id !== "string" || !session_id
      || typeof sequence !== "number" || !Number.isSafeInteger(sequence) || sequence < 1
      || typeof wall_time !== "string" || !Number.isFinite(Date.parse(wall_time))
      || typeof monotonic_ns !== "string" || !/^\d+$/.test(monotonic_ns)) {
      throw new Error("Invalid persisted event envelope");
    }
    validateEvent(producer);
    return { ...producer, event_id, run_id, recording_id, session_id, sequence, wall_time, monotonic_ns };
  });
}
