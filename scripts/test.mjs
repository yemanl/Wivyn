import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn } from 'node:child_process';

const home = await mkdtemp(join(tmpdir(), 'wivyn-tests-'));
try {
  const result = await new Promise((resolve, reject) => {
    const child = spawn('pnpm', ['exec', 'tsx', '--conditions=development', '--test', 'packages/protocol/src/**/*.test.ts', 'apps/core/src/**/*.test.ts', 'evals/mind/deterministic/**/*.test.ts', 'scripts/guardrails.test.ts', 'scripts/docs/docs.test.ts'], {
      stdio: 'inherit', env: { ...process.env, WIVYN_HOME: home },
    });
    child.on('error', reject);
    child.on('exit', (code, signal) => resolve(signal ? 1 : code ?? 1));
  });
  process.exitCode = result;
} finally {
  await rm(home, { recursive: true, force: true });
}
