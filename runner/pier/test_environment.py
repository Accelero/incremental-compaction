"""Contract with pinned Pier: preloading must retain isolation and separate grading."""
import json
import tempfile
import unittest
from unittest.mock import AsyncMock, patch
from pathlib import Path
from runner.pier.environment import PreloadedDocker
from pier.models.agent.network import NetworkAllowlist
from pier.models.task.config import EnvironmentConfig
from pier.models.trial.paths import TrialPaths


class Environments(unittest.TestCase):
    def test_agent_and_verifier_select_distinct_pinned_images(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            images = root / 'images.json'
            images.write_text(json.dumps({'tasks': {'task': {'agent': {'id': 'sha256:agent'}, 'verifier': {'id': 'sha256:verifier'}}}, 'proxy': {'id': 'sha256:proxy'}}))
            for name, expected in [('environment', 'sha256:agent'), ('tests', 'sha256:verifier')]:
                directory = root / name; directory.mkdir(); (directory / 'Dockerfile').write_text('FROM scratch\n')
                paths = TrialPaths(root / ('trial-' + name)); paths.mkdir()
                config = EnvironmentConfig(cpus=2, memory_mb=8192, allow_internet=False)
                env = PreloadedDocker(environment_dir=directory, environment_name='task', session_id=name,
                    trial_paths=paths, task_env_config=config, images=str(images), task_id='task', cpuset='2,3',
                    network_allowlist=NetworkAllowlist(domains=['chatgpt.com']) if name == 'environment' else None)
                self.assertEqual(env.task_env_config.docker_image, expected)
                self.assertEqual(env.task_env_config.cpus, 2)
                self.assertEqual(env.task_env_config.memory_mb, 8192)
                self.assertIsNone(config.docker_image)
                self.assertIsNone(env.agent_install_spec)
                self.assertEqual(json.loads(env._pi_isolation.read_text())['services']['main'], {'cpuset': '2,3', 'pull_policy': 'never'})
                env._prepare_egress_proxy_compose()
                if name == 'environment':
                    proxy = json.loads(env._egress_proxy_compose_path.read_text())['services']['pier-egress-proxy']
                    self.assertEqual(proxy['image'], 'sha256:proxy')
                    self.assertEqual(proxy['cpuset'], '2,3')
                    self.assertNotIn('build', proxy)
                else:
                    self.assertIsNone(env._egress_proxy_compose_path)
                self.assertEqual(env._docker_compose_paths[-1], env._pi_isolation)


class Cleanup(unittest.IsolatedAsyncioTestCase):
    async def test_shared_images_survive_trial_cleanup(self):
        with patch('runner.pier.environment.DockerEnvironment.stop', new_callable=AsyncMock) as stop:
            env = object.__new__(PreloadedDocker)
            await env.stop(delete=True)
            stop.assert_awaited_once_with(delete=False)


if __name__ == '__main__':
    unittest.main()
