"""Reproducible local selected-module grading of nine SWE-bench Verified issues.

Gold patches live only in host artifacts, never in agent source trees or images.
This is not the official SWE-bench evaluation harness or scoring protocol.
"""
import argparse
import concurrent.futures
import hashlib
import io
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tarfile
import urllib.request
import xml.etree.ElementTree as ET

from falcon import grade as grade_falcon, write_json

ROOT = Path(__file__).resolve().parents[2]
SOURCES = ROOT / 'artifacts/benchmarks/edit-heavy'
REGISTRY = ROOT / 'configs/experiments/edit-heavy-sources.json'
IMAGE = 'incremental-compaction/edit-heavy:v1'


def sha(data):
    return hashlib.sha256(data).hexdigest()


def patch_files(patch):
    names = re.findall(r'^diff --git a/(.*?) b/', patch, re.M)
    if not names or any(Path(n).is_absolute() or '..' in Path(n).parts for n in names):
        raise ValueError('Unsafe or empty patch')
    return names


def prepare(tasks):
    # Dataset-server rows are checked against pinned patch hashes, not trusted as
    # an immutable revision. Reject changed rows rather than silently refreshing.
    rows = []
    for offset in range(0, 500, 100):
        url = ('https://datasets-server.huggingface.co/rows?dataset='
               'princeton-nlp/SWE-bench_Verified&config=default&split=test'
               f'&offset={offset}&length=100')
        with urllib.request.urlopen(url, timeout=90) as response:
            rows.extend(x['row'] for x in json.load(response)['rows'])
    for task in tasks:
        row = next(r for r in rows if r['instance_id'] == task['instance_id'])
        destination = SOURCES / task['instance_id']
        destination.mkdir(parents=True, exist_ok=True)
        for key, filename, checksum in [('test_patch', 'test.patch', 'test_patch_sha256'),
                                        ('patch', 'reference.patch', 'reference_patch_sha256')]:
            data = row[key].encode()
            if sha(data) != task[checksum]:
                raise ValueError('Dataset patch checksum changed')
            patch_files(row[key])
            (destination / filename).write_bytes(data)
        with urllib.request.urlopen(task['archive_url'], timeout=90) as response:
            data = response.read()
        if sha(data) != task['archive_sha256']:
            raise ValueError('Source checksum changed')
        (destination / 'source.tar.gz').write_bytes(data)
        temporary = destination / 'repo.preparing'
        if temporary.exists():
            shutil.rmtree(temporary)
        temporary.mkdir()
        with tarfile.open(fileobj=io.BytesIO(data), mode='r:gz') as archive:
            for member in archive.getmembers():
                parts = Path(member.name).parts[1:]
                if not parts:
                    continue
                if '..' in parts or not (member.isfile() or member.isdir() or member.issym()):
                    raise ValueError('Unsupported archive member')
                member.name = str(Path(*parts))
                archive.extract(member, temporary, filter='data')
        links = []
        for link in temporary.rglob('*'):
            if link.is_symlink():
                target = link.resolve(strict=True)
                if not target.is_relative_to(temporary.resolve()) or not target.is_file():
                    raise ValueError('Unsafe archive symlink')
                links.append(str(link.relative_to(temporary)))
                link.unlink()
                shutil.copy2(target, link)
        if sorted(links) != sorted(task['materialized_internal_symlinks']):
            raise ValueError('Archive link normalization changed')
        repo = destination / 'repo'
        if repo.exists():
            shutil.rmtree(repo)
        temporary.rename(repo)
        write_json(destination / 'source.json', task)


def apply(repo, patch, checksum):
    if sha(patch.read_bytes()) != checksum:
        raise ValueError('Grading patch checksum mismatch')
    # Otherwise git discovers the development repository above this artifact
    # and silently skips paths outside the current subdirectory.
    subprocess.run(['git', '-C', str(repo), 'init', '--quiet'], check=True, capture_output=True)
    subprocess.run(['git', '-C', str(repo), 'apply', '--check', str(patch)], check=True,
                   capture_output=True)
    subprocess.run(['git', '-C', str(repo), 'apply', str(patch)], check=True,
                   capture_output=True)


def test_command(task):
    command = task['test_command'].split()
    if task['repo'] == 'django/django':
        command = [x.replace('--settings=test_sqlite', '--settings=benchmark_settings') for x in command]
        command += ['--verbosity=2']
    else:
        command += ['-p', 'no:cacheprovider', '-o', 'addopts=', '--junitxml=/output/tests.xml']
    return command


def outcomes(output):
    cases = []
    for path in output.glob('*.xml'):
        for case in ET.parse(path).getroot().iter('testcase'):
            status = ('failed' if case.find('failure') is not None else
                      'error' if case.find('error') is not None else
                      'skipped' if case.find('skipped') is not None else 'passed')
            cases.append({'id': case.get('classname', '') + '::' + case.get('name', ''),
                          'status': status})
    return cases


def case_ids(evaluation):
    # unittest/XML reports each failing subtest separately, but a successful
    # test with the same subtests is reported once under its method name.
    return {c['id'].split(' (', 1)[0] for c in evaluation['cases']}


