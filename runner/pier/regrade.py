"""Retry only official verification of an immutable committed solution patch."""
import argparse
import asyncio
import json
import uuid
from pathlib import Path
from runner.pier.experiment import write, digest
from pier.models.trial.config import TrialConfig
from pier.trial.trial import Trial


async def run(directory):
    source = Path(directory).resolve()
    config = json.loads((source / 'config.json').read_text())
    patch = source / 'artifacts/model.patch'
    if not patch.exists():
        raise ValueError('No collected model.patch: cannot regrade without an agent run')
    original_hash = digest(patch)
    config['trial_name'] = 'regrade-' + uuid.uuid4().hex[:12]
    config['trials_dir'] = str(source / 'verification-retries')
    # This invokes the pinned upstream separate-verifier lifecycle only.
    trial = await Trial.create(TrialConfig.model_validate(config))
    retry = Path(config['trials_dir']) / config['trial_name']
    write(retry / 'config.json', config)
    write(retry / 'images.json', json.loads(Path(config['environment']['kwargs']['images']).read_text()))
    try:
        result = await asyncio.wait_for(trial._verify_once(step_cfg=None, artifacts_dir=source / 'artifacts'), timeout=1800)
    finally:
        trial._close_logger_handler()
    retry = Path(config['trials_dir']) / config['trial_name']
    write(retry / 'result.json', {'verifier_result': result.model_dump(mode='json'), 'model_patch_sha256': original_hash,
          'model_rerun': False, 'original_trial': source.name})
    if digest(patch) != original_hash:
        raise ValueError('Collected patch changed during verification')
    rewards = result.rewards
    if not rewards or rewards.get('reward') not in (0, 1):
        raise ValueError('Verifier did not return a binary grade; preserve as infrastructure failure')
    output = source / 'agent/pi-output'
    manifest = json.loads((output / 'manifest.json').read_text())
    evaluation = {'resolved': rewards['reward'] == 1, 'evaluator': 'deepswe-v1.1-official',
        'scope': 'Official separate verifier on committed patch', 'rewards': rewards,
        'benchmark_revision': manifest['metadata']['benchmark_revision'], 'verification_retry': str(retry.relative_to(source))}
    write(output / 'evaluation.json', evaluation)
    manifest['evaluation'] = evaluation
    manifest['verifier_recovery'] = str(retry.relative_to(source))
    write(output / 'manifest.json', manifest)
    print(f'Regraded {source.name}, without model rerun: {rewards}', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(); parser.add_argument('trial')
    asyncio.run(run(parser.parse_args().trial))
