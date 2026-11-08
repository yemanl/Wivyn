import { spawn } from 'node:child_process';

export type GitRun = { code: number; stdout: string; stderr: string; truncated: boolean };
export type GitOptions = { input?: string; timeoutMs?: number; maxBytes?: number };

/** Git never prompts: no terminal, no credential helper dialog it could wait on, and paths taken literally. */
const ENV = { GIT_TERMINAL_PROMPT: '0', GIT_LITERAL_PATHSPECS: '1', LC_ALL: 'C', GIT_PAGER: 'cat' };

/**
 * Run Git in `root`. Resolves with the exit code and output, keeping at most `maxBytes` of stdout (`truncated` says
 * more came). Rejects only when Git cannot start (`git_unavailable`) or outlives `timeoutMs` (`git_timeout`).
 */
export function git(root: string, args: readonly string[], { input, timeoutMs = 15_000, maxBytes = 4 * 1024 * 1024 }: GitOptions = {}): Promise<GitRun> {
  return new Promise((resolve, reject) => {
    const child = spawn('git', ['-C', root, '-c', 'core.quotepath=off', '-c', 'color.ui=false', ...args], {
      env: { ...process.env, ...ENV }, stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let size = 0;
    let truncated = false;
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; child.kill('SIGKILL'); }, timeoutMs);
    child.stdout.on('data', (chunk: Buffer) => {
      if (size >= maxBytes) { truncated = true; return; }
      out.push(chunk.subarray(0, maxBytes - size));
      truncated ||= chunk.length > maxBytes - size;
      size += Math.min(chunk.length, maxBytes - size);
    });
    child.stderr.on('data', (chunk: Buffer) => { if (err.reduce((sum, part) => sum + part.length, 0) < 65_536) err.push(chunk); });
    child.on('error', () => { clearTimeout(timer); reject(new Error('git_unavailable')); });
    child.on('close', code => {
      clearTimeout(timer);
      if (timedOut) return reject(new Error('git_timeout'));
      resolve({ code: code ?? 1, stdout: Buffer.concat(out).toString('utf8'), stderr: Buffer.concat(err).toString('utf8'), truncated });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(input ?? '');
  });
}
