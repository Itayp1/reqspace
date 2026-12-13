/**
 * Scripts of a collection are untrusted code. Each one runs in a process of its own with an empty environment,
 * under Node's permission model (it can read its own entry file and nothing else; no child processes, worker
 * threads or addons), and inside that process in a vm context without `process` or `require`. Code generation
 * from strings is disabled outside that context, which closes the usual ways out of a vm context.
 * The limits are on the docs site, command-line-runner page.
 */
import { spawn } from 'node:child_process';
import { readFileSync, realpathSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { ScriptWorker } from '../utils/scriptHost';

/** `dir` holds the two built files: sandbox-worker.js and sandboxChild.cjs. */
export function sandboxFactory(dir: string): () => ScriptWorker {
  const permission = ['--permission', '--experimental-permission'].find((flag) => process.allowedNodeEnvironmentFlags.has(flag));
  if (!permission) throw new Error(`Node ${process.versions.node} has no permission model; the command-line runner needs Node 22 or newer`);
  const code = readFileSync(join(dir, 'sandbox-worker.js'), 'utf8');
  const child = realpathSync(join(dir, 'sandboxChild.cjs'));

  return () => {
    const proc = spawn(process.execPath, [permission, `--allow-fs-read=${child}`, '--disallow-code-generation-from-strings', '--max-old-space-size=256', '--no-warnings', child], {
      cwd: dirname(child),
      // Windows cannot start Node without SystemRoot.
      env: process.platform === 'win32' ? { SystemRoot: process.env.SystemRoot } : {},
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'],
      serialization: 'advanced',
    });
    let stopped = false;
    const post = (message: unknown) => { if (proc.connected) proc.send(message as any, () => {}); };
    const worker: ScriptWorker = {
      onmessage: null,
      onerror: null,
      postMessage: post,
      terminate: () => { stopped = true; proc.kill('SIGKILL'); },
    };
    proc.on('message', (data: any) => { if (!stopped && typeof data?.type === 'string') worker.onmessage?.({ data }); });
    proc.on('error', (e) => { if (!stopped) worker.onerror?.(e); });
    proc.on('exit', () => { if (!stopped) worker.onerror?.({ message: 'The script process stopped unexpectedly (out of memory?)' }); });
    post({ type: 'load', code });
    return worker;
  };
}
