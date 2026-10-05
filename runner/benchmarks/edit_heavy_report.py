"""Rebuild the three-condition tool report from canonical evidence and report.json."""
import collections
import csv
import hashlib
import html
import json
from pathlib import Path
import statistics
import sys

import edit_heavy_audit
from edit_heavy_audit import audit_paths

batch = Path(sys.argv[1]).resolve()
audit_paths(batch)
report = json.loads((batch / 'report.json').read_text())
assert len(report['tasks']) == 30
rows = []
audit = []
edit_path_audit = { (r['condition'], r['task_id']): r for r in json.loads((batch / 'edit-path-audit.json').read_text())['tasks'] }
inputs = {'report.json': hashlib.sha256((batch / 'report.json').read_bytes()).hexdigest()}
expected_tools = {'default-pi': {'read', 'bash', 'edit', 'write', 'grep', 'find', 'ls'},
                  'edit-cli': {'read', 'bash', 'write', 'grep', 'find', 'ls'}, 'shell-cli': {'bash'}}
for task in report['tasks']:
    manifest_path = batch / task['manifest']
    manifest = json.loads(manifest_path.read_text())
    condition = manifest['condition']
    assert condition['model'] == 'gpt-6.1-sol' and condition['reasoning'] == 'low'
    assert condition['temperature'] is None and not condition['nativeCompaction'] and not condition['compaction']['enabled']
    assert condition['recordContents'] and not condition['exportContents']
    events = {}
    for file in manifest_path.parent.glob('telemetry/**/*.jsonl'):
        for line in file.read_text().splitlines():
            event = json.loads(line)
            events[event['event_id']] = event
    requests = [e['payload']['body'] for e in events.values() if e['event_type'] == 'model_call.request_content']
    completions = [e for e in events.values() if e['event_type'] == 'tool_call.completed']
    ends = {e.get('correlation', {}).get('tool_call_id'): e for e in completions}
    starts = {e.get('correlation', {}).get('tool_call_id') for e in events.values() if e['event_type'] == 'tool_call.started'}
    cli = [e for e in completions if e['payload'].get('invocation_surface') == 'cli']
    diagnostic_count = sum(e['event_type'] == 'shell_file_tools.feedback_diagnostic' for e in events.values())
    request_settings = bool(requests) and all(r.get('model') == 'gpt-6.1-sol' and r.get('reasoning', {}).get('effort') == 'low' and 'temperature' not in r for r in requests)
    surface_verified = bool(requests) and all({t['name'] for t in r.get('tools', [])} == expected_tools[task['condition_id']] for r in requests)
    parent_verified = all(e.get('correlation', {}).get('parent_tool_call_id') in ends and ends[e['correlation']['parent_tool_call_id']]['payload'].get('tool_name') == 'bash' for e in cli)
    audit_row = {'task_id': task['task_id'], 'condition': task['condition_id'], 'run_id': task['run_id'],
                 'model_requests': len(requests), 'request_settings_verified': request_settings,
                 'tool_surface_verified': surface_verified, 'capsule_count': manifest['capsule_count'], 'tool_starts': len(starts), 'tool_completions': len(ends),
                 'cli_operations': len(cli), 'cli_parent_correlations_verified': parent_verified,
                 'socket_diagnostics': diagnostic_count, 'auxiliary_calls': task['aux']['calls'],
                 'telemetry_status': manifest['telemetry_status'], 'export_status': manifest.get('export_status')}
    assert task['aux']['calls'] == 0 and manifest['capsule_count'] == 0
    audit.append(audit_row)
    edits = [a for a in task['tool_attempts'] if a['tool'] == 'edit' and not a['synthetic']]
    failures = sum(a['outcome'] == 'error' for a in edits)
    success = sum(a['outcome'] == 'success' for a in edits)
    durations = [a['duration_ms'] for a in edits if a['duration_ms'] is not None]
    changed = [name for name, checksum in manifest['workspace_before'].items() if manifest['workspace_after'].get(name) != checksum]
    verified = task['tool_coverage_complete'] and surface_verified and request_settings and parent_verified and diagnostic_count == 0
    rows.append({'task_id': task['task_id'], 'condition': task['condition_id'], 'run_id': task['run_id'],
                 'status': task['status'], 'resolved': bool(task['evaluation'] and task['evaluation']['resolved']),
                 'task_seconds': task['duration_ms'] / 1000 if task['duration_ms'] is not None else None,
                 'model_requests': len(requests), 'model_tool_calls': task['tool_calls'], 'model_tool_errors': task['tool_failures'],
                 'cli_operations': task['cli_tool_calls'], 'cli_errors': task['cli_tool_failures'],
                 'edits': len(edits), 'edit_successes': success, 'edit_errors': failures,
                 'edit_unknown': sum(a['outcome'] == 'unknown' for a in edits),
                 'edit_failure_rate': failures / (success + failures) if verified and success + failures else None,
                 'edit_mean_ms': statistics.mean(durations) if durations else None,
                 'edit_median_ms': statistics.median(durations) if durations else None,
                 'edit_operation_ms': durations, 'changed_existing_files': changed,
                 'editor_path_audit': edit_path_audit[(task['condition_id'], task['task_id'])],
                 'tool_coverage_verified': verified, 'tool_metrics': task['tool_metrics'],
                 'native_tool_counts': dict(collections.Counter(e['payload']['tool_name'] for e in completions if e['payload'].get('invocation_surface') != 'cli')),
                 'evaluation': task['evaluation']})
    inputs.update(task['inputs'])
