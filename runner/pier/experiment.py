"""Local DeepSWE/Pier experiment control plane. Never invokes remote CI."""
import argparse
import asyncio
import base64
import hashlib
import json
import shutil
import subprocess
import tarfile
import time
import tempfile
import tomllib
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
CONFIG = ROOT / 'configs/experiments/deepswe-five-tools.json'


def write(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + '.partial')
    tmp.write_text(json.dumps(value, indent=2) + '\n'); tmp.chmod(0o600)
    tmp.replace(path)


def digest(path):
    return hashlib.sha256(path.read_bytes()).hexdigest()


def revision(path):
    return subprocess.check_output(['git', '-C', str(path), 'rev-parse', 'HEAD'], text=True).strip()


def condition(config, mode, timeout):
    original = json.loads((ROOT / 'configs/experiments/file-tools-edit-heavy.json').read_text())['conditions'][0]
    result = {**original, 'id': mode, 'provider': config['provider'], 'model': config['model'],
              'reasoning': config['reasoning'], 'temperature': config['temperature'],
              'timeoutSeconds': timeout, 'recordContents': True, 'exportContents': False,
              'nativeCompaction': config['native_compaction']}
    result.pop('fileTools', None)
    result['compaction']['enabled'] = False
    if mode != 'default-pi':
        result['fileTools'] = {'enabled': True, 'implementation': 'pi_builtin', 'telemetry': True,
                              'mode': 'edit_only' if mode == 'edit-only-cli' else 'bash_only'}
    return result


def prepare(args, config):
    private = ROOT / 'docker/.secrets/deepswe-pi'
    private.mkdir(parents=True, exist_ok=True); private.chmod(0o700)
    # Only import when absent; preserve refreshes between invocations.
    if not (private / 'auth.json').exists():
        source = json.loads(Path(args.codex_auth).expanduser().read_text())
        tokens = source['tokens']; access = tokens['access_token']
        payload = json.loads(base64.urlsafe_b64decode(access.split('.')[1] + '==='))
        account = tokens.get('account_id') or payload['https://api.openai.com/auth']['chatgpt_account_id']
        write(private / 'auth.json', {'openai-codex': {'type': 'oauth', 'access': access,
            'refresh': tokens['refresh_token'], 'expires': payload['exp'] * 1000, 'accountId': account}})
    model = json.loads((ROOT / 'configs/experiments/codex-models.json').read_text())
    if model['id'] != config['model']:
        raise ValueError('Provide a matching pinned Pi model definition')
    write(private / 'models.json', {'providers': {'openai-codex': {'models': [model]}}})
    bundle = Path(args.bundle).resolve(); bundle.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.TemporaryDirectory(prefix='deepswe-runtime-') as directory:
        stage = Path(directory)
        for name in ['pi-plugins', 'shared', 'node_modules']:
            shutil.copytree(ROOT / name, stage / name, symlinks=True, ignore=shutil.ignore_patterns('__pycache__', '.env', '.secrets'))
        for name in ['src', 'fixtures']:
            shutil.copytree(ROOT / 'runner' / name, stage / 'runner' / name)
        for name in ['package.json', 'bun.lock']:
            shutil.copy2(ROOT / name, stage / name)
        (stage / 'bin').mkdir()
        for name in ['node', 'bun']:
            shutil.copy2(getattr(args, name), stage / 'bin' / name)
            (stage / 'bin' / name).chmod(0o755)
        with tarfile.open(bundle, 'w:gz') as archive:
            for child in sorted(stage.iterdir()):
                archive.add(child, arcname=child.name)
    hashes = {}
    for directory in ['runner', 'pi-plugins', 'shared', 'configs']:
        for path in sorted((ROOT / directory).rglob('*')):
            if path.is_file() and '__pycache__' not in path.parts and 'node_modules' not in path.parts:
                hashes[str(path.relative_to(ROOT))] = digest(path)
    write(bundle.with_suffix('.manifest.json'), {'sha256': digest(bundle), 'source_revision': revision(ROOT),
        'source_hashes': hashes, 'node': subprocess.check_output([args.node, '--version'], text=True).strip(),
        'bun': subprocess.check_output([args.bun, '--version'], text=True).strip()})
    print(f'Prepared runtime {bundle}; credentials stored separately in docker/.secrets/deepswe-pi', flush=True)


