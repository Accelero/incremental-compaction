"""Pinned Pier Docker backend with preloaded images and disjoint CPU sets.

Only image selection and Docker resource settings change. Pier retains its task
lifecycle, network policy, artifact collection, and separate verifier behavior.
"""
import json
from pathlib import Path
from pier.environments.docker.docker import DockerEnvironment


class PreloadedDocker(DockerEnvironment):
    def __init__(self, *args, images, task_id, cpuset, **kwargs):
        prepared = json.loads(Path(images).read_text())
        verifier = Path(kwargs['environment_dir']).name == 'tests'
        selected = prepared['tasks'][task_id]['verifier' if verifier else 'agent']['id']
        kwargs['task_env_config'] = kwargs['task_env_config'].model_copy(update={'docker_image': selected})
        kwargs['agent_install_spec'] = None
        super().__init__(*args, **kwargs)
        self._pi_cpuset = cpuset
        self._pi_proxy_image = prepared['proxy']['id']
        self._pi_isolation = self.trial_paths.trial_dir / f'isolation-{self.session_id}.json'
        self._pi_isolation.write_text(json.dumps({'services': {'main': {
            'cpuset': cpuset, 'pull_policy': 'never'
        }}}))

    @property
    def _docker_compose_paths(self):
        return [*super()._docker_compose_paths, self._pi_isolation]

    def _prepare_egress_proxy_compose(self):
        super()._prepare_egress_proxy_compose()
        if self._egress_proxy_compose_path:
            path = self._egress_proxy_compose_path
            config = json.loads(path.read_text())
            for name, service in config['services'].items():
                if name != 'main':
                    service.pop('build', None)
                    service.update(image=self._pi_proxy_image, pull_policy='never',
                                   cpuset=self._pi_cpuset, cpus=0.1, mem_limit='256m', pids_limit=128)
            path.write_text(json.dumps(config))

    async def stop(self, delete: bool):
        # Pier's delete=True removes images with `down --rmi all`. These images
        # are shared by parallel trials. `delete=False` still removes containers
        # and networks, while retaining the preloaded images for subsequent jobs.
        await super().stop(delete=False)
