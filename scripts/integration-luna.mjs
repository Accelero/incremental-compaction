import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { mkdirSync, writeFileSync, appendFileSync, readFileSync, readdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { createHash } from 'node:crypto';
import { createInterface } from 'node:readline';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '..');
const out = resolve(process.argv[2] ?? 'artifacts/integration-luna/matrix');
if (!process.env.PI_CODING_AGENT_DIR) throw new Error('Set PI_CODING_AGENT_DIR to a writable, authenticated Pi config directory.');
mkdirSync(dirname(out), { recursive: true });
mkdirSync(out); // Refuse to overwrite or append to an earlier run.
writeFileSync(join(out, "runner.mjs"), readFileSync(import.meta.filename));
const received = [];
const server = createServer((req, res) => {
  let body = '';
  req.on('data', chunk => { body += chunk; });
  req.on('end', () => {
    const payload = JSON.parse(body);
    assert.equal(req.url, '/v1/traces');
    assert.equal(req.headers['content-type'], 'application/json');
    for (const resource of payload.resourceSpans) for (const scope of resource.scopeSpans) for (const span of scope.spans) {
      assert.match(span.traceId, /^[a-f0-9]{32}$/); assert.match(span.spanId, /^[a-f0-9]{16}$/);
      received.push(span);
    }
    appendFileSync(join(out, 'otlp.jsonl'), body + '\n', { mode: 0o600 });
    res.writeHead(200, { 'content-type': 'application/json' }); res.end('{}');
  });
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const endpoint = `http://127.0.0.1:${server.address().port}/v1/traces`;
const block = { temperature: 0, type: 'llm', provider: 'openai-codex', model: 'gpt-5.6-luna', reasoning: 'off',
  systemPrompt: 'Summarize the segment in at most 12 words. Preserve the project code and color. Return summary only.', maxOutputTokens: 64, timeoutMs: 30000 };
const cases = [
  { name: 'tool-calls', turns: 2, capsules: 0, tools: true, thresholdTokens: 100000 },
  { name: 'recall', turns: 4, capsules: 2, recall: true },
  { name: 'incremental', turns: 4, capsules: 3 },
  { name: 'high-threshold', turns: 3, capsules: 0, thresholdTokens: 100000 },
  { name: 'disabled', turns: 3, capsules: 0, enabled: false },
  { name: 'two-blocks', turns: 3, capsules: 2, pipeline: [block, block] },
  { name: 'retain-failure', turns: 3, capsules: 0, pipeline: [{ ...block, model: 'unavailable-integration-model' }] },
  { name: 'otel-unavailable', turns: 3, capsules: 2, offline: true },
  { name: 'telemetry-disabled', turns: 3, telemetryDisabled: true },
];
const summaries = [];
try {
  for (const condition of cases.filter(c => !process.argv[3] || c.name === process.argv[3])) {
    const dir = join(out, condition.name); mkdirSync(dir, { recursive: true });
    if (condition.tools) writeFileSync(join(dir, 'tool-fixture.txt'), 'ORBIT blue\n');
    const config = { enabled: condition.enabled ?? true, thresholdTokens: condition.thresholdTokens ?? 80,
      historyContextTokens: 0, failurePolicy: 'retain', telemetry: true, pipeline: condition.pipeline ?? [block] };
    writeFileSync(join(dir, 'config.json'), JSON.stringify(config, null, 2));
    const args = ['--offline', '--no-extensions', '--no-skills', '--no-context-files', '--no-prompt-templates', '--no-themes', ...(condition.tools ? ['--tools', 'read'] : ['--no-tools']),
      '-e', join(root, 'runner/src/sampling.ts'),
      ...['telemetry-core', 'pi-telemetry', 'incremental-compaction'].flatMap(p => ['-e', join(root, 'pi-plugins', p, 'index.ts')]),
      '--provider', 'openai-codex', '--model', 'gpt-5.6-luna', '--thinking', 'off',
      '--system-prompt', condition.tools ? 'Use the read tool for the requested path exactly once, then reply OK even if the tool fails.' : 'This is a synthetic integration test. Reply exactly OK unless asked to recall, then reply with the project code and color only.',
      '--session-dir', join(dir, 'sessions'), '--telemetry-dir', join(dir, 'telemetry'), '--telemetry-run-id', condition.name,
      '--telemetry-otel-endpoint', condition.offline ? 'http://127.0.0.1:1/v1/traces' : endpoint,
      '--incremental-compaction-config', join(dir, 'config.json'), '--mode', 'rpc',
      ...(condition.telemetryDisabled ? ['--telemetry-disabled'] : [])];
    writeFileSync(join(dir, 'command.json'), JSON.stringify(['pi', ...args], null, 2));
    const child = spawn('pi', args, { cwd: root, env: { ...process.env, PI_EXPERIMENT_TEMPERATURE: '0' }, stdio: ['pipe', 'pipe', 'pipe'] });
    const raw = []; let settled;
    const exit = new Promise(resolve => child.on('exit', (code, signal) => resolve({ code, signal })));
    const watchdog = setTimeout(() => child.kill('SIGTERM'), 120000);
    child.stderr.on('data', bytes => appendFileSync(join(dir, 'stderr.log'), bytes));
    createInterface({ input: child.stdout }).on('line', line => {
      appendFileSync(join(dir, 'pi.jsonl'), line + '\n', { mode: 0o600 });
      const event = JSON.parse(line); raw.push(event);
      if (event.type === 'agent_settled') settled?.();
    });
    try {
      for (let i = 0; i < condition.turns; i++) {
        const done = new Promise(resolve => { settled = resolve; });
        const message = condition.tools ? `Read ${join(dir, i === 0 ? 'tool-fixture.txt' : 'nonexistent-fixture.txt')} then reply OK.` : condition.recall && i === condition.turns - 1 ? "Recall the project code and color from the earlier notes." : i === 0 ? 'We will track a project. Reply OK.' :
          `Note ${i}: Project ORBIT remains blue. ` + 'Synthetic padding about the blue project and its stable requirements. '.repeat(12) + 'Reply OK.';
        child.stdin.write(JSON.stringify({ type: 'prompt', id: String(i), message }) + '\n');
        await Promise.race([done, exit.then(() => { throw new Error('Pi exited before completing prompt'); })]);
      }
      child.stdin.end();
      const status = await exit;
      assert.equal(status.code, 0);
    } finally { clearTimeout(watchdog); if (child.exitCode === null) child.kill('SIGTERM'); }
    const files = readdirSync(dir, { recursive: true }).filter(p => p.startsWith('telemetry/') && p.endsWith('.jsonl'));
    const events = files.flatMap(p => readFileSync(join(dir, p), 'utf8').trim().split('\n').map(JSON.parse));
    const calls = events.filter(e => /^(model_call.completed|incremental.aux_call.completed)$/.test(e.event_type));
    const capsules = events.filter(e => e.event_type === 'incremental.capsule.created');
    const assistants = raw.filter(e => e.type === 'message_end' && e.message.role === 'assistant');
    assert.equal(assistants.length, condition.tools ? condition.turns * 2 : condition.turns);
    for (const [i, e] of assistants.filter(e => e.message.stopReason !== 'toolUse').entries()) { assert.equal(e.message.stopReason, 'stop'); const answer = e.message.content.filter(c => c.type === 'text').map(c => c.text).join(''); if (condition.recall && i === condition.turns - 1) { assert.match(answer, /ORBIT/); assert.match(answer, /blue/i); } else assert.equal(answer, 'OK'); }
    if (condition.telemetryDisabled) assert.equal(events.length, 0);
    else {
      assert.equal(events.at(-1).event_type, 'session.ended');
      events.forEach((e, i) => assert.equal(e.sequence, i + 1));
      assert.equal(capsules.length, condition.capsules);
      for (const c of capsules) assert.ok(c.payload.tokens_after < c.payload.tokens_before);
      for (const c of calls) { assert.equal(c.payload.usage_status, 'complete'); assert.equal(c.payload.usage_normalized.reasoning_tokens, 0); }
      const main = calls.filter(e => e.event_type === 'model_call.completed');
      assert.deepEqual(main.map(e => e.payload.pi_usage), assistants.map(e => e.message.usage));
      const spans = received.filter(s => s.attributes.some(a => a.key === 'telemetry.run_id' && a.value.stringValue === condition.name));
      if (!condition.offline) assert.deepEqual(spans.map(s => JSON.parse(s.attributes.find(a => a.key === 'telemetry.canonical_json').value.stringValue)), events);
      else assert.equal(spans.length, 0);
      if (condition.tools) { const tools = events.filter(e => e.event_type === 'tool_call.completed'); assert.equal(tools.length, 2); assert.equal(tools.filter(e => e.payload.is_error).length, 1); }
      if (condition.name === 'retain-failure') assert.equal(events.filter(e => e.event_type === 'incremental.capsule.failed').length, 2);
    }
    const summary = { condition: condition.name, passed: true, events: events.length, capsules: capsules.length,
      calls: calls.map(e => ({ role: e.payload.role, ...e.payload.usage_normalized })),
      thinkingDeltas: raw.filter(e => e.type === 'message_update' && e.assistantMessageEvent?.type === 'thinking_delta').length };
    summaries.push(summary); console.log(JSON.stringify(summary));
  }
} finally {
  server.close();
  const hashes = Object.fromEntries(readdirSync(out, { recursive: true }).filter(p => /\.(json|jsonl|log)$/.test(p)).map(p => [p, createHash('sha256').update(readFileSync(join(out, p))).digest('hex')]));
  writeFileSync(join(out, 'manifest.json'), JSON.stringify({ code: execFileSync('git', ['rev-parse', 'HEAD'], { cwd: root, encoding: 'utf8' }).trim(), dirty: true,
    pi: execFileSync('pi', ['--version'], { encoding: 'utf8' }).trim(), model: block.model, provider: block.provider, reasoning: 'off',
    sourceHashes: Object.fromEntries(['pi-plugins', 'shared', 'scripts'].flatMap(d => readdirSync(join(root, d), { recursive: true }).filter(p => !p.includes('node_modules/') && /\.(ts|mjs|json)$/.test(p)).map(p => [join(d, p), createHash('sha256').update(readFileSync(join(root, d, p))).digest('hex')]))),
    status: summaries.length === cases.filter(c => !process.argv[3] || c.name === process.argv[3]).length ? 'passed' : 'failed',
    lockfileSha256: createHash('sha256').update(readFileSync(join(root, 'bun.lock'))).digest('hex'),
    timestamp: new Date().toISOString(), summaries, hashes }, null, 2));
}
