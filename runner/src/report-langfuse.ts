import type { Report, TaskReport } from './report.ts';
import { digest } from './artifacts.ts';
import { REPORT_VERSION, failureReasons, measure } from './report-metrics.ts';
interface Connection { url: string; headers: Record<string, string> }
async function request(config: Connection, path: string, method = 'GET', body?: unknown): Promise<unknown> {
  const response = await fetch(new URL(path, config.url), { method, headers: { ...config.headers, 'Content-Type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }), signal: AbortSignal.timeout(10000), redirect: 'error' });
  if (!response.ok) throw new Error(`Langfuse reporting API: HTTP ${response.status}`);
  const text = await response.text(); return text ? JSON.parse(text) as unknown : null;
}
export function scores(task: TaskReport, report: Report) {
  const values: Record<string, number | null> = {
    main_requests: task.main.calls, auxiliary_requests: task.aux.calls, pi_turns: task.turns, user_turns: task.user_turns,
    tool_calls: task.tool_calls, tool_failures: task.tool_failures, cli_tool_calls: task.cli_tool_calls, cli_tool_failures: task.cli_tool_failures, task_duration_ms: task.duration_ms,
    context_mean_tokens: task.main.context.mean, context_max_tokens: task.main.context.max, context_p95_tokens: task.main.context.p95,
    context_missing_calls: task.main.context.missing, usage_issue_calls: task.main.usage_issue_calls + task.aux.usage_issue_calls,
    compression_attempts: task.compression.known ? task.compression.attempts : null,
    compression_failures: task.compression.known ? task.compression.failures : null,
    compression_failure_rate: task.compression.failure_rate,
    resolved: task.evaluation === null ? null : Number(task.evaluation.resolved),
    derived_cost_usd: report.pricing ? measure([task.main.totals.derived_cost_usd.value, task.aux.totals.derived_cost_usd.value]).value : null,
  };
  for (const reason of failureReasons) values[`failure_${reason}`] = task.compression.known ? task.compression.reasons[reason] ?? 0 : null;
  for (const [name, stage] of Object.entries(task.compression.stages)) values[`stage_${name}_estimated_tokens_saved`] = stage.tokens_saved;
  return Object.entries(values).filter((entry): entry is [string, number] => entry[1] !== null).map(([name, value]) => ({
    id: digest(`${REPORT_VERSION}:${task.run_id}:${name}:${name === 'derived_cost_usd' ? digest(JSON.stringify(report.pricing)) : ''}`),
    traceId: task.trace_id, observationId: digest(`${task.run_id}:task`).slice(0, 16), name: `report.${name}`, value, dataType: 'NUMERIC', environment: 'experiment',
    comment: `${REPORT_VERSION}; compression gains estimated; cost derived only with explicit pricing.`,
    metadata: { batch_id: report.batch_id, experiment_id: task.experiment_id, condition_id: task.condition_id, replicate: task.replicate,
      task_id: task.task_id, run_id: task.run_id, pi_session_id: task.session_id, report_version: REPORT_VERSION, task_started_at: task.started_at,
      pricing_id: report.pricing?.id ?? null, pricing_sha256: report.pricing ? digest(JSON.stringify(report.pricing)) : null,
      evaluator: task.evaluation?.evaluator ?? null, evaluation_scope: task.evaluation?.scope ?? null },
  }));
}
export async function publishReport(report: Report, config: Connection) {
  let count = 0;
  // Upsert stable IDs: rebuilding a report never creates duplicate score samples.
  for (const task of report.tasks) for (const score of scores(task, report)) { await request(config, '/api/public/scores', 'POST', score); count++; }
  return { scores: count, report_version: REPORT_VERSION };
}
interface Named { id: string; name: string }
async function list<T>(config: Connection, path: string): Promise<T[]> {
  const result: T[] = [];
  for (let page = 1; ; page++) {
    const body = await request(config, `${path}?page=${page}&limit=100`) as { data: T[]; meta?: { totalPages?: number } };
    result.push(...body.data);
    if (page >= (body.meta?.totalPages ?? 1)) break;
  }
  return result;
}
export const widgetDefinitions = [
  ['Mean task context', 'context_mean_tokens', 'avg', 'LINE_TIME_SERIES'],
  ['Maximum context', 'context_max_tokens', 'max', 'LINE_TIME_SERIES'],
  ['Compression attempts', 'compression_attempts', 'sum', 'BAR_TIME_SERIES'],
  ['Compression failures', 'compression_failures', 'sum', 'BAR_TIME_SERIES'],
  ['Main requests by task', 'main_requests', 'avg', 'VERTICAL_BAR'],
  ['Auxiliary requests by task', 'auxiliary_requests', 'avg', 'VERTICAL_BAR'],
  ['Task duration (ms)', 'task_duration_ms', 'avg', 'LINE_TIME_SERIES'],
  ['Solved fraction among evaluated tasks', 'resolved', 'avg', 'LINE_TIME_SERIES'],
  ['Invalid JSON failures', 'failure_invalid_json', 'sum', 'BAR_TIME_SERIES'],
  ['Block count failures', 'failure_block_count_mismatch', 'sum', 'BAR_TIME_SERIES'],
] as const;
export async function ensureDashboard(config: Connection) {
  const prefix = '/api/public/unstable', name = 'Incremental Compaction · experiment reports v1';
  const dashboards = await list<Named>(config, `${prefix}/dashboards`);
  let dashboard = dashboards.find(d => d.name === name);
  if (!dashboard) dashboard = await request(config, `${prefix}/dashboards`, 'POST', { name,
    description: 'Derived task scores. Time charts use score publication time (backfilled reports appear when published). Use Experiments for condition comparisons; local report-dashboard.html orders by original execution. Overall failure rate = sum failures / sum attempts, not mean task rates.' }) as Named;
  const current = await request(config, `${prefix}/dashboards/${dashboard.id}`) as { definition: { widgets: { widgetId?: string }[] } };
  const widgets = await list<Named>(config, `${prefix}/dashboard-widgets`);
  for (const [index, [label, metric, agg, chartType]] of widgetDefinitions.entries()) {
    const widgetName = `IC report v1 · ${label}`;
    let widget = widgets.find(w => w.name === widgetName);
    if (!widget) widget = await request(config, `${prefix}/dashboard-widgets`, 'POST', { name: widgetName,
      description: `Derived from immutable JSONL. report.${metric}; score publication time.`, view: 'scores-numeric',
      dimensions: chartType === 'VERTICAL_BAR' ? [{ field: 'traceName' }] : [], metrics: [{ measure: 'value', agg }],
      filters: [{ column: 'name', type: 'string', operator: '=', value: `report.${metric}` }], chartType }) as Named;
    if (!current.definition.widgets.some(w => w.widgetId === widget.id)) await request(config, `${prefix}/dashboards/${dashboard.id}/placements`, 'POST', {
      type: 'widget', id: digest(`ic-report:${metric}`).slice(0, 24), widgetId: widget.id, x: index % 2 * 6, y: Math.floor(index / 2) * 6, width: 6, height: 6,
    });
  }
  const native = [ ['Provider token usage by model', 'totalTokens'], ['Catalog-estimated cost by model (USD)', 'totalCost'], ['Mean generation latency (ms)', 'latency'] ];
  for (const [offset, [label, metric]] of native.entries()) {
    const widgetName = `IC report v1 · ${label}`;
    let widget = widgets.find(w => w.name === widgetName);
    if (!widget) widget = await request(config, `${prefix}/dashboard-widgets`, 'POST', { name: widgetName, description: 'Original OTEL generations only. No duplicate report observations. Cost reflects exported catalog estimates, not invoices.',
      view: 'observations', dimensions: [{ field: 'providedModelName' }], metrics: [{ measure: metric, agg: metric === 'latency' ? 'avg' : 'sum' }],
      filters: [{ column: 'type', type: 'stringOptions', operator: 'any of', value: ['GENERATION'] }, { column: 'environment', type: 'string', operator: '=', value: 'experiment' }], chartType: 'BAR_TIME_SERIES' }) as Named;
    const index = widgetDefinitions.length + offset;
    if (!current.definition.widgets.some(w => w.widgetId === widget.id)) await request(config, `${prefix}/dashboards/${dashboard.id}/placements`, 'POST', {
      type: 'widget', id: digest(`ic-report:native:${metric}`).slice(0, 24), widgetId: widget.id, x: index % 2 * 6, y: Math.floor(index / 2) * 6, width: 6, height: 6,
    });
  }
  return { id: dashboard.id, name: dashboard.name };
}
