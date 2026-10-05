"""Host grader contracts; run with python3 -m unittest discover -s runner/benchmarks -p test_edit_heavy_grader.py."""
import tempfile
from pathlib import Path
import unittest
from edit_heavy import apply, case_ids, outcomes, patch_files, sha


class GraderContracts(unittest.TestCase):
    def test_patch_applies_in_nested_artifact(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            repo = root / 'nested'
            repo.mkdir()
            (repo / 'file.txt').write_text('original\n')
            patch = root / 'change.patch'
            patch.write_text('diff --git a/file.txt b/file.txt\n--- a/file.txt\n+++ b/file.txt\n@@ -1 +1 @@\n-original\n+changed\n')
            apply(repo, patch, sha(patch.read_bytes()))
            self.assertEqual((repo / 'file.txt').read_text(), 'changed\n')
            with self.assertRaises(ValueError):
                apply(repo, patch, 'incorrect')

    def test_unsafe_patch_rejected(self):
        with self.assertRaises(ValueError):
            patch_files('diff --git a/../../outside b/../../outside\n')

    def test_subtests_and_junit_outcomes(self):
        self.assertEqual(case_ids({'cases': [{'id': "C::test_a (case='x')"}]}), {'C::test_a'})
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            (root / 'tests.xml').write_text('<testsuite><testcase classname="C" name="a"/><testcase classname="C" name="b"><failure/></testcase><testcase classname="C" name="c"><error/></testcase><testcase classname="C" name="d"><skipped/></testcase></testsuite>')
            self.assertEqual([c['status'] for c in outcomes(root)], ['passed', 'failed', 'error', 'skipped'])


class EditorAuditContracts(unittest.TestCase):
    def test_redacted_input_uses_successful_result_paths_and_flags_other_changes(self):
        import json
        from edit_heavy_audit import audit_paths
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            output = root / 'condition/1/task/output'
            output.mkdir(parents=True)
            (output / 'telemetry').mkdir()
            (root / 'manifest.json').write_text(json.dumps({'tasks': [
                {'task_id': 'task', 'condition_id': 'condition', 'manifest': 'condition/1/task/output/manifest.json'}]}))
            (output / 'manifest.json').write_text(json.dumps({
                'workspace_before': {'source.py': 'old', 'test.py': 'old'},
                'workspace_after': {'source.py': 'new', 'test.py': 'new'}}))
            (output / 'pi.events.redacted.jsonl').write_text('')
            events = [
                {'event_type': 'tool_call.completed', 'payload': {
                    'invocation_surface': 'cli', 'tool_name': 'edit', 'is_error': False,
                    'feedback': {'input': '[REDACTED]', 'result': {'files': [{'path': '/workspace/source.py'}]}}}},
                {'event_type': 'tool_call.completed', 'payload': {
                    'invocation_surface': 'cli', 'tool_name': 'edit', 'is_error': True,
                    'feedback': {'result': {'files': [{'path': 'test.py'}]}}}},
            ]
            (output / 'telemetry/events.jsonl').write_text('\n'.join(json.dumps(e) for e in events))
            row = audit_paths(root)[0]
            self.assertEqual(row['edited_existing_files'], ['source.py'])
            self.assertEqual(row['changes_without_successful_editor_event'], ['test.py'])
