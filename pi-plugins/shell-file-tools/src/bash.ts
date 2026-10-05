import { spawn } from 'node:child_process';
import { access } from 'node:fs/promises';
import { constants as osConstants } from 'node:os';
import { getShellConfig, type BashOperations } from '@earendil-works/pi-coding-agent';

/** Separate raw streams while leaving Pi's public bash factory in charge of text results. */
export function captureBash(maxBytes: number) {
  let stdout: Buffer[] = [], stderr: Buffer[] = [], stdoutBytes = 0, stderrBytes = 0;
  let stderrOverflow = false, stdoutOverflow = false, exitCode: number | null = null;
  const operations: BashOperations = { exec: async (command, cwd, options) => {
    if (options.signal?.aborted) throw new Error('aborted');
    const timeout = options.timeout;
    if (timeout !== undefined && (!Number.isFinite(timeout) || timeout <= 0)) throw new Error('Invalid timeout: must be a finite number of seconds');
    if (timeout !== undefined && timeout * 1000 > 2147483647) throw new Error(`Invalid timeout: maximum is ${2147483647 / 1000} seconds`);
    try { await access(cwd); } catch { throw new Error(`Working directory does not exist: ${cwd}\nCannot execute bash commands.`); }
    const shell = getShellConfig();
    const child = spawn(shell.shell, [...shell.args, command], { cwd, env: options.env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
    let timedOut = false, timer: ReturnType<typeof setTimeout> | undefined;
    const kill = () => { if (child.pid) { try { process.kill(-child.pid, 'SIGKILL'); } catch { child.kill('SIGKILL'); } } };
    const onAbort = () => kill();
    try {
      child.stdout.on('data', (chunk: Buffer) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes <= maxBytes) stdout.push(chunk); else { stdout = []; stdoutOverflow = true; }
        options.onData(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => {
        stderrBytes += chunk.length;
        if (stderrBytes <= maxBytes) stderr.push(chunk); else { stderr = []; stderrOverflow = true; }
        options.onData(chunk);
      });
      if (timeout !== undefined) timer = setTimeout(() => { timedOut = true; kill(); }, timeout * 1000);
      options.signal?.addEventListener('abort', onAbort, { once: true });
      if (options.signal?.aborted) kill();
      exitCode = await new Promise<number | null>((resolve, reject) => {
        let idle: ReturnType<typeof setTimeout> | undefined, exited = false, settled = false;
        const done = (code: number | null) => {
          if (settled) return;
          settled = true; clearTimeout(idle); child.stdout.destroy(); child.stderr.destroy(); resolve(code);
        };
        const arm = () => { if (exited && !settled) { clearTimeout(idle); idle = setTimeout(() => done(child.exitCode), 100); } };
        child.stdout.on('data', arm); child.stderr.on('data', arm);
        child.once('exit', code => { exited = true; exitCode = code; arm(); });
        child.once('close', done);
        child.once('error', error => { clearTimeout(idle); reject(error); });
      });
      if (options.signal?.aborted) throw new Error('aborted');
      if (timedOut) throw new Error(`timeout:${timeout}`);
      exitCode = exitCode ?? (child.signalCode ? 128 + (osConstants.signals[child.signalCode] ?? 0) : 1);
      return { exitCode };
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', onAbort); }
  } };
  return { operations, stdout: () => stdoutOverflow ? undefined : Buffer.concat(stdout),
    stderr: () => stderrOverflow ? undefined : Buffer.concat(stderr), exitCode: () => exitCode };
}
