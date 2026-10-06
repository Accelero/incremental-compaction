import unittest
import json
import tempfile
from pathlib import Path
from unittest.mock import AsyncMock, Mock, patch
from runner.pier.experiment import condition, provider_failed_trials, occupied_cpu_set, write


class Conditions(unittest.TestCase):
    def test_only_tool_surface_changes(self):
        config = {'provider': 'openai-codex', 'model': 'gpt-6-luna', 'reasoning': 'max',
                  'temperature': None, 'native_compaction': False}
        modes = ['default-pi', 'edit-only-cli', 'bash-only-cli']
        conditions = [condition(config, mode, 100) for mode in modes]
        self.assertNotIn('fileTools', conditions[0])
        self.assertEqual(conditions[1]['fileTools']['mode'], 'edit_only')
        self.assertEqual(conditions[2]['fileTools']['mode'], 'bash_only')
        for item in conditions:
            self.assertFalse(item['compaction']['enabled'])
            self.assertFalse(item['exportContents'])
            self.assertIsNone(item['temperature'])
        normalized = [{k: v for k, v in item.items() if k not in ('id', 'fileTools')} for item in conditions]
        self.assertEqual(normalized[0], normalized[1])
        self.assertEqual(normalized[0], normalized[2])

    def test_retry_selects_only_provider_failures_and_preserves_source(self):
        with tempfile.TemporaryDirectory() as directory:
            batch = Path(directory)
            config = {'model': 'gpt-6-luna', 'reasoning': 'max', 'modes': ['default-pi'],
                      'tasks': [{'id': name} for name in ['interrupted', 'ordinary_fail_grade', 'local_error', 'passed']]}
            write(batch / 'experiment.json', config)
            items = []
            for name, status, provider_error in [
                ('interrupted', 'failed', True), ('ordinary_fail_grade', 'completed', False),
                ('local_error', 'failed', False), ('passed', 'completed', False),
            ]:
                relative = f'{name}/manifest.json'
                items.append({'task_id': name, 'condition_id': 'default-pi', 'run_id': name,
                              'status': status, 'manifest': relative})
                write(batch / relative, {'status': status, 'evaluation': {'resolved': name == 'passed'}})
                events = batch / name / 'telemetry' / 'session' / 'events.jsonl'
                events.parent.mkdir(parents=True)
                events.write_text(json.dumps({'event_type': 'model_call.completed', 'payload': {
                    'status': 'error' if status == 'failed' else 'completed',
                    'provider_error': {'category': 'unknown'} if provider_error else None}}) + '\n')
            write(batch / 'manifest.json', {'status': 'completed', 'tasks': items})
            before = {p.relative_to(batch): p.read_bytes() for p in batch.rglob('*') if p.is_file()}
            _, selected = provider_failed_trials(batch, config)
            self.assertEqual(list(selected), [('interrupted', 'default-pi')])
            self.assertEqual(before, {p.relative_to(batch): p.read_bytes() for p in batch.rglob('*') if p.is_file()})
            with self.assertRaisesRegex(ValueError, 'original experiment'):
                provider_failed_trials(batch, {**config, 'reasoning': 'low'})
            items[-1]['status'] = 'running'
            write(batch / 'manifest.json', {'status': 'completed', 'tasks': items})
            with self.assertRaisesRegex(ValueError, 'Wait for'):
                provider_failed_trials(batch, config)
            _, live_selected = provider_failed_trials(batch, config, allow_running=True)
            self.assertEqual(list(live_selected), [('interrupted', 'default-pi')])
            write(batch / 'manifest.json', {'status': 'running', 'tasks': items[:-1]})
            with self.assertRaisesRegex(ValueError, 'every original'):
                provider_failed_trials(batch, config, allow_running=True)


class RetryIsolation(unittest.IsolatedAsyncioTestCase):
    async def test_waits_for_overlapping_cpu_sets_and_fails_closed(self):
        def process(output, code=0):
            return Mock(returncode=code, communicate=AsyncMock(return_value=(output, b'')))
        for cpuset, expected in [('4,12,5,13', True), ('2,10,3,11', False)]:
            with patch('runner.pier.experiment.asyncio.create_subprocess_exec',
                       side_effect=[process(b'container\n'), process(b'\n4-5,12-13\n')]):
                self.assertEqual(await occupied_cpu_set(cpuset), expected)
        with patch('runner.pier.experiment.asyncio.create_subprocess_exec',
                   side_effect=[process(b'container\n'), process(b'', 1)]):
            self.assertTrue(await occupied_cpu_set('2,3'))
        with patch('runner.pier.experiment.asyncio.create_subprocess_exec', return_value=process(b'', 1)):
            with self.assertRaisesRegex(RuntimeError, 'Cannot inspect'):
                await occupied_cpu_set('2,3')


if __name__ == '__main__':
    unittest.main()
