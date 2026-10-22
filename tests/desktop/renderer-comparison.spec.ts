import { createHash } from 'node:crypto';
import { readFile, glob } from 'node:fs/promises';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Run this same spec with the unchanged isolated fixture on the pre-#124 source
// and the final source. It intentionally uses only established public UI/bridge
// contracts, with no Nova, theme-color or provider-specific assertions.
test('renderer comparison: equivalent synthetic states and hashed Electron captures at both desktop sizes', async ({ desktop }, info) => {
  desktop.mode('partial');
  const { app, page } = await desktop.launch();
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  const connection = page.locator('.connection[role="status"]');
  const captures: { name: string; path: string; sha256: string; viewport: { width: number; height: number }; darkPreference: boolean; forcedColors: boolean; reducedMotion: boolean }[] = [];
  const capturesAtBothSizes = async (state: string) => {
    for (const width of [900, 760]) {
      await app.evaluate(({ BrowserWindow }, width) => { BrowserWindow.getAllWindows()[0]!.setSize(width, width === 900 ? 700 : 560); }, width);
      await expect.poll(() => page.evaluate(() => innerWidth)).toBe(width);
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      const name = `comparison-${state}-${width}`;
      await desktop.capture(name);
      const path = info.outputPath(`${name}.png`);
      captures.push({ name, path, sha256: createHash('sha256').update(await readFile(path)).digest('hex'),
        ...await page.evaluate(() => ({ viewport: { width: innerWidth, height: innerHeight },
          darkPreference: matchMedia('(prefers-color-scheme: dark)').matches,
          forcedColors: matchMedia('(forced-colors: active)').matches,
          reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches })) });
    }
  };
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark'; });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
  await expect(connection).toContainText('Engine ready');
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeDisabled();
  await capturesAtBothSizes('ready');
  await editor.fill('Public comparison expanded draft.\n'.repeat(40));
  await expect(connection).toBeInViewport({ ratio: 1 });
  await expect(page.getByRole('button', { name: 'Send', exact: true })).toBeInViewport({ ratio: 1 });
  await capturesAtBothSizes('expanded');
  await editor.fill('Public visual comparison: echo echo 中文.');
  await editor.press('Enter');
  await expect.poll(desktop.calls).toBe(1);
  await expect(page.locator('.outcome')).toContainText('Admitted — awaiting committed answer');
  await capturesAtBothSizes('pending');
  desktop.releaseGeneration();
  await expect(page.locator('.assistant-message > p')).toContainText('committed.');
  await expect(editor).toHaveValue('');
  await capturesAtBothSizes('answered');
  await page.getByRole('button', { name: 'Find in conversation', exact: true }).click();
  const query = page.getByRole('textbox', { name: 'Find saved text', exact: true });
  await query.fill('echo');
  await expect(page.locator('.message mark')).toHaveCount(2);
  await expect(query).toBeFocused();
  await capturesAtBothSizes('find-dark');
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'light'; });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(false);
  await capturesAtBothSizes('find-light');
  await app.evaluate(({ nativeTheme }) => { nativeTheme.themeSource = 'dark'; });
  await expect.poll(() => page.evaluate(() => matchMedia('(prefers-color-scheme: dark)').matches)).toBe(true);
  await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
  await expect(query).toBeFocused();
  await capturesAtBothSizes('find-forced-reduced');
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'reduce' });
  await capturesAtBothSizes('find-reduced');
  await page.emulateMedia({ forcedColors: 'none', reducedMotion: 'no-preference' });
  await query.press('Escape');
  await expect(query).toHaveCount(0);
  await editor.fill('Public comparison focus fixture.'); await editor.focus();
  await expect(editor).toBeFocused();
  await capturesAtBothSizes('composer-focus');
  await editor.fill('');
  for (const [launcher, state, backName] of [
    ['Memories', 'memories', 'Back'],
    ['Skills & actions', 'skills-mcp', 'Back to conversation'],
    ['Routines & inbox', 'inbox', 'Back to conversation'],
  ] as const) {
    await page.getByRole('button', { name: launcher, exact: true }).click();
    const panel = page.locator('.memory-content:not([hidden])');
    const back = panel.getByRole('button', { name: backName, exact: true });
    await expect(back).toBeEnabled();
    if (state === 'memories') {
      await expect(panel.getByLabel('Active memories', { exact: true })).toHaveAttribute('aria-busy', 'false');
      await expect(panel.getByRole('switch', { name: 'Automatic Memory', exact: true })).toHaveAttribute('aria-checked', 'true');
      await expect(panel.getByText('No memories to show. Create a memory or adjust your filters and reload.', { exact: true })).toBeVisible();
    } else if (state === 'skills-mcp') {
      await expect(panel.getByText('No available local Skills. Configure WIVYN_SKILLS_DIRECTORY in the Engine startup environment.', { exact: true })).toBeVisible();
      await expect(panel.getByText('No servers configured. Add a trusted executable through Engine configuration, then reload status.', { exact: true })).toBeVisible();
    } else {
      await expect(panel.getByText('No matching updates on this page.', { exact: true })).toBeVisible();
    }
    await capturesAtBothSizes(state);
    await back.click();
    await expect(page.getByRole('button', { name: launcher, exact: true })).toBeFocused();
    await expect(panel).toHaveCount(0);
  }
  desktop.mode('fail');
  await editor.fill('Public visual comparison failure.'); await editor.press('Enter');
  await expect(page.locator('.failed .outcome')).toContainText('No answer was saved');
  await capturesAtBothSizes('failed');
  expect(desktop.calls()).toBe(2);
  const sourcePaths = ['apps/renderer/src/main.tsx', 'apps/renderer/src/style.css',
    'apps/renderer/src/memory/MemoryManager.tsx', 'apps/renderer/src/features/mcp/McpManager.tsx',
    'apps/renderer/package.json', 'pnpm-lock.yaml'];
  for await (const path of glob('apps/renderer/src/**/*.css', { cwd: resolve(import.meta.dirname, '../..') })) {
    if (!sourcePaths.includes(path)) sourcePaths.push(path);
  }
  sourcePaths.sort();
  const sourceFiles = await Promise.all(sourcePaths.map(async path => ({ path,
    sha256: createHash('sha256').update(await readFile(resolve(import.meta.dirname, '../..', path))).digest('hex') })));
  await info.attach('renderer-comparison-state-index.json', { contentType: 'application/json', body: Buffer.from(JSON.stringify({
    schemaVersion: 1, nativeElectron: true, syntheticData: true,
    captureSpecSha256: createHash('sha256').update(await readFile(import.meta.filename)).digest('hex'),
    sourceFiles, environment: await app.evaluate(() => ({ platform: process.platform, arch: process.arch, versions: process.versions })),
    sourceSha: null, diffDigest: null, sourceBinding: 'Host must bind this source-file index to its actual checkout SHA/diff.', captures,
  }, null, 2)) });
});
