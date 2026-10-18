import { build } from 'esbuild';
import { resolve } from 'node:path';
import { test, expect } from './fixtures.js';

// Controlled asynchronous ports in a separate mounted region. The actual bridge,
// native stores and provider are untouched; proactive.spec.ts supplies their evidence.
test('Attention controller mounted in Electron: reordered reads/replies, unknown remount recovery and disconnected controls', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true });
  const calls = desktop.calls();
  const bundle = await build({
    stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'attention-races.tsx', loader: 'tsx', contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import { flushSync } from 'react-dom';
      import { TaskDetails } from './features/tasks/TaskHistory';
      import { createAttentionSession, createTaskDetail, initialTaskDetail } from './features/tasks/attention-controller';
      const host = document.createElement('section'); host.setAttribute('aria-label', 'Mounted attention races'); host.setAttribute('role', 'region');
      Object.assign(host.style, { position: 'fixed', inset: '70px 10px 10px 10px', overflow: 'auto', background: 'var(--background)', padding: '8px', zIndex: '100' }); document.body.append(host);
      const root = createRoot(host); const bindings = { A: { taskId: 'A', conversationId: 'B-origin' }, B: { taskId: 'B', conversationId: 'B-origin' } };
      const reads = [], writes = []; let view = initialTaskDetail;
      function detail(binding, closed) { return { task: { schemaVersion: 1, ...binding, requestId: 'original-' + binding.taskId, content: 'Saved instructions ' + binding.taskId, status: 'needs_attention', reason: 'uncertain_effect', answer: null, cancelRequested: false }, archived: true, attentionClosedAt: closed ? '2026-10-18T00:00:00.000Z' : null, retryOf: null, resultId: null, execution: null, createdAt: null, settledAt: null }; }
      const client = {
        task(binding) { return new Promise((resolve, reject) => { reads.push({ binding, resolve, reject }); host.dataset.reads = String(reads.length); }); },
        closeAttention(input) { return new Promise((resolve, reject) => { writes.push({ input, resolve, reject }); host.dataset.writes = String(writes.length); host.dataset.request = input.requestId; }); },
      };
      const session = createAttentionSession(client); const publish = value => { view = value; render(); }; let controller = createTaskDetail(client, session, publish);
      function render() {
        const op = session.get('B-origin'); const disabled = !view.connected || view.status !== 'ready' || op?.status === 'saving';
        flushSync(() => root.render(<>
          <button onClick={() => controller.select(bindings.A)}>Select A</button><button onClick={() => controller.select(bindings.B)}>Select B</button>
          <button onClick={() => controller.refresh()}>Refresh detail</button>
          <button onClick={() => { controller.dispose(); view = initialTaskDetail; controller = createTaskDetail(client, session, publish); controller.select(bindings.A); }}>Remount panel</button>
          <button onClick={() => controller.connection(false)}>Disconnect detail</button>
          <p role="status">{view.status} / {view.binding?.taskId}</p>
          {op && <p role="alert">{op.message}</p>}
          {op && ['unknown', 'refused'].includes(op.status) && <button disabled={disabled} onClick={() => controller.retry()}>Retry captured closure</button>}
          {view.detail && <TaskDetails detail={view.detail} busy={disabled} onCloseAttention={binding => controller.close(binding)} onRetry={() => { host.dataset.reviews = String(Number(host.dataset.reviews || 0) + 1); }} />}
        </>));
      }
      session.subscribe(render);
      host.addEventListener('attention-response', event => {
        const { kind, index, failure, closed } = event.detail;
        const pending = (kind === 'read' ? reads : writes)[index];
        if (failure) pending.reject(new Error(failure)); else pending.resolve(kind === 'read' ? detail(pending.binding, closed) : {});
      });
      host.addEventListener('attention-dispose', () => { controller.dispose(); flushSync(() => root.unmount()); host.remove(); }); render();
    ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' },
  });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const region = page.getByRole('region', { name: 'Mounted attention races', exact: true });
  const settle = (kind: 'read' | 'write', index: number, extra: { failure?: string; closed?: boolean } = {}) => region.evaluate((element, value) => element.dispatchEvent(new CustomEvent('attention-response', { detail: value })), { kind, index, ...extra });
  const button = (name: string) => region.getByRole('button', { name, exact: true });
  const detail = region.getByRole('region', { name: 'Task details', exact: true });
  const close = () => detail.getByRole('button', { name: 'I checked the effects — end attention check', exact: true });
  try {
    await button('Select A').click(); await expect(region).toHaveAttribute('data-reads', '1');
    await button('Select B').click(); await expect(region).toHaveAttribute('data-reads', '2');
    await settle('read', 1); await expect(detail).toContainText('Saved instructions B');
    await settle('read', 0); await expect(detail).toContainText('Saved instructions B');
    await button('Select A').click(); await button('Select B').click();
    await settle('read', 3); await settle('read', 2, { failure: 'PRIVATE_FAILURE' });
    await expect(detail).toContainText('Saved instructions B'); await expect(region).not.toContainText('PRIVATE_FAILURE');
    await close().click(); await expect(region).toHaveAttribute('data-writes', '1');
    await button('Select A').click(); await settle('read', 4); await settle('write', 0);
    await expect(detail).toContainText('Saved instructions A'); await expect(region).toHaveAttribute('data-reads', '5');
    // A confirmed B mutation cannot change the selected A destination or resend.
    await close().click(); await expect(region).toHaveAttribute('data-writes', '2');
    const request = await region.getAttribute('data-request');
    await settle('write', 1, { failure: 'runtime_unavailable' }); await expect(region).toHaveAttribute('data-reads', '6');
    await settle('read', 5); await expect(button('Retry captured closure')).toBeEnabled();
    await button('Remount panel').click(); await expect(region).toHaveAttribute('data-reads', '7');
    await expect(button('Retry captured closure')).toBeDisabled(); await settle('read', 6);
    await button('Retry captured closure').focus(); await page.keyboard.press('Enter');
    await expect(region).toHaveAttribute('data-writes', '3'); await expect(region).toHaveAttribute('data-request', request!);
    await page.keyboard.press('Space'); await expect(region).toHaveAttribute('data-writes', '3');
    await settle('write', 2); await expect(region).toHaveAttribute('data-reads', '8');
    await settle('read', 7, { failure: 'runtime_unavailable' });
    await expect(close()).toBeDisabled(); await expect(region.getByRole('status', { exact: true }).first()).toContainText('unavailable');
    await button('Refresh detail').click(); await settle('read', 8, { closed: true });
    await expect(detail).toContainText('Owner check ended at'); await expect(close()).toHaveCount(0);
    await expect(region).toHaveAttribute('data-writes', '3');
    await button('Disconnect detail').click(); await expect(detail.getByRole('button', { name: 'Review a new task attempt' })).toBeDisabled();
    expect(desktop.calls()).toBe(calls); await desktop.capture('attention-mounted-reply-races');
  } finally { await region.evaluate(element => element.dispatchEvent(new Event('attention-dispose'))); }
});
