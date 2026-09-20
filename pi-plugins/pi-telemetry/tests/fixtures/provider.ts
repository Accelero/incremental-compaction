import type { ExtensionAPI } from "@earendil-works/pi-coding-agent";
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from "@earendil-works/pi-ai";

export const model: Model<"openai-completions"> = {
  id: "fixture", name: "Fixture", provider: "telemetry-fixture", api: "openai-completions",
  baseUrl: "https://invalid.invalid", reasoning: false, input: ["text"],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 10000, maxTokens: 100,
};
export const report = { input: 11, output: 7, cacheRead: 13, cacheWrite: 3, reasoning: 2, totalTokens: 34,
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } };

export default function fixture(pi: ExtensionAPI) {
    pi.registerProvider(model.provider, {
      api: model.api, baseUrl: model.baseUrl, apiKey: "fixture-only-not-a-secret", models: [model],
      streamSimple: () => {
        const stream = createAssistantMessageEventStream();
        const message: AssistantMessage = {
          role: "assistant", api: model.api, provider: model.provider, model: model.id,
          content: [{ type: "text", text: "fixture response" }], usage: structuredClone(report), stopReason: "stop", timestamp: 1,
        };
        stream.push({ type: "start", partial: message });
        stream.push({ type: "text_delta", contentIndex: 0, delta: "fixture response", partial: message });
        stream.push({ type: "done", reason: "stop", message });
        return stream;
      },
    });
}
