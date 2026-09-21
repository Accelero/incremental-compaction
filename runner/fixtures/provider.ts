import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, type AssistantMessage, type Model } from '@earendil-works/pi-ai';
const model: Model<'openai-completions'> = { id: 'fixture', name: 'Offline experiment fixture', provider: 'experiment-fixture',
  api: 'openai-completions', baseUrl: 'https://invalid.invalid', reasoning: false, input: ['text'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 100 };
export default function fixture(pi: ExtensionAPI) {
  pi.registerProvider(model.provider, { api: model.api, baseUrl: model.baseUrl, apiKey: 'fixture-only', models: [model],
    streamSimple: (_model, context) => {
      const stream = createAssistantMessageEventStream();
      const last = context.messages.at(-1);
      const write = last?.role === 'user' && JSON.stringify(last.content).includes('[fixture:write]');
      const message: AssistantMessage = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: write ? [{ type: 'toolCall', id: 'fixture-write', name: 'write', arguments: { path: 'result.txt', content: 'ORBIT blue\n' } }] : [{ type: 'text', text: 'ORBIT blue' }],
        usage: { input: 20, output: 4, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 24,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: write ? 'toolUse' : 'stop', timestamp: Date.now() };
      stream.push({ type: 'start', partial: message });
      stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
      return stream;
    },
  });
}
