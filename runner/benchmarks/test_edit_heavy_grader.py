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