def validate_tasks(config, benchmark):
    if revision(benchmark) != config['benchmark_revision']:
        raise ValueError('Benchmark revision does not match experiment configuration')
    for task in config['tasks']:
        path = benchmark / 'tasks' / task['id']
        if digest(path / 'task.toml') != task['task_sha256'] or digest(path / 'instruction.md') != task['prompt_sha256']:
            raise ValueError(f'Task or prompt changed: {task["id"]}')
        data = tomllib.loads((path / 'task.toml').read_text())
        if data['verifier']['environment_mode'] != 'separate':
            raise ValueError('Separate official verifier required')


def provider_failed_trials(batch, config, allow_running=False):
    """Select interrupted provider attempts, never ordinary failed benchmark grades."""
    state = json.loads((batch / 'manifest.json').read_text())
    active = state['status'] == 'running' or any(t['status'] == 'running' for t in state['tasks'])
    if active and not allow_running:
        raise ValueError('Wait for the source batch to finish before retrying')
    if active and {(t['task_id'], t['condition_id']) for t in state['tasks']} != {
            (task['id'], mode) for task in config['tasks'] for mode in config['modes']}:
        raise ValueError('Live retries require every original trial to have started')
    if json.loads((batch / 'experiment.json').read_text()) != config:
        raise ValueError('Retries require the original experiment configuration')
    selected = {}
    for item in state['tasks']:
        if item['status'] != 'failed':
            continue
        output = (batch / item['manifest']).parent
        manifest = json.loads((output / 'manifest.json').read_text())
        if manifest['status'] != 'failed':
            continue
        failed = False
        for file in (output / 'telemetry').rglob('*.jsonl'):
            for line in file.read_text().splitlines():
                event = json.loads(line)
                payload = event.get('payload', {})
                if (event.get('event_type') == 'model_call.completed'
                        and payload.get('status') == 'error' and payload.get('provider_error')):
                    failed = True
        if failed:
            selected[(item['task_id'], item['condition_id'])] = item
    if not selected:
        raise ValueError('No provider-failed trials to retry')
    return state, selected


def cpu_set(value):
    result = set()
    for part in value.split(','):
        if not part:
            continue
        ends = part.split('-')
        result.update(range(int(ends[0]), int(ends[-1]) + 1))
    return result


async def occupied_cpu_set(cpuset):
    process = await asyncio.create_subprocess_exec('docker', 'ps', '-q', stdout=asyncio.subprocess.PIPE)
    output, _ = await process.communicate()
    if process.returncode:
        raise RuntimeError('Cannot inspect active containers before allocating a retry slot')
    ids = output.decode().split()
    if not ids:
        return False
    process = await asyncio.create_subprocess_exec('docker', 'inspect', '--format', '{{.HostConfig.CpusetCpus}}',
        *ids, stdout=asyncio.subprocess.PIPE, stderr=asyncio.subprocess.DEVNULL)
    output, _ = await process.communicate()
    if process.returncode:
        return True  # A container may have disappeared between ps and inspect; poll again.
    requested = cpu_set(cpuset)
    return any(requested & cpu_set(line) for line in output.decode().splitlines())


