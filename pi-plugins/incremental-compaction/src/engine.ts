import { createHash, randomUUID } from "node:crypto";
import { convertToLlm, estimateTokens, serializeConversation, type ContextEvent } from "@earendil-works/pi-coding-agent";
import type { BlockConfig, Config } from "./config.ts";
type Message = ContextEvent["messages"][number];
export type Emit = (type: string, payload: Record<string, unknown>, correlation?: Record<string, string>) => void;
export type Block = (text: string, config: BlockConfig, correlation: Record<string, string>) => Promise<string>;
export interface Capsule {
  readonly id: string;
  readonly schema_version: "1.0.0";
  readonly created_at: string;
  readonly source_start: number;
  readonly source_end: number;
  readonly source_sha256: string;
  readonly tokens_before: number;
  readonly tokens_after: number;
  readonly message: Message;
}
const hash = (value: unknown) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
const tokens = (messages: Message[]) => messages.reduce((sum, m) => sum + estimateTokens(m), 0);
/** Append-only replacement ranges. A history edit starts a new lineage; it never edits capsules. */
export class Engine {
  readonly capsules: Capsule[] = [];
  private active: Capsule[] = [];
  private previous: string[] = [];
  private cursor = 0;
  constructor(private config: Config, private blocks: Record<string, Block>, private emit: Emit = () => {}) {}
  async context(messages: Message[]): Promise<Message[]> {
    if (!this.config.enabled) return messages;
    const fingerprints = messages.map(hash);
    if (this.previous.some((h, i) => fingerprints[i] !== h)) { this.active = []; this.cursor = 0; }
    this.previous = fingerprints;
    // Preserve the first user turn as an exact prefix and keep the current user turn raw.
    const starts = messages.flatMap((m, i) => m.role === "user" ? [i] : []);
    if (this.cursor === 0 && starts.length > 1) this.cursor = starts[1] ?? 0;
    const end = starts.at(-1) ?? 0;
    const tail = messages.slice(this.cursor);
    if (starts.length > 2 && end > this.cursor && tokens(tail) >= this.config.thresholdTokens) {
      const source = messages.slice(this.cursor, end);
      const id = randomUUID();
      const correlation = { capsule_id: id, compaction_id: id };
      this.emit("incremental.capsule.started", { tokens_before: tokens(source) }, correlation);
      try {
        let text = serializeConversation(convertToLlm(source));
        for (const config of this.config.pipeline) {
          const block = this.blocks[config.type];
          if (!block) throw new Error("Unknown compaction block");
          text = await block(text, config, correlation);
          if (!text.trim()) throw new Error("Empty compaction output");
        }
        const message: Message = { role: "user", content: `[Incremental context capsule ${id}]\n${text}`, timestamp: Date.now() };
        const after = tokens([message]);
        if (after >= tokens(source)) throw new Error("Compaction did not reduce context");
        const capsule: Capsule = Object.freeze({ id, schema_version: "1.0.0", created_at: new Date().toISOString(), source_start: this.cursor, source_end: end, source_sha256: hash(source), tokens_before: tokens(source), tokens_after: after, message: Object.freeze(message) });
        this.capsules.push(capsule); this.active.push(capsule); this.cursor = end;
        const metadata = { id: capsule.id, schema_version: capsule.schema_version, created_at: capsule.created_at, source_start: capsule.source_start, source_end: capsule.source_end, source_sha256: capsule.source_sha256, tokens_before: capsule.tokens_before, tokens_after: capsule.tokens_after };
        this.emit("incremental.capsule.created", metadata, correlation);
      } catch {
        this.emit("incremental.capsule.failed", { reason: "pipeline_failed_or_nonreducing" }, correlation);
        if (this.config.failurePolicy === "error") throw new Error("Incremental compaction failed");
      }
    }
    const output: Message[] = [];
    let position = 0;
    for (const c of this.active) { output.push(...messages.slice(position, c.source_start), c.message); position = c.source_end; }
    output.push(...messages.slice(position));
    this.emit("incremental.context_reconstructed", { tokens_before: tokens(messages), tokens_after: tokens(output), capsule_count: this.active.length, estimator: "pi.estimateTokens" });
    return output;
  }
}