assert len({json.loads((batch / t['manifest']).read_text())['container_image_id'] for t in report['tasks']}) == 1
for task_id in {r['task_id'] for r in report['tasks']}:
    matched = [t for t in report['tasks'] if t['task_id'] == task_id]
    assert len(matched) == 3 and len({t['task_fingerprint'] for t in matched}) == 1
aggregates = []
for condition in expected_tools:
    subset = [r for r in rows if r['condition'] == condition]
    total = lambda key: sum(r[key] for r in subset)
    success, failures = total('edit_successes'), total('edit_errors')
    covered = all(r['tool_coverage_verified'] for r in subset)
    aggregates.append({'condition': condition, 'runs': len(subset), 'completed': sum(r['status'] == 'completed' for r in subset),
                       'resolved': total('resolved'), 'task_seconds': total('task_seconds'), 'model_requests': total('model_requests'),
                       'model_tool_calls': total('model_tool_calls'), 'model_tool_errors': total('model_tool_errors'),
                       'cli_operations': total('cli_operations'), 'cli_errors': total('cli_errors'),
                       'edits': total('edits'), 'edit_successes': success, 'edit_errors': failures, 'edit_unknown': total('edit_unknown'),
                       'edit_failure_rate': failures / (success + failures) if covered and success + failures else None,
                       'tool_coverage_verified': covered,
                       'runs_with_unattributed_existing_file_changes': sum(bool(r['editor_path_audit']['changes_without_successful_editor_event']) for r in subset)})
inputs['edit-path-audit.json'] = hashlib.sha256((batch / 'edit-path-audit.json').read_bytes()).hexdigest()
for p in sorted((batch / 'benchmark-input').rglob('*')):
    if p.is_file(): inputs[str(p.relative_to(batch))] = hashlib.sha256(p.read_bytes()).hexdigest()
notes = [
    'One bash-only Sphinx class-property run appended to two existing test files using cat rather than the editor, despite the instruction. All implementation changes have successful editor events. The edit-path audit identifies the two files; tool rates describe observed editor calls, not every file mutation.',
    'The bash-only class-property task had two edit execution errors: ambiguous_match and overlapping_edits. It recovered and passes the held-out tests. Default and editor-only runs have no edit execution errors.',
    'Ten matched tasks, one run per condition: Falcon plus nine SWE-bench Verified issues chosen for reference fixes changing three to six implementation files. Successful agent fixes may need fewer files.',
    'Default Pi exposes seven native tools. Edit CLI retains read/write/grep/find/ls/bash and removes only native edit, with CLI editing guidance. Shell CLI exposes only bash. Both CLIs use the same installed Pi editor algorithm.',
    'GPT-6.1 Sol low via Codex subscription, provider-default sampling, 1200-second limits, fresh source snapshots, all compaction disabled, no Luna calls, local-only telemetry and reports.',
    'Grading uses pinned held-out selected test modules and the local Falcon v3 contract. Every original snapshot fails the feature control and its reference passes; Falcon uses the previously saved passing patch. These are not official SWE-bench scores.',
    'Edit execution failures, parent bash failures and task correctness are distinct. Failed tests can trigger further successful edits; that is not an edit-execution error.',
    'Model-visible calls and nested CLI operations are separate populations; batching may group multiple edits under one bash call.',
    'Native and CLI edit timing boundaries differ. CLI operation time excludes Node/import startup and completion acknowledgement; parent bash includes startup, feedback and any other commands. Mean edit milliseconds are descriptive, not a speed benchmark.',
    'Failure rates use summed successes/errors and are unknown where coverage is incomplete. Socket feedback is best-effort; absence of a diagnostic cannot prove unobserved shell behavior.',
    'Sequential execution avoids concurrent benchmark load but fixed condition order does not control temporal effects. Ten tasks with no repeat per condition cannot establish a general causal advantage.',
    'Public API-equivalent cost estimates are not subscription charges. Evidence hashes, source revisions, configuration, code revision, image identity and reporter source accompany the report.'
]
(batch / 'runtime-verification.json').write_text(json.dumps({'tasks': audit}, indent=2) + '\n')
inputs['runtime-verification.json'] = hashlib.sha256((batch / 'runtime-verification.json').read_bytes()).hexdigest()
provenance = batch / 'benchmark-input/analysis-provenance.json'
analysis_revision = json.loads(provenance.read_text()).get('analysis_code_version') if provenance.exists() else None
data = {'analysis_code_version': analysis_revision, 'version': 'tool-performance-report/v2', 'batch_id': report['batch_id'], 'code_version': report['code_version'],
        'suite_sha256': report['suite_sha256'], 'reporter_sha256': hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
        'auditor_sha256': hashlib.sha256(Path(edit_heavy_audit.__file__).read_bytes()).hexdigest(),
        'inputs': inputs, 'aggregates': aggregates, 'tasks': rows, 'notes': notes}
