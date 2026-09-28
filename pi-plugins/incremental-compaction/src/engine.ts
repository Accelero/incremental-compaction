import { createHash, randomUUID } from "node:crypto";
import { estimateTokens, type ContextEvent } from "@earendil-works/pi-coding-agent";
import type { BlockConfig, Config } from "./config.ts";
import { compactionInput } from "./prompt.ts";
import { prepareTarget, parseCompression, freezeDeep, CompressionFormatError } from "./structured.ts";
import { payloadFilters, filterToolPayloads } from "./payload-filters.ts";
type Message = ContextEvent["messages"][number];
export type Emit = (type: string, payload: Record<string, unknown>, correlation?: Record<string, string>) => void;
export type Block = (text: string, config: BlockConfig, correlation: Record<string, string>) => Promise<string>;
export interface Capsule {
  readonly id: string;
  readonly schema_version: "2.0.0";
  readonly created_at: string;
  readonly source_start: number;
  readonly source_end: number;
  readonly source_sha256: string;
  readonly source_request_start: number;
  readonly source_request_end: number;
  readonly tokens_before: number;
  readonly tokens_after: number;
  readonly messages: Message[];
  readonly reference: string;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const tokens = (messages: Message[]) => messages.reduce((sum, m) => sum + estimateTokens(m), 0);
/** Append-only replacement ranges. A history edit starts a new lineage; it never edits capsules. */
export class Engine {
  readonly capsules: Capsule[] = [];
  private active: Capsule[] = [];
  private previous: string[] = [];
  private retained: { start: number; end: number; tokens: number }[] = [];
  private cursor = 0;
  private requestIndex = 0;
  private tailRequestStart = 1;
  get activeCapsuleIds(): string[] { return this.active.map(c => c.id); }
  constructor(private config: Config, private blocks: Record<string, Block>, private emit: Emit = () => {}) {}
  async context(messages: Message[]): Promise<Message[]> {
    if (!this.config.enabled) return messages;
    const requestIndex = ++this.requestIndex;
    const fingerprints = messages.map(hash);
    if (this.previous.some((h, i) => fingerprints[i] !== h)) {
      this.active = []; this.retained = []; this.cursor = 0; this.tailRequestStart = requestIndex;
    }
    this.previous = fingerprints;
    // System instructions/tool declarations remain exact, including later system deltas.
    while (this.cursor < messages.length && messages[this.cursor].role === "system") this.cursor++;
    const end = messages.length;
    const source = messages.slice(this.cursor).filter(m => m.role !== "system");
    const pending = new Set<string>();
    let orphan = false;
    for (const message of source) {
      if (message.role === "assistant") for (const block of message.content) {
        if (block.type === "toolCall") pending.add(block.id);
      }
      if (message.role === "toolResult" && !pending.delete(message.toolCallId)) orphan = true;
    }
    const eligible = source.length > 0 && tokens(source) >= this.config.thresholdTokens;
    if (eligible && (pending.size || orphan)) {
      this.emit("incremental.compaction.deferred", { reason: "incomplete_tool_exchange", request_index: requestIndex });
    }
    if (eligible && !pending.size && !orphan) {
      // Newest contiguous suffix of complete capsules, rounded DOWN to the budget.
      const history: Capsule[] = [];
      let historyTokens = 0;
      for (const capsule of [...this.active].reverse()) {
        const candidate = [capsule, ...history].map(c => c.reference).join("\n\n");
        const size = estimateTokens({ role: "user", content: candidate, timestamp: 0 });
        if (size > (this.config.historyContextTokens ?? 0)) break;
        history.unshift(capsule); historyTokens = size;
      }
      const id = randomUUID();
      const correlation = { capsule_id: id, compaction_id: id };
      this.emit("incremental.capsule.started", { tokens_before: tokens(source), request_index: requestIndex, history_context_tokens: historyTokens, history_capsule_ids: history.map(c => c.id) }, correlation);
      try {
        // Pi's summarization serializer truncates tool outputs; send the whole tail instead.
        let target = prepareTarget(source);
        if (!target.slots.length) throw new Error("No compressible text blocks");
        let compressed: Message[] = target.reconstruct(target.slots);
        const reference = history.map(c => c.reference).join("\n\n");
        for (const [stageIndex, config] of this.config.pipeline.entries()) {
          if (config.enabled === false) continue;
          const started = performance.now();
          const before = tokens(compressed);
          const chars = (rows: Message[]) => prepareTarget(rows).slots.reduce((n, slot) => n + slot.text.length, 0);
          const charsBefore = chars(compressed);
          const report = () => {
            const after = tokens(compressed);
            this.emit("incremental.stage.completed", { stage_index: stageIndex, stage_type: config.type, duration_ms: performance.now() - started,
              tokens_before: before, tokens_after: after, tokens_saved: before - after,
              characters_before: charsBefore, characters_after: chars(compressed), characters_saved: charsBefore - chars(compressed),
              estimator: "pi.estimateTokens", measurement_scope: "target_messages" }, correlation);
          };
          if (Object.hasOwn(payloadFilters, config.type)) {
            compressed = filterToolPayloads(compressed, payloadFilters[config.type]);
            target = prepareTarget(compressed);
            report();
            continue;
          }
          const block = this.blocks[config.type];
          if (!block) throw new Error("Unknown compaction block");
          const text = await block(compactionInput(reference, target.input), config, correlation);
          compressed = target.reconstruct(parseCompression(text, target.slots));
          target = prepareTarget(compressed);
          report();
        }
        const after = tokens(compressed);
        const capsuleReference = JSON.stringify({ capsule_id: id, ...JSON.parse(prepareTarget(compressed).input) as object });
        const capsule: Capsule = freezeDeep({ id, schema_version: "2.0.0", created_at: new Date().toISOString(), source_start: this.cursor, source_end: end, source_request_start: this.tailRequestStart, source_request_end: requestIndex, source_sha256: hash(source), tokens_before: tokens(source), tokens_after: after, messages: compressed, reference: capsuleReference });
        this.capsules.push(capsule); this.active.push(capsule); this.cursor = end; this.tailRequestStart = requestIndex + 1;
        const metadata = { id: capsule.id, schema_version: capsule.schema_version, created_at: capsule.created_at, source_start: capsule.source_start, source_end: capsule.source_end, source_request_start: capsule.source_request_start, source_request_end: capsule.source_request_end, source_sha256: capsule.source_sha256, tokens_before: capsule.tokens_before, tokens_after: capsule.tokens_after };
        this.emit("incremental.capsule.created", metadata, correlation);
      } catch (error) {
        const retained = this.config.failurePolicy === "retain";
        this.emit("incremental.capsule.failed", { reason: error instanceof CompressionFormatError ? error.reason : "pipeline_failed", disposition: retained ? "retained_raw" : "error",
          source_start: this.cursor, source_end: end, source_request_start: this.tailRequestStart, source_request_end: requestIndex,
          ...(retained ? { retry: false } : {}) }, correlation);
        if (!retained) throw new Error("Incremental compaction failed", { cause: error });
        // Finalize this range unchanged. Reconstruction carries it through the gaps
        // between capsules; future targets and threshold accounting start after it.
        this.retained.push({ start: this.cursor, end, tokens: tokens(source) });
        this.cursor = end; this.tailRequestStart = requestIndex + 1;
      }
    }
    const output: Message[] = [];
    let position = 0;
    for (const c of this.active) { output.push(...messages.slice(position, c.source_start), ...messages.slice(c.source_start, c.source_end).filter(m => m.role === "system"), ...c.messages); position = c.source_end; }
    output.push(...messages.slice(position));
    this.emit("incremental.context_reconstructed", { tokens_before: tokens(messages), tokens_after: tokens(output), capsule_count: this.active.length, retained_raw_segments: this.retained.length, retained_raw_tokens: this.retained.reduce((sum, range) => sum + range.tokens, 0), uncompressed_tail_tokens: tokens(messages.slice(this.cursor).filter(m => m.role !== "system")), request_index: requestIndex, estimator: "pi.estimateTokens" });
    return output;
  }
}
