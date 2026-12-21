import { test, expect } from 'bun:test';
import { auditRequest } from '../pier/audit.ts';

test('Pier audit requires CLI help in both system prompt and exposed bash description', () => {
  const help = 'pi-file-edit oldText newText pi-file-read Use rg rg --files redirection';
  const request = { model: 'gpt-6-luna', reasoning: { effort: 'high' }, instructions: help,
    tools: [{ name: 'bash', description: help }] };
  expect(auditRequest(request, 'bash-only-cli', 'gpt-6-luna', 'high')).toMatchObject({ tools: true, system_guidance: true, bash_guidance: true, shell_guidance: true });
  const updatedRequest = { model: request.model, reasoning: request.reasoning, input: [
    { type: 'additional_tools', role: 'developer', tools: request.tools },
    { role: 'developer', content: [{ type: 'input_text', text: help }] },
  ] };
  expect(auditRequest(updatedRequest, 'bash-only-cli', 'gpt-6-luna', 'high'))
    .toMatchObject({ tools: true, system_guidance: true, bash_guidance: true, shell_guidance: true });
  expect(auditRequest({ ...request, instructions: '' }, 'bash-only-cli', 'gpt-6-luna', 'high').system_guidance).toBe(false);
  expect(auditRequest({ ...request, tools: [...request.tools, { name: 'edit', description: 'Edit file' }] }, 'bash-only-cli', 'gpt-6-luna', 'high').tools).toBe(false);
  expect(auditRequest({ ...request, temperature: 0 }, 'bash-only-cli', 'gpt-6-luna', 'high').sampling).toBe(false);
});

test('vanilla keeps native descriptions and does not require CLI guidance', () => {
  const tools = ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'].map(name => ({ name, description: name }));
  expect(auditRequest({ model: 'gpt-6-luna', reasoning: { effort: 'high' }, tools }, 'default-pi', 'gpt-6-luna', 'high')).toMatchObject({ tools: true, descriptions: true, system_guidance: true });
});

test('batch audit reads nested canonical telemetry and rejects missing reasoning evidence', async () => {
  const { mkdtemp, mkdir, writeFile, rm } = await import('node:fs/promises');
  const { join } = await import('node:path');
  const { auditBatch } = await import('../pier/audit.ts');
  const dir = await mkdtemp('/tmp/pier-audit-');
  try {
    await mkdir(join(dir, 'output/telemetry/session/recording'), { recursive: true });
    await writeFile(join(dir, 'experiment.json'), JSON.stringify({ model: 'gpt-6-luna', reasoning: 'max' }));
    await writeFile(join(dir, 'manifest.json'), JSON.stringify({ tasks: [{ task_id: 'task', condition_id: 'default-pi', manifest: 'output/manifest.json' }] }));
    const path = join(dir, 'output/telemetry/session/recording/events.jsonl');
    const body = { model: 'gpt-6-luna', reasoning: { effort: 'max' }, tools: ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'].map(name => ({ name, description: name })) };
    await writeFile(path, JSON.stringify({ event_type: 'model_call.request_content', payload: { body } }) + '\n');
    expect((await auditBatch(dir)).passed).toBe(true);
    await writeFile(path, JSON.stringify({ event_type: 'model_call.request_content', payload: { body: { ...body, reasoning: undefined } } }) + '\n');
    expect((await auditBatch(dir)).passed).toBe(false);
  } finally { await rm(dir, { recursive: true, force: true }); }
});
