import { readFile, readdir } from 'node:fs/promises';
import { join, dirname, resolve } from 'node:path';
import { writeJson, digest } from '../src/artifacts.ts';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
const surfaces: Record<string, string[]> = {
  'default-pi': ['read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'],
  'edit-only-cli': ['read', 'bash', 'write', 'grep', 'find', 'ls'],
  'bash-only-cli': ['bash'],
};
export function auditRequest(value: unknown, mode: string, model: string, effort: string) {
  type RequestTool = { name: string; description?: string };
  const body = value as { model?: string; reasoning?: { effort?: string }; temperature?: unknown;
    instructions?: string; tools?: RequestTool[];
    input?: { type?: string; role?: string; tools?: RequestTool[]; content?: string | { text?: string }[] }[] };
  const expected = surfaces[mode];
  if (!expected) throw new Error('Unknown tool mode');
  const tools = [...(body.tools ?? []), ...(body.input ?? []).flatMap(item => item.type === 'additional_tools' ? item.tools ?? [] : [])];
  const names = [...new Set(tools.map(t => t.name))].sort();
  const system = body.instructions ?? (body.input ?? []).filter(item => item.role === 'developer')
    .map(item => typeof item.content === 'string' ? item.content : item.content?.map(part => part.text ?? '').join('') ?? '')
    .filter(Boolean).join('\n');
  const bash = tools.find(t => t.name === 'bash')?.description ?? '';
  const cli = mode !== 'default-pi', shell = mode === 'bash-only-cli';
  return {
    model: body.model === model, reasoning: body.reasoning?.effort === effort,
    sampling: !Object.hasOwn(body, 'temperature'),
    tools: JSON.stringify(names) === JSON.stringify([...expected].sort()),
    descriptions: tools.length > 0 && tools.every(t => !!t.description?.trim()),
    system_guidance: !cli || ['pi-file-edit', 'oldText', 'newText'].every(s => system.includes(s)),
    bash_guidance: !cli || ['pi-file-edit', 'oldText', 'newText'].every(s => bash.includes(s)),
    shell_guidance: !shell || ['pi-file-read', 'rg --files', 'Use rg', 'redirection'].every(s => system.includes(s) && bash.includes(s)),
    system_sha256: digest(system), tool_names: names,
  };
}
export async function auditBatch(batch: string) {
  const config = JSON.parse(await readFile(join(batch, 'experiment.json'), 'utf8')) as { model: string; reasoning: string };
  const manifest = JSON.parse(await readFile(join(batch, 'manifest.json'), 'utf8')) as { tasks: { task_id: string; condition_id: string; manifest: string }[] };
  const rows = [];
  for (const task of manifest.tasks) {
    const output = join(batch, dirname(task.manifest));
    const events: CanonicalEvent[] = [];
    for (const file of await readdir(join(output, 'telemetry'), { recursive: true }).catch(() => [] as string[])) {
      if (file.endsWith('.jsonl')) for (const line of (await readFile(join(output, 'telemetry', file), 'utf8')).split('\n').filter(Boolean)) events.push(JSON.parse(line) as CanonicalEvent);
    }
    const requests = events.filter(e => e.event_type === 'model_call.request_content').map(e => auditRequest(e.payload?.body, task.condition_id, config.model, config.reasoning));
    const checks = ['model', 'reasoning', 'sampling', 'tools', 'descriptions', 'system_guidance', 'bash_guidance', 'shell_guidance'] as const;
    const counts = Object.fromEntries(checks.map(k => [k, requests.filter(r => !r[k]).length]));
    const diagnostics = events.filter(e => e.event_type === 'shell_file_tools.feedback_diagnostic' || e.event_type === 'tool_call.incomplete').length;
    rows.push({ task_id: task.task_id, condition_id: task.condition_id, requests: requests.length, failed_checks: counts,
      diagnostics, auxiliary_calls: events.filter(e => e.event_type.startsWith('incremental.aux_call.')).length,
      system_hashes: [...new Set(requests.map(r => r.system_sha256))],
      passed: requests.length > 0 && checks.every(k => counts[k] === 0) && diagnostics === 0 });
  }
  const result = { passed: rows.length > 0 && rows.every(r => r.passed), tasks: rows };
  await writeJson(join(batch, 'tool-surface-audit.json'), result);
  return result;
}
if (import.meta.main) {
  const result = await auditBatch(resolve(process.argv[2]));
  console.log(`Model/tool/system-prompt audit: ${result.passed ? 'passed' : 'FAILED'} (${result.tasks.length} runs)`);
  if (!result.passed) process.exitCode = 1;
}
