import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Supplemental mounted source-lifetime checks with held public read ports.
// The separate native result-staging journeys own admission/journal/restart proof.
for (const failure of [false, true]) test(`report staging ignores obsolete ${failure ? 'failed' : 'successful'} reads across destination/lifetime changes`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'result-staging-races.tsx', loader: 'tsx', contents: `
    import React, { useState } from 'react';
    import { createRoot } from 'react-dom/client';
    import { flushSync } from 'react-dom';
    import { TaskWorkspace } from './TaskWorkspace';
    import { refuseResult } from './features/tasks/result-staging';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Controlled result staging');
    Object.assign(host.style, { position: 'fixed', inset: '40px 5px 5px', zIndex: '100', overflow: 'auto', background: 'var(--background)', padding: '8px' }); document.body.append(host);
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0'), origin = id(1);
    const result = n => ({ resultId: id(n + 100), taskId: id(n), conversationId: origin, requestId: id(n + 200), answer: 'Exact report ' + n + ' needle\\n' + 'reader needle\\n'.repeat(60), routineId: null, occurrenceId: null, committedAt: null, sources: [], sourcesKnown: false });
    const row = n => ({ taskId: id(n), conversationId: origin, requestId: id(n + 200), preview: 'Saved report task ' + n, status: 'completed', reason: 'none', cancelRequested: false, resultId: id(n + 100), archived: false, attentionClosedAt: null, retryOf: null, createdAt: null, settledAt: null, execution: null });
    const held = []; let hold = true;
    host.dataset.held = '0'; host.dataset.stages = '0'; host.dataset.mutations = '0';
    const mutate = () => { host.dataset.mutations = String(Number(host.dataset.mutations) + 1); throw new Error('Unexpected mutation'); };
    const client = { capabilities: async () => [], tasks: async () => ({ items: [row(2), row(3)], next: null }),
      task: async b => { const n = b.taskId === id(2) ? 2 : 3, r = row(n); return { ...r, task: { schemaVersion: 1, taskId: r.taskId, conversationId: origin, requestId: r.requestId, content: r.preview, status: r.status, reason: r.reason, cancelRequested: false, answer: result(n).answer } }; },
      result: async b => { if (hold && b.resultId === id(102)) return new Promise((resolve, reject) => { held.push({ resolve, reject }); host.dataset.held = String(held.length); }); return b.resultId === id(102) ? result(2) : result(3); }, admit: mutate, closeAttention: mutate, archive: mutate };
    function Harness() {
      const [open, setOpen] = useState(true), [connected, setConnected] = useState(true), [target, setTarget] = useState(2), [generation, setGeneration] = useState(0), [owner, setOwner] = useState('A');
      host.dataset.owner = owner;
      host.oncontrol = e => { const kind = e.detail;
        if (kind === 'reset') { hold = true; setOpen(true); setConnected(true); setTarget(2); setGeneration(n => n + 1); }
        if (kind === 'replacement') setTarget(3);
        if (kind === 'selection') { setOwner('B'); setTarget(3); setGeneration(n => n + 1); }
        if (kind === 'close') setOpen(false);
        if (kind === 'remount') { setOpen(true); setTarget(3); setGeneration(n => n + 1); }
        if (kind === 'disconnect') setConnected(false);
        if (kind === 'reconnect') { setConnected(true); setTarget(3); }
      };
      return <><label>Owner moved focus<input aria-label="Owner moved focus" defaultValue="ordinary draft" /></label>
        {open ? <TaskWorkspace key={generation} client={client} conversationId={origin} target={{ conversationId: origin, taskId: id(target) }} targetNavigation={generation} connected={connected}
          onReference={r => { host.dataset.stages = String(Number(host.dataset.stages) + 1); host.dataset.result = r.resultId; return refuseResult('retained'); }} /> : <p>Newer view stays open</p>}</>;
    }
    host.addEventListener('staging-control', e => { if (e.detail.kind === 'release') { hold = false; const pending = held[e.detail.index]; e.detail.failure ? pending.reject(new Error('private obsolete failure')) : pending.resolve(result(2)); } else flushSync(() => host.oncontrol({ detail: e.detail.kind })); });
    const root = createRoot(host); host.addEventListener('staging-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Controlled result staging', exact: true });
  const control = (kind: string, index = 0) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('staging-control', { detail })), { kind, index, failure });
  try {
    let index = 0;
    for (const retirement of ['replacement', 'selection', 'close', 'remount', 'disconnect'] as const) {
      if (index) await control('reset');
      await expect(host).toHaveAttribute('data-held', String(index + 1));
      await control(retirement);
      const other = host.getByRole('textbox', { name: 'Owner moved focus', exact: true }); await other.focus();
      if (retirement === 'replacement' || retirement === 'selection' || retirement === 'remount') {
        await expect(host.getByRole('region', { name: 'Scrollable committed answer', exact: true })).toContainText('Exact report 3');
        await host.getByRole('button', { name: 'Find in result', exact: true }).click();
        const query = host.getByRole('textbox', { name: 'Find saved result text', exact: true }); await query.fill('needle'); await query.press('Enter'); await other.focus();
      }
      const reader = host.getByRole('region', { name: 'Scrollable committed answer', exact: true });
      const top = await reader.count() ? await reader.evaluate(el => el.scrollTop) : null;
      await control('release', index++);
      await expect(other).toBeFocused(); await expect(host).toHaveAttribute('data-stages', '0'); await expect(host).toHaveAttribute('data-mutations', '0');
      await expect(other).toHaveValue('ordinary draft'); await expect(host).not.toContainText('private obsolete failure');
      if (retirement === 'close') { await expect(host).toContainText('Newer view stays open'); await expect(reader).toHaveCount(0); }
      else if (retirement === 'disconnect') { await expect(host).toContainText('Engine connection unavailable'); await expect(reader).toHaveCount(0); }
      else { await expect(reader).toContainText('Exact report 3'); await expect(host.getByRole('textbox', { name: 'Find saved result text', exact: true })).toHaveValue('needle'); expect(await reader.evaluate(el => el.scrollTop)).toBe(top); }
    }
    await control('reconnect'); await expect(host.getByRole('region', { name: 'Scrollable committed answer', exact: true })).toContainText('Exact report 3');
    const use = host.getByRole('button', { name: 'Use result in a new chat request', exact: true }); await use.focus(); await page.keyboard.press('Enter');
    await expect(host).toHaveAttribute('data-stages', '1'); await expect(host).toHaveAttribute('data-result', '00000000-0000-4000-8000-000000000103');
    await expect(host.getByRole('region', { name: 'Committed task result', exact: true }).getByRole('alert')).toContainText('retained admission'); await expect(use).toBeFocused(); expect(desktop.calls()).toBe(0);
    await desktop.capture(failure ? 'result-staging-obsolete-failures' : 'result-staging-obsolete-successes');
  } finally { await host.evaluate(el => el.dispatchEvent(new Event('staging-dispose'))); }
});