def grade(task, workspace, output, image, reference=False):
    output.mkdir(parents=True, exist_ok=True)
    for previous in output.glob('*.xml'):
        previous.unlink()
    source = SOURCES / task['instance_id']
    # Build pinned held-out tests separately; agent edits to tests cannot weaken
    # the grader. The grading copy retains the submitted implementation.
    heldout = output / 'heldout'
    grading = output / 'workspace'
    for directory in [heldout, grading]:
        if directory.exists():
            shutil.rmtree(directory)
    shutil.copytree(source / 'repo', heldout)
    apply(heldout, source / 'test.patch', task['test_patch_sha256'])
    shutil.copytree(workspace, grading)
    if reference:
        apply(grading, source / 'reference.patch', task['reference_patch_sha256'])
    for name in patch_files((source / 'test.patch').read_text()):
        if not ('/tests/' in name or name.startswith('tests/')):
            raise ValueError('Held-out patch touches implementation')
        dest = grading / name
        if (heldout / name).is_file():
            dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(heldout / name, dest)
        elif dest.exists():
            dest.unlink()
    # xmlrunner uses Django's public TEST_RUNNER setting and emits the exact
    # selected-module unittest outcomes, including names and skip counts.
    (output / 'benchmark_settings.py').write_text(
        'from test_sqlite import *\nTEST_RUNNER = "xmlrunner.extra.djangotestrunner.XMLTestRunner"\n'
        'TEST_OUTPUT_DIR = "/output"\nTEST_OUTPUT_VERBOSE = 2\n')
    image_id = subprocess.check_output(['docker', 'image', 'inspect', '--format', '{{.Id}}', image], text=True).strip()
    command = ['docker', 'run', '--rm', '--network', 'none', '--read-only',
               '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges',
               '--user', f'{os.getuid()}:{os.getgid()}', '--tmpfs', '/tmp:rw,mode=1777',
               '--workdir', '/workspace', '--env', 'PYTHONPATH=/workspace:/workspace/src:/workspace/tests:/output',
               '--env', 'PYTHONDONTWRITEBYTECODE=1', '--env', 'SPHINX_TEST_TEMPDIR=/tmp/sphinx-tests',
               '--volume', f'{grading.resolve()}:/workspace', '--volume', f'{output.resolve()}:/output',
               '--entrypoint', 'python', image_id, *test_command(task)[1:]]
    try:
        result = subprocess.run(command, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                                text=True, timeout=600, check=False)
        code, log = result.returncode, result.stdout
    except subprocess.TimeoutExpired as error:
        code, log = 124, (error.stdout or b'').decode(errors='replace')
    (output / 'tests.log').write_text(log)
    cases = outcomes(output)
    counts = {s: sum(c['status'] == s for c in cases) for s in ['passed', 'failed', 'error', 'skipped']}
    evaluation = {'resolved': code == 0 and bool(cases) and counts['passed'] > 0,
                  'evaluator': 'edit-heavy-selected-modules/v1',
                  'scope': 'Pinned held-out selected test modules; not official SWE-bench scoring.',
                  'task_id': task['instance_id'], 'source_revision': task['base_commit'],
                  'test_patch_sha256': task['test_patch_sha256'], 'image_id': image_id,
                  'grader_sha256': sha(Path(__file__).read_bytes()),
                  'exit_code': code, 'counts': counts, 'cases': cases, 'command': command}
    write_json(output / 'result.json', evaluation)
    # Keep outcomes/logs, not redundant copies of entire public repos.
    shutil.rmtree(heldout)
    shutil.rmtree(grading)
    return evaluation


def controls(task, image):
    source = SOURCES / task['instance_id']
    baseline = grade(task, source / 'repo', source / 'controls/baseline', image)
    positive = grade(task, source / 'repo', source / 'controls/reference', image, reference=True)
    # Django records feature-triggered runtime exceptions as test errors;
    # these are valid negative controls if reference code passes the same cases.
    valid = (baseline['exit_code'] == 1
             and baseline['counts']['failed'] + baseline['counts']['error'] > 0
             and positive['resolved']
             and case_ids(baseline) == case_ids(positive))
    record = {'valid': valid, 'baseline': baseline, 'reference': positive}
    write_json(source / 'controls.json', record)
    print(task['instance_id'], valid, baseline['counts'], positive['counts'], flush=True)
    return valid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('action', choices=['prepare', 'controls', 'grade'])
    parser.add_argument('batch', nargs='?', type=Path)
    parser.add_argument('--image', default=IMAGE)
    parser.add_argument('--task')
    args = parser.parse_args()
    tasks = json.loads(REGISTRY.read_text())['tasks']
    if args.task:
        tasks = [t for t in tasks if t['instance_id'] == args.task]
        if not tasks:
            parser.error('Unknown task')
    if args.action == 'prepare':
        prepare(tasks)
    elif args.action == 'controls':
        with concurrent.futures.ThreadPoolExecutor(max_workers=3) as pool:
            results = list(pool.map(lambda t: controls(t, args.image), tasks))
        if not all(results):
            raise SystemExit('Controls failed; inspect logs before running agents')
    else:
        if not args.batch:
            parser.error('grade requires a batch directory')
        batch = args.batch.resolve()
        for record in json.loads((batch / 'manifest.json').read_text())['tasks']:
            output = (batch / record['manifest']).parent
            workspace = output.parent / 'workspace'
            if record['task_id'] == 'falcon-ws-sinks-multifile':
                evaluation = grade_falcon(workspace, output / 'evaluation-v3', args.image)
            else:
                task = next(t for t in tasks if t['instance_id'] == record['task_id'])
                evaluation = grade(task, workspace, output / 'evaluation-v1', args.image)
            write_json(output / 'evaluation.json', evaluation)
            print(record['condition_id'], record['task_id'], evaluation['resolved'], flush=True)


if __name__ == '__main__':
    main()
