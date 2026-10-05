import type { ExtensionAPI } from '@earendil-works/pi-coding-agent';
import { createAssistantMessageEventStream, getCurrentTools, type AssistantMessage, type Model } from '@earendil-works/pi-ai';
const model: Model<'openai-completions'> = { id: 'fixture', name: 'Offline experiment fixture', provider: 'experiment-fixture',
  api: 'openai-completions', baseUrl: 'https://invalid.invalid', reasoning: false, input: ['text', 'image'],
  cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 }, contextWindow: 100000, maxTokens: 100 };
export default function fixture(pi: ExtensionAPI) {
  pi.registerProvider(model.provider, { api: model.api, baseUrl: model.baseUrl, apiKey: 'fixture-only', models: [model],
    streamSimple: (_model, context) => {
      const stream = createAssistantMessageEventStream();
      const last = context.messages.at(-1);
      const write = last?.role === 'user' && JSON.stringify(last.content).includes('[fixture:write]');
      const fileTools = last?.role === 'user' && JSON.stringify(last.content).includes('[fixture:file-tools]');
      const nativeFiles = last?.role === 'user' && JSON.stringify(last.content).includes('[fixture:native-files]');
      const stdoutImage = last?.role === 'user' && JSON.stringify(last.content).includes('[fixture:stdout-image]');
      const nativeEdit = getCurrentTools(context.messages).some(tool => tool.name === 'edit');
      const auxiliary = JSON.stringify(context).includes("BEGIN_COMPRESSION_TARGET_");
      let answer = "ORBIT blue";
      if (last?.role === 'toolResult' && last.toolCallId === 'fixture-stdout-image') answer = last.content.some(b => b.type === 'image') ? 'stdout image received' : 'stdout image missing';
      if (auxiliary) {
        const input = typeof last?.content === 'string' ? last.content : JSON.stringify(last?.content);
        const match = /BEGIN_COMPRESSION_TARGET_(\S+)\n([\s\S]*)\nEND_COMPRESSION_TARGET_\1/.exec(input);
        if (!match) throw new Error("Missing fixture compression target");
        const target = JSON.parse(match[2]) as { blocks?: { id: string; type: string; keep?: boolean }[]; messages?: { role: string; blocks: { id: string; type: string; compress?: boolean }[] }[] };
        const blocks = target.blocks ?? target.messages?.flatMap(m => m.blocks.filter(b => b.compress).map(b => ({ ...b, keep: m.role === "toolResult" }))) ?? [];
        answer = JSON.stringify({ version: 1, blocks: blocks.map(b => ({ id: b.id, type: b.type, ...(b.keep ? { keep: true } : { text: 'ORBIT blue' }) })) });
      }
      const message: AssistantMessage = { role: 'assistant', api: model.api, provider: model.provider, model: model.id,
        content: stdoutImage ? [{ type: 'toolCall', id: 'fixture-stdout-image', name: 'bash', arguments: { command: `pi-file-read '{"path":"image.png"}'; printf 'diagnostic' >&2` } }]
          : nativeFiles ? (nativeEdit ? [
          { type: 'toolCall', id: 'native-success', name: 'edit', arguments: { path: 'README.txt', edits: [{ oldText: 'unchanged', newText: 'changed' }] } },
          { type: 'toolCall', id: 'native-failure', name: 'edit', arguments: { path: 'README.txt', edits: [{ oldText: 'missing text', newText: 'replacement' }] } },
        ] : [{ type: 'toolCall', id: 'native-cli', name: 'bash', arguments: { command: `command -v rg && pi-file-read '{"path":"README.txt"}'; pi-file-edit '{"path":"README.txt","edits":[{"oldText":"unchanged","newText":"changed"}]}'; pi-file-read '{"path":"README.txt"}'; pi-file-edit '{"path":"README.txt","edits":[{"oldText":"missing text","newText":"replacement"}]}'` } }])
          : fileTools ? [{ type: 'toolCall', id: 'fixture-file-tools', name: nativeEdit ? 'edit' : 'bash', arguments: nativeEdit
          ? { path: 'README.txt', oldText: 'intentionally absent fixture text', newText: 'replacement' }
          : { command: 'pi-file-read --feedback-test README.txt; pi-file-edit --feedback-test README.txt; pi-file-edit README.txt' } }]
          : write ? [{ type: 'toolCall', id: 'fixture-write', name: 'write', arguments: { path: 'result.txt', content: 'ORBIT blue\n' } }] : [{ type: 'text', text: answer }],
        usage: { input: 20, output: 4, cacheRead: 0, cacheWrite: 0, reasoning: 0, totalTokens: 24,
          cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 } },
        stopReason: write || fileTools || nativeFiles || stdoutImage ? 'toolUse' : 'stop', timestamp: Date.now() };
      stream.push({ type: 'start', partial: message });
      stream.push({ type: 'done', reason: message.stopReason as 'stop' | 'toolUse', message });
      return stream;
    },
  });
}
