/** Adapter domain names; envelope and producer helper are owned by telemetry-core. */
export { TELEMETRY_CHANNEL } from "@incremental-compaction/telemetry-core/protocol";
export type EventType =
  | "session.started" | "session.ended" | "agent.started" | "agent.ended" | "agent.settled"
  | "turn.started" | "turn.completed" | "context.sampled"
  | "model_call.started" | "model_call.first_token" | "model_call.completed"
  | "model_call.request_content" | "model_call.response_content" | "tool_call.result_content"
  | "tool_call.started" | "tool_call.completed" | "tool_call.result"
  | "compaction.started" | "compaction.completed" | "compaction.failed" | "model.changed";
export interface Correlation {
  session_id: string;
  agent_id?: string;
  turn_id?: string;
  model_call_id?: string;
  tool_call_id?: string;
  compaction_id?: string;
}
