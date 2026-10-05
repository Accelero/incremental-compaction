import { Type, type Static } from "typebox";
import { Check } from "typebox/value";
const object = { additionalProperties: false };
const text = Type.String({ maxLength: 4096, pattern: "^[^\\u0000-\\u0008\\u000b-\\u001f\\u007f]*$" });
const id = Type.String({ minLength: 1, maxLength: 160, pattern: "^[a-zA-Z0-9._:-]+$" });
const count = Type.Integer({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER });
const range = Type.Object({ start: count, end: count }, object);
const file = Type.Object({ path: text, action: Type.Optional(Type.Union([Type.Literal("create"), Type.Literal("update"), Type.Literal("delete"), Type.Literal("rename")])),
  previous_path: Type.Optional(text), lines: Type.Optional(range), bytes: Type.Optional(range), additions: Type.Optional(count), deletions: Type.Optional(count) }, object);
const preview = Type.Object({ path: text, text, format: Type.Optional(Type.Literal("unified")), truncated: Type.Boolean(), original_bytes: Type.Optional(count), omitted_reason: Type.Optional(text) }, object);
export const FeedbackSchema = Type.Object({
  version: Type.Literal(1), event_id: id, command_id: id, operation_id: id, sequence: Type.Integer({ minimum: 1 }), timestamp: Type.String({ maxLength: 40 }),
  tool: id, operation: Type.Union([Type.Literal("read"), Type.Literal("edit"), Type.Literal("write")]),
  phase: Type.Union([Type.Literal("started"), Type.Literal("updated"), Type.Literal("completed"), Type.Literal("failed")]),
  implementation: id, implementation_version: id, synthetic: Type.Boolean(),
  presentation: Type.Object({ kind: Type.Union([Type.Literal("read"), Type.Literal("edit"), Type.Literal("write")]), label: text, summary: text }, object),
  input: Type.Object({ cwd: text, files: Type.Array(file, { maxItems: 128 }) }, object),
  progress: Type.Optional(Type.Object({ summary: text, completed: Type.Optional(count), total: Type.Optional(count) }, object)),
  result: Type.Optional(Type.Object({ status: Type.Union([Type.Literal("success"), Type.Literal("error"), Type.Literal("cancelled")]),
    exit_code: Type.Integer({ minimum: 0, maximum: 255 }), duration_ms: Type.Number({ minimum: 0 }), summary: text,
    files: Type.Optional(Type.Array(file, { maxItems: 128 })), bytes_read: Type.Optional(count), lines_read: Type.Optional(count) }, object)),
  error: Type.Optional(Type.Object({ code: id, message: text, path: Type.Optional(text) }, object)),
  content: Type.Optional(Type.Object({ diffs: Type.Optional(Type.Array(preview, { maxItems: 128 })), previews: Type.Optional(Type.Array(preview, { maxItems: 128 })) }, object)),
}, object);
export type Feedback = Static<typeof FeedbackSchema>;
export function parseFeedback(value: unknown): Feedback {
  if (!Check(FeedbackSchema, value)) throw new Error("invalid_schema");
  const event = value;
  if (!Number.isFinite(Date.parse(event.timestamp)) || event.presentation.kind !== event.operation) throw new Error("invalid_event");
  const terminal = event.phase === "completed" || event.phase === "failed";
  if (terminal !== Boolean(event.result) || (event.phase === "failed" && !event.error)
    || (event.phase === "completed" && (event.result?.status !== "success" || event.result.exit_code !== 0))
    || (event.phase === "failed" && (event.result?.status === "success" || event.result?.exit_code === 0))) throw new Error("invalid_outcome");
  for (const f of [...event.input.files, ...event.result?.files ?? []]) for (const r of [f.lines, f.bytes]) if (r && r.end < r.start) throw new Error("invalid_range");
  if (event.progress?.completed !== undefined && event.progress.total !== undefined && event.progress.completed > event.progress.total) throw new Error("invalid_progress");
  return event;
}
export function metadataOnly(event: Feedback): Omit<Feedback, "content"> {
  const metadata = { ...event };
  delete metadata.content;
  return metadata;
}
