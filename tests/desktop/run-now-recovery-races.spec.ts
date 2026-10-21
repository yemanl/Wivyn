import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
// Supplemental mounted production panel with held recovery ports. Genuine custody across
// process restart is run-now-custody.spec.ts; this file covers held replies and focus.
async function mount(app: ElectronApplication, page: Page) {
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'run-now-recovery-races.tsx', loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Recovery races');
    Object.assign(host.style, { position: 'fixed', inset: '40px 4px 4px', background: 'var(--background)', zIndex: '100', display: 'flex', flexDirection: 'column', overflow: 'hidden' }); document.body.append(host);
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const input = { conversationId: id(1), routineId: id(2), requestId: id(3), expectedRevision: 3 };
    const entry = { input, capturedAt: '2026-10-21T00:00:00.000Z' };
    const ack = { occurrenceId: id(4), routineId: input.routineId, revision: 3, kind: 'run_now', scheduledAt: '2026-10-21T00:00:05.000Z', taskId: null, status: 'reserved', reason: 'none' };
    let connected = true, show = true, mount = 0, rerender, entries = [entry];
    const reads = [], compares = [], actions = [];
    host.dataset.reads = '0'; host.dataset.compares = '0'; host.dataset.actions = '0'; host.dataset.summaries = '0';
    const client = { capabilities: async () => [], pendingProposals: async () => ({ items: [], next: null }), resident: async () => ({ enabled: false, notifications: false }),
      inboxFiltered: async () => ({ items: [], next: null }), routinesFiltered: async () => ({ items: [], next: null }), occurrences: async () => ({ items: [], next: null }),
      runNow: async () => { throw new Error('runtime_unavailable'); },
      runNowRequests: {
        summaries: async () => { host.dataset.summaries = String(Number(host.dataset.summaries) + 1); return entries; },
        read: () => new Promise((resolve, reject) => { reads.push({ resolve, reject }); host.dataset.reads = String(reads.length); }),
        reconcile: () => new Promise((resolve, reject) => { compares.push({ resolve, reject }); host.dataset.compares = String(compares.length); }),
        acknowledge: proof => new Promise((resolve, reject) => { actions.push({ kind: 'acknowledge', proof, resolve, reject }); host.dataset.actions = String(actions.length); }),
        release: value => new Promise((resolve, reject) => { actions.push({ kind: 'release', value, resolve, reject }); host.dataset.actions = String(actions.length); }),
        retry: async () => { throw new Error('runtime_unavailable'); }, capture: async () => ack, legacyAck: async () => {},
      } };
    function Harness() { const [, set] = React.useState(0); rerender = () => set(n => n + 1);
      return <><button>Owner focus choice</button><div className="memory-content" style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {show && <ProactivePanel key={mount} conversationId={id(9)} connected={connected} client={client} readPlatform={async () => ({ resident: 'disabled', notification: 'disabled', navigation: null })}
          onBack={() => { show = false; rerender(); }} onLocked={() => {}} onAction={() => {}} onReference={() => ({ status: 'refused', message: 'diagnostic' })} />}</div></>;
    }
    host.addEventListener('recovery-control', e => { const v = e.detail;
      if (v.kind === 'read') { const read = reads[v.index]; if (v.failure) read.reject(new Error(v.failure)); else read.resolve(entry); }
      if (v.kind === 'compare') { const compare = compares[v.index];
        if (v.failure) compare.reject(new Error(v.failure));
        else if (v.disposition === 'absent') compare.resolve({ input, disposition: 'absent' });
        else compare.resolve({ input, disposition: 'accepted', acknowledgement: ack }); }
      if (v.kind === 'action') { const action = actions[v.index]; if (v.failure) action.reject(new Error(v.failure)); else { entries = []; action.resolve(); } }
      if (v.kind === 'settle') { entries = []; rerender(); }
      if (v.kind === 'disconnect') { connected = false; rerender(); } if (v.kind === 'reconnect') { connected = true; rerender(); }
      if (v.kind === 'remount') { mount++; show = true; rerender(); } if (v.kind === 'unmount') { show = false; rerender(); }
    }); const root = createRoot(host); host.addEventListener('recovery-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness/>));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Recovery races', exact: true });
  const region = host.getByRole('region', { name: 'Retained Run now requests', exact: true });
  const control = (detail: Record<string, unknown>) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('recovery-control', { detail })), detail);
  const open = async () => { await host.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click(); await expect(host.getByRole('button', { name: 'Refresh routines', exact: true })).toHaveAttribute('aria-disabled', 'false'); };
  return { host, region, control, open, detail: region.locator('[data-run-request-detail]'), dispose: () => host.evaluate(el => el.dispatchEvent(new Event('recovery-dispose'))) };
}
const OWNER = 'Owner focus choice';
for (const held of ['read', 'compare'] as const) for (const outcome of ['accepted', 'failed'] as const) test(`mounted held ${held} completion cannot steal deliberately moved focus or scroll (${outcome})`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open();
    await f.region.getByRole('button', { name: 'Inspect retained Run now: 00000000-0000-4000-8000-000000000002', exact: true }).click();
    if (held === 'compare') {
      await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
      await expect(f.host).toHaveAttribute('data-compares', '1');
    } else await expect(f.host).toHaveAttribute('data-reads', '1');
    // While the reply is held the owner deliberately moves focus to a non-recovery
    // control and scrolls the panel; the completion must not reclaim either.
    const owner = f.host.getByRole('button', { name: OWNER, exact: true });
    await owner.focus(); expect(await page.evaluate(() => document.activeElement!.textContent)).toBe(OWNER);
    // The outer container really scrolls (content is taller than the viewport).
    const outer = f.host.locator('[data-outer-scroll]');
    const scrolled = await outer.evaluate(el => { el.scrollTop = 240; return el.scrollTop; });
    expect(scrolled).toBeGreaterThan(0);
    const before = await f.region.innerText();
    if (held === 'compare') await f.control({ kind: 'compare', index: 0, disposition: outcome === 'accepted' ? 'accepted' : 'absent', failure: outcome === 'failed' ? 'runtime_unavailable' : undefined });
    else await f.control({ kind: 'read', index: 0, failure: outcome === 'failed' ? 'runtime_unavailable' : undefined });
    if (held === 'compare') await expect(f.region).toContainText(outcome === 'failed' ? 'unresolved' : outcome === 'accepted' ? 'Verified accepted' : 'Verified absent');
    else await expect(f.region).toContainText(outcome === 'failed' ? 'unresolved' : 'Request captured locally');
    // Held completion never steals the moved focus nor scrolls the owner's position.
    expect(await page.evaluate(() => document.activeElement!.textContent)).toBe(OWNER);
    expect(await outer.evaluate(el => el.scrollTop)).toBe(scrolled);
    // The exact retained tuple is still rendered; a held success did not replace it.
    if (held === 'read' && outcome === 'accepted') await expect(f.detail).toContainText('00000000-0000-4000-8000-000000000003');
    if (held === 'compare') expect(before).toContain('Exact retained request');
    // No later commit replays focus onto a recovery control either.
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' });
    expect(await page.evaluate(() => document.activeElement!.textContent)).toBe(OWNER);
  } finally { await f.dispose(); }
});
test('mounted recovery removal settles the parent operation and cannot replay focus on a later remount', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open();
    await f.region.getByRole('button', { name: 'Inspect retained Run now: 00000000-0000-4000-8000-000000000002', exact: true }).click();
    await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
    await f.control({ kind: 'compare', index: 0, disposition: 'accepted' });
    await expect(f.region).toContainText('Verified accepted');
    await f.region.getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click();
    await expect(f.host).toHaveAttribute('data-actions', '1');
    await f.control({ kind: 'action', index: 0 });
    // Removal restores focus to the discovery control exactly once.
    await expect(f.region.getByRole('button', { name: 'Refresh retained Run now requests', exact: true })).toBeFocused();
    await expect(f.region).toContainText('Matching local request removed');
    await expect(f.region.locator('[data-run-request-detail]')).toHaveCount(0);
    // The owner then moves focus; a remount must not replay the earlier restoration.
    const owner = f.host.getByRole('button', { name: OWNER, exact: true });
    await owner.focus();
    await f.control({ kind: 'remount' }); await f.open();
    expect(await page.evaluate(() => document.activeElement!.textContent)).toBe(OWNER);
    await expect(f.region.locator('[data-run-request-detail]')).toHaveCount(0);
  } finally { await f.dispose(); }
});
