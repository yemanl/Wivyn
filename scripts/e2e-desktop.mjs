import { spawnSync } from 'node:child_process';
import { assertNativeE2E } from './e2e-guard.mjs';
assertNativeE2E();
for (const args of [['build'], ['--filter', '@wivyn/desktop', 'build:e2e'], ['exec', 'playwright', 'test', '-c', 'tests/desktop/playwright.config.ts', ...process.argv.slice(2)]]) {
  const result = spawnSync('pnpm', args, { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.status !== 0) process.exit(result.status ?? 1);
}
