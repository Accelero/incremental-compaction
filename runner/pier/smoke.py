"""Offline contract smoke in a preloaded DeepSWE agent image, without credentials."""
import json
import os
import subprocess
import tempfile
import uuid
from pathlib import Path
from runner.pier.experiment import ROOT, write


def main():
    prepared = json.loads((ROOT / 'artifacts/deepswe/preload/images.json').read_text())
    image = next(iter(prepared['tasks'].values()))['agent']['id']
    suite = json.loads((ROOT / 'configs/experiments/file-tools-parity.json').read_text())
    base = ROOT / 'artifacts/deepswe/smoke'; base.mkdir(parents=True, exist_ok=True)
    folder = Path(tempfile.mkdtemp(dir=base, prefix='run-'))
    config = json.loads((ROOT / 'configs/experiments/deepswe-five-tools.json').read_text())
    toolchains = {'go': 'go version', 'javascript': 'node --version; npm --version',
                  'python': 'python3 --version; python3 -m pytest --version',
                  'rust': 'rustc --version; cargo --version', 'typescript': 'node --version; npm --version'}
    for task in config['tasks']:
        command = ("set -e; export PATH=/opt/pi/bin:/opt/pi/node_modules/.bin:$PATH; "
                   "test ! -e /tests/grader.py; " + toolchains[task['language']])
        versions = subprocess.check_output(['docker', 'run', '--rm', '--network', 'none', '--cpus', '1', '--memory', '2g',
            '--workdir', '/app', prepared['tasks'][task['id']]['agent']['id'], 'bash', '-c', command], text=True)
        write(folder / (task['id'] + '-toolchain.json'), {'task': task['id'], 'versions': versions})
    results = []
    for condition in suite['conditions']:
        workspace = folder / condition['id'] / 'workspace'; workspace.mkdir(parents=True)
        output = workspace.parent / 'output'; output.mkdir()
        (workspace / 'README.txt').write_text('unchanged fixture\n')
        inp = {'task': suite['tasks'][0], 'condition': condition, 'runId': str(uuid.uuid4()),
               'metadata': {'experiment_id': 'deepswe-offline-smoke', 'task_id': 'file-parity', 'condition_id': condition['id']}}
        subprocess.run(['docker', 'run', '--rm', '--network', 'none', '--cpus', '1', '--memory', '2g', '-i',
            '--user', f'{os.getuid()}:{os.getgid()}', '--workdir', '/workspace',
            '-v', f'{workspace}:/workspace', '-v', f'{output}:/output',
            image, 'bash', '-c', 'export PATH=/opt/pi/bin:/opt/pi/node_modules/.bin:$PATH; /opt/pi/bin/bun /opt/pi/runner/src/task.ts'],
            input=json.dumps(inp), text=True, check=True)
        manifest = json.loads((output / 'manifest.json').read_text())
        assert manifest['status'] == 'completed' and manifest['telemetry_status'] == 'complete'
        assert (workspace / 'README.txt').read_text() == 'changed fixture\n'
        events = [json.loads(line) for path in (output / 'telemetry').rglob('*.jsonl') for line in path.read_text().splitlines()]
        tools = [e for e in events if e['event_type'] == 'tool_call.completed']
        edits = [e for e in tools if e['payload']['tool_name'] == 'edit']
        assert len(edits) == 2 and sum(e['payload'].get('is_error', False) for e in edits) == 1
        assert not any(e['event_type'] == 'shell_file_tools.feedback_diagnostic' for e in events)
        results.append({'mode': condition['id'], 'status': 'passed', 'manifest': str(output / 'manifest.json')})
    write(folder / 'smoke.json', {'status': 'passed', 'image': image, 'results': results})
    print(f'Offline DeepSWE container smoke passed: {folder}')


if __name__ == '__main__':
    main()
