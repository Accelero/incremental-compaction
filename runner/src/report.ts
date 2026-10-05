import { readFile, readdir, writeFile } from 'node:fs/promises';
import { join, dirname, resolve, relative, isAbsolute } from 'node:path';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import { createHash } from 'node:crypto';
import type { CanonicalEvent } from '../../pi-plugins/telemetry-core/src/protocol.ts';
import { otelId } from '../../pi-plugins/telemetry-core/src/otel.ts';
import { digest, writeJson } from './artifacts.ts';
import { REPORT_VERSION, obj, str, num, modelCall, summarizeCalls, measure, combineMeasures, failureReason, fields, type Field, type Pricing } from './report-metrics.ts';
import { renderReport, renderDashboard, csv, bars } from './report-html.ts';
import { publishReport, ensureDashboard } from './report-langfuse.ts';
import { langfuseConfig } from './langfuse.ts';
import { toolAttempts, summarizeTools } from './tool-metrics.ts';

interface TaskRecord { task_id: string; condition_id: string; replicate: number; run_id: string; status: string; manifest: string }
interface Batch { batch_id: string; suite_id: string; status: string; code_version: string; suite_sha256: string; tasks: TaskRecord[] }
export interface Evaluation { resolved: boolean; evaluator: string; scope: string }
export async function readJson(file: string): Promise<unknown> { return JSON.parse(await readFile(file, 'utf8')) as unknown; }
function inside(base: string, path: string) {
  const full = resolve(base, path), rel = relative(base, full);
  if (rel.startsWith('..') || isAbsolute(rel)) throw new Error('Report input escapes batch directory');
  return full;
}
export async function loadPricing(file?: string): Promise<Pricing | undefined> {
  if (!file) return;
  const p = obj(await readJson(file));
  if (!str(p.id) || !str(p.source) || p.currency !== 'USD' || !Object.keys(obj(p.models)).length) throw new Error('Invalid pricing configuration');
  for (const rate of Object.values(obj(p.models))) for (const key of ['input', 'output', 'cache_read', 'cache_write']) if (num(obj(rate)[key]) === null) throw new Error('Pricing requires nonnegative USD rates per million tokens for every bucket');
  return p as unknown as Pricing;
}
async function taskReport(dir: string, record: TaskRecord, pricing?: Pricing) {
  const manifestPath = inside(dir, record.manifest), m = obj(await readJson(manifestPath)), output = dirname(manifestPath);
  const metadata = obj(m.metadata), inputs: Record<string, string> = { [record.manifest]: digest(await readFile(manifestPath)) };
  const events: CanonicalEvent[] = [], seen = new Set<string>();
  let malformed = 0, duplicates = 0;
  const files = (await readdir(output, { recursive: true })).filter(f => (f.startsWith('runner.') || f.startsWith('telemetry/')) && (f.endsWith('.jsonl') || f.endsWith('.jsonl.partial'))).sort();
  for (const file of files) {
    const stream = createReadStream(join(output, file)), hash = createHash('sha256');
    stream.on('data', chunk => hash.update(chunk));
    for await (const line of createInterface({ input: stream, crlfDelay: Infinity })) {
      if (!line.trim()) continue;
      try {
        const e = JSON.parse(line) as CanonicalEvent;
        if (!e.event_id || !e.event_type || e.run_id !== record.run_id) { malformed++; continue; }
        if (seen.has(e.event_id)) { duplicates++; continue; }
        seen.add(e.event_id);
        // Do not copy prompts/tool data into derived reports or retain them in memory.
        if (!e.content_record) events.push(e);
      } catch { malformed++; }
    }
    inputs[relative(dir, join(output, file))] = hash.digest('hex');
  }
  events.sort((a, b) => a.recording_id === b.recording_id ? a.sequence - b.sequence : a.wall_time.localeCompare(b.wall_time));
  const main = [], aux = [];
  for (const event of events) {
    if (event.event_type === 'model_call.completed') main.push(modelCall(event, main.length + 1, pricing));
    else if (['incremental.aux_call.completed', 'incremental.aux_call.failed'].includes(event.event_type)) aux.push(modelCall(event, aux.length + 1, pricing));
  }
  const count = (type: string) => events.filter(e => e.event_type === type).length;
  // Started calls without terminal evidence still count as attempts, with unknown usage.
  for (const [role, calls, expected] of [
    ['main', main, Math.max(count('model_call.started'), num(m.main_calls) ?? 0)],
    ['aux', aux, count('incremental.aux_call.started')],
  ] as const) {
    while (calls.length < expected) calls.push({ role, index: calls.length + 1, model: '', provider: '', status: 'unfinished', wall_time: '',
      values: Object.fromEntries(fields.map(key => [key, null])) as Record<Field, number | null>, issues: ['missing_terminal_evidence'] });
  }
  const failures: Record<string, number> = {};
  for (const e of events.filter(e => e.event_type === 'incremental.capsule.failed')) { const reason = failureReason(e, events); failures[reason] = (failures[reason] ?? 0) + 1; }
  const stages: Record<string, { calls: number; tokens_saved: number; characters_saved: number; duration_ms: number }> = {};
  for (const e of events.filter(e => e.event_type === 'incremental.stage.completed')) {
    const p = obj(e.payload), key = str(p.stage_type), stage = stages[key] ??= { calls: 0, tokens_saved: 0, characters_saved: 0, duration_ms: 0 };
    stage.calls++; stage.tokens_saved += typeof p.tokens_saved === 'number' ? p.tokens_saved : 0;
    stage.characters_saved += typeof p.characters_saved === 'number' ? p.characters_saved : 0; stage.duration_ms += num(p.duration_ms) ?? 0;
  }
  let evaluation: Evaluation | null = null;
  let evidence = m.evaluation;
  for (const name of ['evaluation.json', 'evaluation/result.json']) {
    const evalPath = join(output, name);
    try { evidence = await readJson(evalPath); inputs[relative(dir, evalPath)] = digest(await readFile(evalPath)); break; }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  const ev = obj(evidence);
  if (typeof ev.resolved === 'boolean' && str(ev.evaluator) && str(ev.scope)) evaluation = { resolved: ev.resolved, evaluator: str(ev.evaluator), scope: str(ev.scope) };
  else if (typeof ev.local_success === 'boolean' && str(ev.scope) && typeof ev.official_fail_to_pass === 'object') {
    evaluation = { resolved: ev.local_success, evaluator: 'legacy-swe-module-grader/v1', scope: str(ev.scope) };
  }
  const start = Date.parse(str(m.started_at)), end = Date.parse(str(m.ended_at));
  const attempts = count('incremental.capsule.started'), failed = count('incremental.capsule.failed');
  const compactionKnown = metadata.compaction_enabled === false || (metadata.compaction_enabled === true && obj(obj(m.condition).compaction).telemetry === true && files.length > 0 && malformed === 0);
  const mainSummary = summarizeCalls(main), auxSummary = summarizeCalls(aux);
  const observedTools = toolAttempts(events);
  const fileTools = obj(obj(m.condition).fileTools);
  const toolCoverage = m.telemetry_status === 'complete' && (!fileTools.enabled || fileTools.telemetry === true)
    && files.length > 0 && malformed === 0 && !events.some(e => e.event_type === 'shell_file_tools.feedback_diagnostic') && observedTools.every(a => a.outcome !== 'unknown');
  if (!files.length || malformed) for (const summary of [mainSummary, auxSummary]) for (const field of fields) summary.totals[field].value = null;
  if (metadata.compaction_enabled === true && obj(obj(m.condition).compaction).telemetry !== true) for (const field of fields) auxSummary.totals[field].value = null;
  return { ...record, experiment_id: str(metadata.experiment_id), session_id: str(m.pi_session_id), trace_id: otelId(record.run_id, 32),
    started_at: str(m.started_at), ended_at: str(m.ended_at), duration_ms: Number.isFinite(start) && Number.isFinite(end) ? Math.max(0, end - start) : null,
    metadata: Object.fromEntries(['model', 'provider', 'reasoning', 'temperature_requested', 'config_hash', 'runtime_code_hash', 'image_id', 'compaction_enabled', 'threshold_tokens', 'history_context_tokens', 'file_tools_enabled', 'file_tools_implementation', 'file_tools_mode'].map(k => [k, metadata[k] ?? null])),
    task_fingerprint: digest(JSON.stringify([record.task_id, m.prompt_sha256 ?? null, m.workspace_before ?? null])),
    evaluation, telemetry_status: str(m.telemetry_status), malformed_lines: malformed, duplicate_events: duplicates, inputs,
    evidence_complete: files.length > 0 && malformed === 0 && count('model_call.completed') === m.main_calls,
    main: mainSummary, aux: auxSummary, calls: [...main, ...aux],
    turns: count('turn.started'), user_turns: count('agent.started'),
    tool_calls: events.filter(e => e.event_type === 'tool_call.completed' && e.payload?.invocation_surface !== 'cli').length,
    tool_failures: events.filter(e => e.event_type === 'tool_call.completed' && e.payload?.invocation_surface !== 'cli' && e.payload?.is_error === true).length,
    cli_tool_calls: events.filter(e => e.event_type === 'tool_call.completed' && e.payload?.invocation_surface === 'cli').length,
    cli_tool_failures: events.filter(e => e.event_type === 'tool_call.completed' && e.payload?.invocation_surface === 'cli' && e.payload?.is_error === true).length,
    tool_attempts: observedTools, tool_coverage_complete: toolCoverage, tool_metrics: summarizeTools(observedTools, toolCoverage),
    compression: { known: compactionKnown, attempts, successes: count('incremental.capsule.created'), failures: failed, pending: Math.max(0, attempts - failed - count('incremental.capsule.created')),
      failure_rate: compactionKnown && attempts ? failed / attempts : null, reasons: failures, stages },
    context_estimates: events.filter(e => e.event_type === 'incremental.context_reconstructed').map(e => ({ request: num(e.payload?.request_index), before: num(e.payload?.tokens_before), after: num(e.payload?.tokens_after) })),
  };
}
export type TaskReport = Awaited<ReturnType<typeof taskReport>>;
export function groups(tasks: TaskReport[]) {
  const ids = [...new Set(tasks.map(t => `${t.condition_id}/r${t.replicate}`))];
  return ids.map(id => {
    const rows = tasks.filter(t => `${t.condition_id}/r${t.replicate}` === id), calls = rows.flatMap(t => t.calls);
    const attempts = rows.reduce((n, t) => n + t.compression.attempts, 0), failures = rows.reduce((n, t) => n + t.compression.failures, 0);
    const evaluated = rows.filter(t => t.evaluation !== null).length, solved = rows.filter(t => t.evaluation?.resolved).length;
    const cost = combineMeasures(rows.flatMap(t => [t.main.totals.derived_cost_usd, t.aux.totals.derived_cost_usd]));
    const summarize = (role: 'main' | 'aux') => ({ ...summarizeCalls(calls.filter(c => c.role === role)),
      totals: Object.fromEntries(fields.map(key => [key, combineMeasures(rows.map(t => t[role].totals[key]))])) as ReturnType<typeof summarizeCalls>['totals'] });
    return { id, experiments: [...new Set(rows.map(t => t.experiment_id))], tasks: rows.length, completed: rows.filter(t => t.status === 'completed').length,
      evaluated, solved, solve_rate: evaluated ? solved / evaluated : null,
      main: summarize('main'), aux: summarize('aux'),
      tool_metrics: summarizeTools(rows.flatMap(t => t.tool_attempts), rows.every(t => t.tool_coverage_complete)),
      duration_ms: measure(rows.map(t => t.duration_ms)), compression_attempts: attempts, compression_failures: failures,
      compression_failure_rate: rows.every(t => t.compression.known) && attempts ? failures / attempts : null,
      derived_cost_per_solved_task: evaluated === rows.length && solved && cost.value !== null ? cost.value / solved : null };
  });
}
export function paired(tasks: TaskReport[]) {
  return tasks.filter(t => t.metadata.compaction_enabled === true).map(t => {
    const matches = tasks.filter(r => r.metadata.compaction_enabled === false && r.task_fingerprint === t.task_fingerprint && r.replicate === t.replicate
      && ['model', 'provider', 'reasoning', 'temperature_requested', 'file_tools_enabled', 'file_tools_implementation'].every(k => r.metadata[k] === t.metadata[k]));
    const raw = matches.length === 1 ? matches[0] : undefined;
    const savings = (a: number | null | undefined, b: number | null) => a !== null && a !== undefined && a > 0 && b !== null ? 1 - b / a : null;
    return { task_id: t.task_id, compressed_run: t.run_id, raw_run: raw?.run_id ?? null,
      status: raw ? 'matched' : matches.length ? 'ambiguous_baseline' : 'missing_baseline',
      prompt_savings: savings(raw?.main.totals.prompt_tokens_total.value, t.main.totals.prompt_tokens_total.value),
      main_token_savings: savings(raw?.main.totals.total_tokens.value, t.main.totals.total_tokens.value),
      combined_cost_savings: savings(raw ? measure([raw.main.totals.derived_cost_usd.value, raw.aux.totals.derived_cost_usd.value]).value : null, measure([t.main.totals.derived_cost_usd.value, t.aux.totals.derived_cost_usd.value]).value) };
  });
}
export interface ReportOptions { publish?: boolean; pricing?: Pricing; dashboard?: boolean }
export async function reportBatch(dir: string, options: ReportOptions = {}) {
  const batch = await readJson(join(dir, 'manifest.json')) as Batch;
  if (!batch.batch_id || !Array.isArray(batch.tasks)) throw new Error('Expected a suite batch manifest');
  const tasks: TaskReport[] = [];
  for (const record of batch.tasks) tasks.push(await taskReport(dir, record, options.pricing));
  const report = { version: REPORT_VERSION, batch_id: batch.batch_id, suite_id: batch.suite_id, status: batch.status,
    code_version: batch.code_version, suite_sha256: batch.suite_sha256, pricing: options.pricing ?? null,
    reporter_sha256: digest((await Promise.all(['report.ts', 'report-metrics.ts', 'tool-metrics.ts', 'report-html.ts', 'report-langfuse.ts', '../../shared/usage/pi.ts'].map(f => readFile(join(import.meta.dir, f), 'utf8')))).join('\n')),
    batch_manifest_sha256: digest(await readFile(join(dir, 'manifest.json'))), tasks, groups: groups(tasks), pairs: paired(tasks) };
  await writeJson(join(dir, 'report.json'), report);
  await writeFile(join(dir, 'report.html'), renderReport(report), { mode: 0o600 });
  await writeFile(join(dir, 'report.csv'), csv(tasks), { mode: 0o600 });
  await writeFile(join(dir, 'report-tokens.svg'), bars('Token consumption', report.groups.map(g => ({ label: g.id, values: [g.main.totals.input_tokens.value, g.main.totals.cache_read_tokens.value, g.main.totals.cache_write_tokens.value, g.main.totals.output_tokens.value, g.aux.totals.total_tokens.value] })), ['Main uncached', 'Main cache read', 'Main cache write', 'Main output', 'Aux total']), { mode: 0o600 });
  await writeFile(join(dir, 'report-cost.svg'), bars('Pi estimated USD', report.groups.map(g => ({ label: g.id, values: [g.main.totals.estimated_cost_usd.value, g.aux.totals.estimated_cost_usd.value] })), ['Main', 'Auxiliary']), { mode: 0o600 });
  if (options.publish) {
    try {
      const config = await langfuseConfig();
      const published = await publishReport(report, config);
      const dashboard = options.dashboard ? await ensureDashboard(config) : null;
      await writeJson(join(dir, 'report-publication.json'), { status: 'submitted', ...published, dashboard });
    } catch { console.warn('Langfuse report publication failed; local report retained. Retry with --publish.'); await writeJson(join(dir, 'report-publication.json'), { status: 'failed', message: 'Langfuse publication failed; rerun experiments:report with --publish to retry.' }); }
  }
  return report;
}
export type Report = Awaited<ReturnType<typeof reportBatch>>;
export async function discoverBatches(base: string): Promise<string[]> {
  const found: string[] = [];
  async function walk(dir: string) {
    const entries = await readdir(dir, { withFileTypes: true });
    if (entries.some(e => e.name === 'manifest.json' && e.isFile())) {
      const m = obj(await readJson(join(dir, 'manifest.json')));
      if (str(m.batch_id) && Array.isArray(m.tasks)) { found.push(dir); return; }
    }
    for (const e of entries) if (e.isDirectory() && !['workspace', 'output', 'node_modules', '.git', 'cache'].includes(e.name)) await walk(join(dir, e.name));
  }
  await walk(resolve(base)); return found.sort();
}
export async function dashboard(base: string) {
  const reports: { path: string; report: Report }[] = [];
  for (const dir of await discoverBatches(base)) {
    try { reports.push({ path: relative(base, join(dir, 'report.html')), report: await readJson(join(dir, 'report.json')) as Report }); }
    catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error; }
  }
  await writeFile(join(base, 'report-dashboard.html'), renderDashboard(reports), { mode: 0o600 });
}
if (import.meta.main) {
  try {
    const args = process.argv.slice(2), base = resolve(args[0] ?? 'artifacts/experiments');
    const priceIndex = args.indexOf('--pricing'), pricing = await loadPricing(priceIndex >= 0 ? args[priceIndex + 1] : process.env.PI_REPORT_PRICING);
    const dirs = args.includes('--recursive') ? await discoverBatches(base) : [base];
    for (const dir of dirs) { await reportBatch(dir, { pricing, publish: args.includes('--publish'), dashboard: args.includes('--dashboard') }); console.log(`Report: ${join(dir, 'report.html')}`); if (args.includes('--publish') && obj(await readJson(join(dir, 'report-publication.json'))).status === 'failed') process.exitCode = 1; }
    await dashboard(args.includes('--recursive') ? base : dirname(base));
  } catch (error) { console.error(error instanceof Error ? error.message : 'Reporting failed'); process.exitCode = 1; }
}