async def run(args, config):
    from pier.models.trial.config import TrialConfig
    from pier.trial.trial import Trial
    benchmark = Path(args.benchmark).resolve()
    validate_tasks(config, benchmark)
    import pier
    if revision(Path(pier.__file__).resolve().parents[2]) != config['pier_revision']:
        raise ValueError('Pier revision does not match experiment configuration')
    retry_source = Path(args.retry_failed_from).resolve() if args.retry_failed_from else None
    if args.wait_for_free_slots and not (retry_source or args.resume):
        raise ValueError('--wait-for-free-slots is only supported for retry batches')
    retry_state, retry_trials = provider_failed_trials(retry_source, config, args.wait_for_free_slots) if retry_source else (None, {})
    bundle = retry_source / 'pi-runtime.tar.gz' if retry_source else Path(args.bundle).resolve()
    provenance = retry_state['runtime'] if retry_state else json.loads(bundle.with_suffix('.manifest.json').read_text())
    if provenance['sha256'] != digest(bundle):
        raise ValueError('Runtime bundle checksum mismatch')
    batch = Path(args.batch).resolve() if args.batch else ROOT / 'artifacts/experiments' / f'batch-{uuid.uuid4()}'
    exists = (batch / 'manifest.json').exists()
    if exists and not args.resume:
        raise ValueError('Use a new batch directory, or --resume to continue a stopped batch')
    if args.resume and not exists:
        raise ValueError('Cannot resume a missing batch')
    batch.mkdir(parents=True, exist_ok=True)
    batch_id = batch.name
    if args.resume:
        state = json.loads((batch / 'manifest.json').read_text())
        if state['status'] == 'running':
            raise ValueError('The batch is still running; do not start a second controller')
        if json.loads((batch / 'experiment.json').read_text()) != config:
            raise ValueError('Resume requires the original experiment configuration')
        if state.get('retry_source'):
            retry_source = Path(state['retry_source']['path'])
            args.wait_for_free_slots = state['retry_source'].get('wait_for_free_slots', False)
            retry_state, retry_trials = provider_failed_trials(retry_source, config, args.wait_for_free_slots)
            if {item['run_id'] for item in retry_trials.values()} != set(state['retry_source']['run_ids']):
                raise ValueError('Retry selection changed since the batch started')
        resume_dir = batch / 'resumes' / uuid.uuid4().hex
        write(resume_dir / 'previous-manifest.json', state)
        provenance = state['runtime']; bundle = batch / 'pi-runtime.tar.gz'
        if digest(bundle) != provenance['sha256']:
            raise ValueError('Archived runtime changed')
        prepared = json.loads((batch / 'images.json').read_text())
        source_directory = resume_dir / 'host-source'
        state.setdefault('resumes', []).append(str(resume_dir.relative_to(batch)))
        state['status'] = 'running'
    else:
        state = {'version': 1, 'batch_id': batch_id, 'suite_id': config['id'], 'status': 'running',
            'code_version': revision(ROOT), 'suite_sha256': digest(Path(args.config)), 'benchmark_revision': config['benchmark_revision'],
            'pier_revision': config['pier_revision'], 'runtime': provenance,
            'host_source_hashes': {str(p.relative_to(ROOT)): digest(p) for p in (ROOT / 'runner/pier').glob('*') if p.is_file()}, 'tasks': []}
        write(batch / 'experiment.json', config)
        prepared = json.loads(((retry_source or (ROOT / 'artifacts/deepswe/preload')) / 'images.json').read_text())
        if prepared['runtime_sha256'] != provenance['sha256']:
            raise ValueError('Preload images again: runtime changed')
        write(batch / 'images.json', prepared)
        shutil.copy2(bundle, batch / 'pi-runtime.tar.gz')
        bundle = batch / 'pi-runtime.tar.gz'
        source_directory = batch / 'host-source'
        if retry_state:
            write(batch / 'retry-source-manifest.json', retry_state)
            state['retry_source'] = {'batch_id': retry_state['batch_id'], 'path': str(retry_source),
                'manifest_sha256': digest(batch / 'retry-source-manifest.json'),
                'wait_for_free_slots': args.wait_for_free_slots,
                'run_ids': [item['run_id'] for item in retry_trials.values()]}
    images = batch / 'images.json'
    experiments = {mode: str(uuid.uuid4()) for mode in config['modes']}
    for item in state['tasks']:
        recorded = json.loads((batch / item['manifest']).read_text())
        experiments[item['condition_id']] = recorded['metadata']['experiment_id']
    for source in (ROOT / 'runner/pier').glob('*'):
        if source.is_file():
            source_directory.mkdir(parents=True, exist_ok=True)
            shutil.copy2(source, source_directory / source.name)
    print(f'Batch: {batch}', flush=True)
    ids = [entry[k]['id'] for entry in prepared['tasks'].values() for k in ('agent', 'verifier')] + [prepared['proxy']['id']]
    subprocess.run(['docker', 'image', 'inspect', *ids], stdout=subprocess.DEVNULL, check=True)
    groups = {}
    for line in subprocess.check_output(['lscpu', '-p=CPU,CORE,SOCKET'], text=True).splitlines():
        if not line.startswith('#'):
            cpu, core, socket = map(int, line.split(','))
            groups.setdefault((socket, core), []).append(cpu)
    physical = list(groups.values())
    available = physical[2:]  # Keep two whole physical cores, including SMT siblings, free.
    total_bytes = int(subprocess.check_output(['docker', 'info', '--format', '{{.MemTotal}}'], text=True))
    slots = min(len(available) // 2, (total_bytes - 6 * 1024**3) // (8 * 1024**3), 3)
    if slots < 1:
        raise ValueError('Insufficient resources after host reserve')
    cpusets = [','.join(map(str, available[i*2] + available[i*2+1])) for i in range(slots)]
    state['resources'] = {'concurrency': slots, 'cpus_per_trial': 2, 'memory_mb_per_trial': 8192,
        'cpusets': cpusets, 'reserved_cpus': physical[:2], 'host_memory_reserve_bytes': 6 * 1024**3}
    write(batch / 'manifest.json', state)
    print(f'Parallel slots: {slots}; CPU sets: {cpusets}', flush=True)
    relay = await asyncio.create_subprocess_exec(args.bun, str(ROOT / 'runner/pier/relay.ts'), str(batch), cwd=ROOT)
    async def run_one(task, mode, cpuset):
        previous = next((item for item in state['tasks'] if item['task_id'] == task['id'] and item['condition_id'] == mode), None)
        if previous:
            recorded = json.loads((batch / previous['manifest']).read_text())
            if recorded.get('main_calls') and recorded.get('evaluation') and recorded['status'] != 'running':
                print(f'Preserving completed trial {mode}: {task["id"]}', flush=True)
                return
            raise ValueError('Existing trial lacks a completed grade; recover its verifier before resuming')
        run_key = str(uuid.uuid4())
        credentials = ROOT / 'docker/.secrets/deepswe-pi/trials' / run_key
        credentials.mkdir(parents=True, exist_ok=True); credentials.chmod(0o700)
        for name in ['auth.json', 'models.json']:
            shutil.copy2(ROOT / 'docker/.secrets/deepswe-pi' / name, credentials / name)
        task_dir = benchmark / 'tasks' / task['id']
        spec = tomllib.loads((task_dir / 'task.toml').read_text())
        timeout = int(spec['agent']['timeout_sec'])
        run_id = str(uuid.uuid4()); trial_name = f'{batch_id[-8:]}-{mode}-{task["id"]}'
        relative = Path('pier') / trial_name / 'agent/pi-output/manifest.json'
        item = {'task_id': task['id'], 'condition_id': mode, 'replicate': 1, 'run_id': run_id,
                'status': 'running', 'manifest': str(relative)}
        state['tasks'].append(item); write(batch / 'manifest.json', state)
        metadata = {'batch_id': batch_id, 'experiment_id': experiments[mode],
            'experiment_name': f'{config["id"]}/{mode}/r1/{batch_id[-8:]}', 'dataset_id': config['id'],
            'task_id': task['id'], 'condition_id': mode, 'replicate': 1, 'code_version': state['code_version'],
            'provider': config['provider'], 'model': config['model'], 'reasoning': config['reasoning'],
            'compaction_enabled': False, 'native_compaction': config['native_compaction'],
            'benchmark_revision': config['benchmark_revision'], 'pier_revision': config['pier_revision'],
            'source_revision': task['base_commit'], 'image': task['image'], 'runtime_bundle_sha256': provenance['sha256'],
            'timeout_seconds': timeout, 'temperature_requested': None}
        original = retry_trials.get((task['id'], mode))
        if original:
            metadata.update({'retry_of_run_id': original['run_id'],
                'retry_of_batch_id': retry_state['batch_id'], 'retry_reason': 'provider_error'})
        inp = {'task': {'id': task['id'], 'repo': '/app', 'prompts': []},
            'condition': condition(config, mode, timeout - 30), 'runId': run_id, 'metadata': metadata}
        trial_config = TrialConfig.model_validate({'task': {'path': str(task_dir), 'source': 'DeepSWE v1.1'},
            'trial_name': trial_name, 'trials_dir': str(batch / 'pier'),
            'agent': {'import_path': 'runner.pier.adapter:InstrumentedPi', 'model_name': f'{config["provider"]}/{config["model"]}',
                'kwargs': {'bundle': str(bundle), 'credentials': str(credentials), 'task_input': inp}},
            'environment': {'import_path': 'runner.pier.environment:PreloadedDocker', 'delete': True,
                'cpu_enforcement_policy': 'limit', 'memory_enforcement_policy': 'limit',
                'kwargs': {'images': str(images), 'task_id': task['id'], 'cpuset': cpuset}}})
        print(f'Starting {mode}: {task["id"]}', flush=True)
        result = await (await Trial.create(trial_config)).run()
        output = batch / relative.parent
        output.mkdir(parents=True, exist_ok=True)
        manifest_path = output / 'manifest.json'
        if manifest_path.exists():
            manifest = json.loads(manifest_path.read_text())
        else:
            manifest = {'version': 1, 'run_id': run_id, 'status': 'setup_failed', 'telemetry_status': 'incomplete',
                'metadata': metadata, 'condition': inp['condition'], 'main_calls': 0}
        rewards = result.verifier_result.rewards if result.verifier_result else None
        evaluation = None
        if rewards and rewards.get('reward') in (0, 1):
            evaluation = {'resolved': rewards['reward'] == 1, 'evaluator': 'deepswe-v1.1-official',
                'scope': 'Official separate verifier on committed patch', 'rewards': rewards,
                'benchmark_revision': config['benchmark_revision']}
            write(output / 'evaluation.json', evaluation)
        manifest.update({'evaluation': evaluation, 'pier_trial': trial_name,
            'pier_exception': result.exception_info.exception_type if result.exception_info else None})
        write(manifest_path, manifest)
        item['status'] = manifest['status']; write(batch / 'manifest.json', state)
        print(f'Finished {mode}: {task["id"]}: {item["status"]}, rewards={rewards}', flush=True)
        # Setup faults are not benchmark outcomes; stop instead of wasting all trials.
        if manifest['status'] == 'setup_failed' or not manifest.get('main_calls') or evaluation is None:
            raise RuntimeError(f'Agent setup failed: inspect {batch / "pier" / trial_name}')
    try:
        groups = []
        if retry_trials:
            pending = [(task, mode) for task in config['tasks'] for mode in config['modes']
                       if (task['id'], mode) in retry_trials]
            if args.wait_for_free_slots:
                async def worker(cpuset):
                    while pending:
                        if await occupied_cpu_set(cpuset):
                            await asyncio.sleep(5)
                            continue
                        if not pending:
                            break
                        task, mode = pending.pop(0)
                        auth = json.loads((ROOT / 'docker/.secrets/deepswe-pi/auth.json').read_text())['openai-codex']
                        if auth['expires'] / 1000 - time.time() < 11400:
                            raise ValueError('Refresh experiment credentials before starting another retry')
                        await run_one(task, mode, cpuset)
                results = await asyncio.gather(*(worker(cpuset) for cpuset in cpusets), return_exceptions=True)
                errors = [result for result in results if isinstance(result, BaseException)]
                if errors:
                    raise RuntimeError(str(errors[0]))
            else:
                groups = [pending[offset:offset+slots] for offset in range(0, len(pending), slots)]
        else:
            for index, task in enumerate(config['tasks']):
                modes = config['modes'][index % 3:] + config['modes'][:index % 3]
                groups.extend([[(task, mode) for mode in modes[offset:offset+slots]]
                               for offset in range(0, len(modes), slots)])
        for group in groups:
            auth = json.loads((ROOT / 'docker/.secrets/deepswe-pi/auth.json').read_text())['openai-codex']
            if auth['expires'] / 1000 - time.time() < 11400:
                raise ValueError('Refresh host experiment credentials before starting another parallel group')
            results = await asyncio.gather(*(run_one(task, mode, cpuset) for (task, mode), cpuset in zip(group, cpusets)), return_exceptions=True)
            errors = [r for r in results if isinstance(r, BaseException)]
            if errors:
                raise RuntimeError(str(errors[0]))
        state['status'] = 'completed'
    except BaseException:
        state['status'] = 'failed'
        raise
    finally:
        write(batch / 'manifest.json', state)
        if relay.returncode is None:
            relay.terminate()
        await relay.wait()
        state['post_run_checks'] = {}
        for command in [
            ['runner/src/replay.ts', str(batch)],
            ['runner/src/report.ts', str(batch), '--publish', '--dashboard'],
            ['runner/pier/audit.ts', str(batch)],
            ['runner/src/verify-langfuse.ts', str(batch)],
        ]:
            process = await asyncio.create_subprocess_exec(args.bun, *command, cwd=ROOT)
            code = await process.wait()
            state['post_run_checks'][command[0]] = code
            write(batch / 'manifest.json', state)
            if code:
                print(f'Post-run check failed: {command[0]} ({code})', flush=True)
        # Checks update the batch manifest after initial score publication.
        # Refresh local report provenance against its final bytes; scores are unchanged.
        if state['post_run_checks'].get('runner/src/report.ts') == 0:
            process = await asyncio.create_subprocess_exec(args.bun, 'runner/src/report.ts', str(batch), cwd=ROOT)
            code = await process.wait()
            if code:
                state['post_run_checks']['runner/src/report.ts'] = code
                write(batch / 'manifest.json', state)
                print('Final local report refresh failed', flush=True)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument('command', choices=['prepare', 'run'])
    parser.add_argument('--config', default=str(CONFIG))
    parser.add_argument('--benchmark', default='/tmp/deepswe-tasks')
    parser.add_argument('--bundle', default=str(ROOT / 'artifacts/deepswe/pi-runtime.tar.gz'))
    parser.add_argument('--node', default='/tmp/deepswe-node/node-v22.23.2-linux-x64/bin/node')
    parser.add_argument('--bun', default='/tmp/deepswe-bun/bun-linux-x64/bun')
    parser.add_argument('--codex-auth', default='~/.codex/auth.json')
    parser.add_argument('--batch')
    recovery = parser.add_mutually_exclusive_group()
    recovery.add_argument('--resume', action='store_true')
    recovery.add_argument('--retry-failed-from', help='New batch of provider-failed attempts using the original frozen runtime')
    parser.add_argument('--wait-for-free-slots', action='store_true', help='Retry only in CPU sets unused by active Docker containers')
    args = parser.parse_args(); config = json.loads(Path(args.config).read_text())
    if args.command == 'prepare':
        prepare(args, config)
    else:
        asyncio.run(run(args, config))


if __name__ == '__main__':
    main()
