import { test, expect } from './fixtures.js';
import { build } from 'esbuild';
import { mkdtemp, rm } from 'node:fs/promises';
import { resolve, join } from 'node:path';

test('Stage 0 MCP SDK and Temporal run inside the actual Electron utilityProcess', async ({ desktop }, info) => {
  // Keep bare package imports beside Engine node_modules, like the production worker.
  const directory = await mkdtemp(resolve('apps/engine/.mcp-preflight-'));
  try {
    const entry = join(directory, 'preflight.mjs');
    await build({ stdin: { contents: `
      import { runSdkPreflight } from './apps/engine/src/fixtures/mcp-sdk-preflight.ts';
      import { runCalendarPreflight } from './apps/engine/src/proactive-contracts/calendar-preflight.ts';
      try {
        await runSdkPreflight();
        runCalendarPreflight();
        process.parentPort.postMessage({ ok: true, node: process.versions.node, electron: process.versions.electron });
      } catch (error) {
        process.parentPort.postMessage({ ok: false, error: String(error.stack ?? error) });
      }
    `, resolveDir: resolve('.') }, outfile: entry,
      bundle: true, packages: 'external', platform: 'node', format: 'esm', target: 'node24' });
    const { app } = await desktop.launch({ keyless: true });
    const result = await app.evaluate(async ({ utilityProcess }, entry) => {
      return new Promise<{ message: unknown; output: string }>((done, reject) => {
        const child = utilityProcess.fork(entry, [], { stdio: 'pipe', env: {} });
        let output = '';
        child.stdout?.on('data', data => { output += data.toString(); });
        child.stderr?.on('data', data => { output += data.toString(); });
        const timer = setTimeout(() => { child.kill(); reject(new Error(`Stage 0 utilityProcess timeout: ${output}`)); }, 20_000);
        child.once('message', message => { clearTimeout(timer); child.kill(); done({ message, output }); });
        child.once('exit', code => { clearTimeout(timer); reject(new Error(`Stage 0 utilityProcess exited ${code}: ${output}`)); });
      });
    }, entry);
    await info.attach('mcp-sdk-utility-process', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
    expect(result.message, result.output).toEqual({ ok: true, node: '24.21.0', electron: '44.7.2' });
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});