(batch / 'tool-performance.json').write_text(json.dumps(data, indent=2) + '\n')
columns = ['task_id', 'condition', 'status', 'resolved', 'task_seconds', 'model_requests', 'model_tool_calls', 'model_tool_errors', 'cli_operations', 'cli_errors', 'edits', 'edit_errors', 'edit_unknown', 'edit_failure_rate', 'edit_mean_ms', 'tool_coverage_verified']
with (batch / 'tool-performance.csv').open('w') as output:
    writer = csv.DictWriter(output, fieldnames=columns, extrasaction='ignore'); writer.writeheader(); writer.writerows(rows)

def table(records, fields):
    labels = {'condition': 'Condition', 'completed': 'Completed', 'resolved': 'Tasks passed', 'task_seconds': 'Time (s)', 'model_requests': 'Model requests', 'model_tool_calls': 'Model tool calls', 'model_tool_errors': 'Tool errors', 'cli_operations': 'CLI operations', 'edits': 'Edit calls', 'edit_errors': 'Edit errors', 'edit_failure_rate': 'Edit error rate', 'tool_coverage_verified': 'Event coverage', 'runs_with_unattributed_existing_file_changes': 'Editor bypasses', 'task_id': 'Task', 'edit_mean_ms': 'Mean edit ms'}
    def display(row, field):
        value = row[field]
        if field == 'edit_failure_rate' and value is not None:
            return f'{value * 100:.2f}%'
        if field == 'resolved' and isinstance(value, bool):
            return 'pass' if value else 'fail'
        return str(round(value, 2) if isinstance(value, float) else value)
    return '<table><thead><tr>' + ''.join('<th>'+html.escape(labels.get(f, f))+'</th>' for f in fields) + '</tr></thead><tbody>' + ''.join('<tr>'+''.join('<td>'+html.escape(display(r, f))+'</td>' for f in fields)+'</tr>' for r in records) + '</tbody></table>'
page = '<!doctype html><html lang="en"><meta charset="utf-8"><title>Ten-task Pi editing benchmark</title><style>body{font:15px system-ui;max-width:1500px;margin:36px auto;padding:0 20px;color:#222}table{border-collapse:collapse;width:100%;margin:20px 0}th,td{border:1px solid #ccc;padding:8px;text-align:left}th{background:#edf3f8}li{margin:10px 0}</style><h1>Ten-task Pi editing benchmark</h1><p>GPT-6.1 Sol low · Codex subscription · compaction disabled · 30 runs</p>'
page += table(aggregates, ['condition','completed','resolved','task_seconds','model_requests','model_tool_calls','model_tool_errors','cli_operations','edits','edit_errors','edit_failure_rate','tool_coverage_verified','runs_with_unattributed_existing_file_changes'])
page += '<h2>Matched task results</h2>'+table(sorted(rows,key=lambda r:(r['task_id'],list(expected_tools).index(r['condition']))), ['task_id','condition','resolved','task_seconds','model_requests','model_tool_calls','edits','edit_errors','edit_mean_ms'])
page += '<ul>'+''.join('<li>'+html.escape(n)+'</li>' for n in notes)+'</ul><p>Runtime code: '+html.escape(report['code_version'])+' · <a href="report.html">Full report</a> · <a href="tool-performance.json">Metrics and hashes</a> · <a href="tool-performance.csv">CSV</a> · <a href="runtime-verification.json">Runtime verification</a> · <a href="render-tool-performance.py">Rebuild script</a></p></html>'
(batch / 'tool-performance.html').write_text(page)
print(json.dumps(aggregates, indent=2))
