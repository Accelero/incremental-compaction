"""Pi installed-agent adapter; Pier owns environments and official verification."""
import json
import os
import tempfile
from pathlib import Path

from pier.agents.installed.base import BaseInstalledAgent, NonZeroAgentExitCodeError
from pier.models.agent.network import NetworkAllowlist


class InstrumentedPi(BaseInstalledAgent):
    SUPPORTS_ATIF = False  # Preserve canonical Pi evidence; never fabricate ATIF steps.

    def __init__(self, *args, bundle, credentials, task_input, **kwargs):
        super().__init__(*args, **kwargs)
        self.bundle = Path(bundle)
        self.credentials = Path(credentials)
        self.task_input = task_input
        self.host_user = f"{os.getuid()}:{os.getgid()}"

    @staticmethod
    def name():
        return "instrumented-pi"

    def version(self):
        return "1.10.0"

    def install_spec(self):
        return None  # Runtime and prerequisites are preloaded before trials.

    def network_allowlist(self):
        return NetworkAllowlist(domains=["chatgpt.com", "auth.openai.com"])

    async def setup(self, environment):
        await self.exec_as_root(environment, "mkdir -p /tmp/pi-credentials; chmod 700 /tmp/pi-credentials; test -x /opt/pi/bin/node; command -v rg")
        # Credentials are copied at runtime, never included in build contexts or logs.
        for name in ("auth.json", "models.json"):
            await environment.upload_file(self.credentials / name, f"/tmp/pi-credentials/{name}")
        await self.exec_as_root(environment, "chmod 600 /tmp/pi-credentials/*; /opt/pi/bin/node --version; /opt/pi/bin/bun --version; rg --version")
        await self.exec_as_root(environment, "mkdir -p /logs/agent/pi-output")

    async def run(self, instruction, environment, context):
        task_input = dict(self.task_input)
        task_input["task"] = {**task_input["task"], "prompts": [instruction]}
        with tempfile.TemporaryDirectory(prefix="pi-pier-input-") as directory:
            source = Path(directory) / "input.json"
            source.write_text(json.dumps(task_input))
            await environment.upload_file(source, "/tmp/pi-input.json")
        await self._exec(environment, "git config user.email benchmark@localhost; git config user.name 'Pi benchmark'", user="root", cwd="/app")
        env = environment.agent_process_env({
            "PI_CREDENTIAL_DIR": "/tmp/pi-credentials", "PI_TASK_WORKSPACE": "/app",
            "PI_TASK_OUTPUT_DIR": "/logs/agent/pi-output", "PI_TASK_HOME": "/root", "PI_TELEMETRY_OTEL_ENDPOINT": "",
            "PI_OFFLINE": "1", "PI_NO_TITLE": "1",
        })
        try:
            result = await environment.exec(
                command=("export PATH=/opt/pi/bin:/opt/pi/node_modules/.bin:$PATH; "
                         f"(while sleep 2; do chown -R {self.host_user} /logs/agent/pi-output; done) & watcher=$!; "
                         "trap 'kill $watcher 2>/dev/null || true' EXIT; "
                         "/opt/pi/bin/bun /opt/pi/runner/src/task.ts < /tmp/pi-input.json"),
                cwd="/app", env=env, user="root",
                timeout_sec=task_input["condition"]["timeoutSeconds"] + 30,
            )
            if result.return_code:
                raise NonZeroAgentExitCodeError(f"Pi task runner exited {result.return_code}; inspect redacted Pi evidence")
        finally:
            await environment.exec(command=f"chown -R {self.host_user} /logs/agent/pi-output", user="root")
            # Persist refreshed credentials only to the private host credential directory.
            with tempfile.TemporaryDirectory(prefix="pi-pier-auth-") as directory:
                refreshed = Path(directory) / "auth.json"
                try:
                    await environment.download_file("/tmp/pi-credentials/auth.json", refreshed)
                    value = json.loads(refreshed.read_text())
                    target = self.credentials / "auth.json"
                    target.write_text(json.dumps(value)); target.chmod(0o600)
                finally:
                    await environment.exec(command="rm -rf /tmp/pi-credentials /tmp/pi-input.json", user="root")
            self.populate_context_post_run(context)

    def populate_context_post_run(self, context):
        output = self.logs_dir / "pi-output"
        manifest = output / "manifest.json"
        if not manifest.exists():
            return
        data = json.loads(manifest.read_text())
        context.n_agent_steps = data.get("main_calls")
        context.metadata = {"pi_manifest": "pi-output/manifest.json", "run_id": data.get("run_id"), "telemetry_status": data.get("telemetry_status")}
