import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { Desktop } from './fixtures.js';
import { test, expect } from './fixtures.js';

// Mount the production workspace and its actual history/detail/session wiring in
// a separate region. Controlled public ports do not replace window.wivyn or native stores.
async function mountWorkspace(desktop: Desktop, attention: boolean) {
  const { app, page } = await desktop.launch({ keyless: true });
  const bundle = await build({
    stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'workspace-races.tsx', loader: 'tsx', contents: `
      import React, { useState } from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { TaskWorkspace } from './TaskWorkspace';
      const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Mounted task workspace');
      Object.assign(host.style, { position: 'fixed', inset: '50px 8px 8px', overflow: 'auto', background: 'var(--background)', padding: '8px', zIndex: '100' }); document.body.append(host);
      const origin = '00000000-0000-4000-8000-000000000001';
      const ids = { A: '00000000-0000-4000-8000-000000000002', B: '00000000-0000-4000-8000-000000000003' };
      function detail(name, status) { return { task: { schemaVersion: 1, taskId: ids[name], conversationId: origin, requestId: name === 'A' ? '00000000-0000-4000-8000-000000000004' : '00000000-0000-4000-8000-000000000005', content: 'Exact saved instructions ' + name, status, reason: status === 'needs_attention' ? 'uncertain_effect' : 'none', answer: null, cancelRequested: false }, archived: false, attentionClosedAt: null, resultId: null, retryOf: null, execution: null, createdAt: null, settledAt: null }; }
      const records = { A: detail('A', ${attention ? "'needs_attention'" : "'running'"}), B: detail('B', 'needs_attention') };
      function summary(value) { const { task, ...meta } = value; const { schemaVersion, content, answer, ...fields } = task; return { ...meta, ...fields, preview: content }; }
      const snapshot = () => ({ items: [summary(records.A), summary(records.B)], next: null });
      const originalPage = snapshot(); const pages = [], details = [];
      let holdPages = false, failPages = false, stalePages = false, holdDetails = false;
      Object.assign(host.dataset, { writes: '0', admissions: '0', heldPages: '0', heldDetails: '0' });
      const client = {
        async tasks() {
          if (failPages) throw new Error('runtime_unavailable');
          const value = stalePages ? originalPage : snapshot();
          if (!holdPages) return value;
          return new Promise(resolve => { pages.push(() => resolve(value)); host.dataset.heldPages = String(pages.length); });
        },
        async task(binding) {
          if (Object.keys(binding).length !== 2 || binding.conversationId !== origin) throw new Error('not_found');
          const name = binding.taskId === ids.A ? 'A' : binding.taskId === ids.B ? 'B' : null;
          if (!name) throw new Error('not_found');
          const value = structuredClone(records[name]);
          if (!holdDetails) return value;
          return new Promise(resolve => { details.push(() => resolve(value)); host.dataset.heldDetails = String(details.length); });
        },
        async closeAttention(input) {
          if (input.taskId !== ids.A || input.conversationId !== origin) throw new Error('not_found');
          host.dataset.writes = String(Number(host.dataset.writes) + 1); host.dataset.request = input.requestId;
          records.A.attentionClosedAt = '2026-10-18T00:00:00.000Z'; return summary(records.A);
        },
        async capabilities() { return []; },
        async result({ resultId }) { return { resultId, taskId: ids.A, conversationId: origin, requestId: records.A.task.requestId, answer: records.A.task.answer, routineId: null, occurrenceId: null, committedAt: null, sources: [], sourcesKnown: false }; },
        async admit() { host.dataset.admissions = String(Number(host.dataset.admissions) + 1); throw new Error('unexpected_admission'); },
      };
      const root = createRoot(host);
      function Harness() {
        const [target, setTarget] = useState(); const [mount, setMount] = useState(0);
        return <><button onClick={() => setTarget({ taskId: ids.B, conversationId: origin })}>Select B destination</button><button onClick={() => setMount(value => value + 1)}>Remount workspace</button>
          <TaskWorkspace key={mount} client={client} conversationId={origin} target={target} /></>;
      }
      host.addEventListener('workspace-control', event => {
        const action = event.detail;
        if (action === 'complete') { records.A.task.status = 'completed'; records.A.task.answer = 'Fresh committed answer A'; records.A.resultId = ids.A; }
        if (action === 'hold-details') holdDetails = true;
        if (action === 'release-details') { holdDetails = false; for (const release of details.splice(0)) release(); }
        if (action === 'hold-pages') holdPages = true;
        if (action === 'fail-pages') failPages = true;
        if (action === 'release-pages') { holdPages = false; for (const release of pages.splice(0)) release(); }
        if (action === 'stale-pages') { failPages = false; holdPages = false; stalePages = true; }
      });
      host.addEventListener('workspace-dispose', () => { flushSync(() => root.unmount()); host.remove(); });
      flushSync(() => root.render(<Harness />));
    ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
    // Activity attachment is independent of history reconciliation; omit only that
    // observer from this test bundle so fake task IDs never reach the actual bridge.
    plugins: [{ name: 'independent-activity-observer', setup(builder) {
      builder.onResolve({ filter: /^\.\/Activity$/ }, () => ({ path: 'Activity', namespace: 'workspace-test' }));
      builder.onLoad({ filter: /.*/, namespace: 'workspace-test' }, () => ({ contents: 'export function CapabilityActivity() { return null; }', loader: 'js' }));
    } }],
  });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const region = page.getByRole('region', { name: 'Mounted task workspace', exact: true });
  const control = (action: string) => region.evaluate((element, action) => element.dispatchEvent(new CustomEvent('workspace-control', { detail: action })), action);
  const row = (name: string) => region.getByRole('list', { name: 'Task summaries', exact: true }).getByRole('listitem').filter({ hasText: `Exact saved instructions ${name}` });
  const detail = region.getByRole('region', { name: 'Task details', exact: true });
  const dispose = () => region.evaluate(element => element.dispatchEvent(new Event('workspace-dispose')));
  return { region, row, detail, control, dispose };
}

test('TaskWorkspace: newer completed history supersedes selected running detail and preserves result/continuation controls', async ({ desktop }) => {
  const { region, row, detail, control, dispose } = await mountWorkspace(desktop, false);
  const calls = desktop.calls();
  try {
    await row('A').getByRole('button', { name: 'Task details', exact: true }).click();
    await expect(detail).toContainText('Status: running');
    await control('hold-details'); await control('complete');
    await region.getByRole('button', { name: 'Refresh first page', exact: true }).click();
    await expect(row('A')).toContainText('Status: completed');
    await expect(row('A').getByRole('button', { name: 'View committed result', exact: true })).toBeEnabled();
    await expect(row('A').getByRole('button', { name: 'Review a new task attempt', exact: true })).toBeEnabled();
    await expect(region.getByText('Current task detail unavailable. Loaded content is last confirmed and may be stale. Refresh the exact detail before another lifecycle decision.', { exact: true })).toBeVisible();
    await expect(detail.getByRole('region', { name: 'Saved task instructions', exact: true })).toHaveText('Exact saved instructions A');
    await expect(detail.getByRole('button', { name: 'Review a new task attempt', exact: true })).toHaveCount(0);
    await control('release-details'); await expect(detail).toContainText('Status: completed');
    await row('A').getByRole('button', { name: 'View committed result', exact: true }).click();
    await expect(region.getByRole('region', { name: 'Committed task result', exact: true })).toContainText('Fresh committed answer A');
    await row('A').getByRole('button', { name: 'Review a new task attempt', exact: true }).click();
    await region.getByRole('button', { name: 'Review task', exact: true }).click();
    await expect(region.getByRole('region', { name: 'Confirm task allowance', exact: true })).toContainText('Exact saved instructions A');
    await region.getByRole('button', { name: 'Cancel review', exact: true }).click();
    await expect(region).toHaveAttribute('data-writes', '0'); await expect(region).toHaveAttribute('data-admissions', '0');
    expect(desktop.calls()).toBe(calls); await desktop.capture('workspace-history-completion');
  } finally { await dispose(); }
});

test('TaskWorkspace: a delayed pre-closure page cannot restore open A after authoritative closure, destination B or remount', async ({ desktop }) => {
  const { region, row, detail, control, dispose } = await mountWorkspace(desktop, true);
  const calls = desktop.calls();
  try {
    await row('A').getByRole('button', { name: 'Task details', exact: true }).click();
    await expect(detail).toContainText('Attention check: open');
    await control('hold-pages'); await expect(region).toHaveAttribute('data-held-pages', '1');
    await control('fail-pages');
    await detail.getByRole('button', { name: 'I checked the effects — end attention check', exact: true }).click();
    await expect(detail).toContainText('Owner check ended at');
    const request = await region.getAttribute('data-request'); expect(request).toBeTruthy();
    await region.getByRole('button', { name: 'Select B destination', exact: true }).click();
    await expect(detail).toContainText('Exact saved instructions B');
    await control('release-pages');
    await expect(row('A')).toContainText('Owner check ended at');
    await expect(row('A').getByRole('button', { name: 'I checked the effects — end attention check', exact: true })).toHaveCount(0);
    await expect(row('B')).toContainText('Attention check: open');
    await control('stale-pages');
    await region.getByRole('button', { name: 'Remount workspace', exact: true }).click();
    await expect(detail).toContainText('Exact saved instructions B'); await expect(row('A')).toContainText('Owner check ended at');
    await expect(row('A').getByRole('button', { name: 'I checked the effects — end attention check', exact: true })).toHaveCount(0);
    await expect(region).toHaveAttribute('data-writes', '1'); await expect(region).toHaveAttribute('data-request', request!);
    await expect(region).toHaveAttribute('data-admissions', '0'); expect(desktop.calls()).toBe(calls);
    await desktop.capture('workspace-delayed-history-after-closure');
  } finally { await dispose(); }
});
