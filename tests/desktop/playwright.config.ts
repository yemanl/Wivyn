import { resolve } from 'node:path';
import { defineConfig } from '@playwright/test';
const root = resolve(import.meta.dirname, '../..');
export default defineConfig({
  testDir: '.', testMatch: '*.spec.ts', fullyParallel: false, workers: 1,
  timeout: 60_000, expect: { timeout: 15_000 }, retries: 0,
  outputDir: '../../test-results/desktop',
  reporter: [['list'], ['html', { outputFolder: resolve(root, 'playwright-report/desktop'), open: 'never' }], ['json', { outputFile: resolve(root, 'test-results/desktop-report.json') }]],
});
