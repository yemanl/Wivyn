import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
// Supplemental mounted production panel with held recovery ports. Genuine custody across
// process restart is run-now-custody.spec.ts; this file covers held replies, direct blur
// and removal focus against a real scrollable container.
async function mount(app: ElectronApplication, page: Page) {
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'run-now-recovery-races.tsx', loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Recovery races');
    Object.assign(host.style, { position: 'fixed', inset: '0', background: 'var(--background)', zIndex: '100', overflow: 'hidden' }); document.body.append(host);
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    // The retained tuple: seeded for held-reply focus cases, or the exact input captured
    // by a genuine connected parent Run now for the ownership case.
    let current = { input: { conversationId: id(1), routineId: id(2), requestId: id(3), expectedRevision: 3 }, capturedAt: '2026-10-21T00:00:00.000Z' };
    const ackOf = value => ({ occurrenceId: id(4), routineId: value.routineId, revision: value.expectedRevision, kind: 'run_now', scheduledAt: '2026-10-21T00:00:05.000Z', taskId: null, status: 'reserved', reason: 'none' });
    let connected = true, show = true, mount = 0, rerender, entries = [current], auto = false;
    const reads = [], compares = [], actions = [], parentWrites = [];
    host.dataset.reads = '0'; host.dataset.compares = '0'; host.dataset.actions = '0'; host.dataset.summaries = '0'; host.dataset.parentWrites = '0';
    const routine = { routineId: id(50), conversationId: id(1), title: 'Connected parent plan', content: 'Saved parent instructions', revision: 1, status: 'active',
      confirmedAt: '2026-10-20T00:00:00.000Z', nextAt: null, capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 60000 },
      schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' } };
    const client = { capabilities: async () => [], pendingProposals: async () => ({ items: [], next: null }), resident: async () => ({ enabled: false, notifications: false }),
      inboxFiltered: async () => ({ items: [], next: null }), routinesFiltered: async () => ({ items: [routine], next: null }), occurrences: async () => ({ items: [], next: null }),
      runNow: async () => { throw new Error('runtime_unavailable'); },
      runNowRequests: {
        summaries: async () => { host.dataset.summaries = String(Number(host.dataset.summaries) + 1); return entries; },
        // A genuine connected parent Run now: custody capture is held, so the parent panel
        // owns an unresolved operation registered for exactly this tuple.
        capture: value => new Promise((resolve, reject) => { current = { input: value, capturedAt: '2026-10-21T00:00:00.000Z' }; entries = [current]; host.dataset.capturedRoutineId = value.routineId;
          parentWrites.push({ value, resolve, reject }); host.dataset.parentWrites = String(parentWrites.length); rerender(); }),
        read: () => new Promise((resolve, reject) => { reads.push({ resolve, reject }); host.dataset.reads = String(reads.length); }),
        reconcile: value => { const proof = { input: value, disposition: 'accepted', acknowledgement: ackOf(value) };
          if (auto) return Promise.resolve(proof);
          return new Promise((resolve, reject) => { compares.push({ proof, resolve, reject }); host.dataset.compares = String(compares.length); }); },
        acknowledge: proof => { if (auto) { entries = []; return Promise.resolve(); }
          return new Promise((resolve, reject) => { actions.push({ kind: 'acknowledge', proof, resolve, reject }); host.dataset.actions = String(actions.length); }); },
        release: value => new Promise((resolve, reject) => { actions.push({ kind: 'release', value, resolve, reject }); host.dataset.actions = String(actions.length); }),
        retry: async () => { throw new Error('runtime_unavailable'); }, legacyAck: async () => {},
      } };
    function Harness() { const [, set] = React.useState(0); rerender = () => set(n => n + 1);
      // Two mounted production panels: the recovery view (conversation 9) and an
      // independent connected writer (conversation 8). A write in the second panel does
      // not make the recovery view busy, which is the only way a genuine parent
      // operation can be in flight while recovery removal runs.
      return <><button>Owner focus choice</button>
        <div data-outer-scroll="" style={{ height: '260px', overflow: 'auto' }}>
          <div className="memory-content" style={{ minHeight: '1400px' }}>
            {show && <section data-panel="recovery"><ProactivePanel key={'r' + mount} conversationId={id(9)} connected={connected} client={client} readPlatform={async () => ({ resident: 'disabled', notification: 'disabled', navigation: null })}
              onBack={() => { show = false; rerender(); }} onLocked={() => {}} onAction={() => {}} onReference={() => ({ status: 'refused', message: 'diagnostic' })} /></section>}
            <section data-panel="writer"><ProactivePanel conversationId={id(8)} connected={connected} client={client} readPlatform={async () => ({ resident: 'disabled', notification: 'disabled', navigation: null })}
              onBack={() => {}} onLocked={() => {}} onAction={() => {}} onReference={() => ({ status: 'refused', message: 'diagnostic' })} /></section>
          </div>
        </div></>; }
    host.addEventListener('recovery-control', e => { const v = e.detail;
      if (v.kind === 'read') { const read = reads[v.index]; if (v.failure) read.reject(new Error(v.failure)); else read.resolve(current); }
      if (v.kind === 'compare') { const compare = compares[v.index];
        if (v.failure) compare.reject(new Error(v.failure));
        else if (v.disposition === 'absent') compare.resolve({ input: current.input, disposition: 'absent' });
        else compare.resolve(compare.proof); }
      if (v.kind === 'action') { const action = actions[v.index]; if (v.failure) action.reject(new Error(v.failure)); else { entries = []; action.resolve(); } }
      if (v.kind === 'parent') { const write = parentWrites[v.index]; if (v.failure) write.reject(new Error(v.failure)); else write.resolve(ackOf(write.value)); }
      if (v.kind === 'auto') { auto = true; }
      if (v.kind === 'disconnect') { connected = false; rerender(); } if (v.kind === 'reconnect') { connected = true; rerender(); }
      if (v.kind === 'remount') { mount++; show = true; rerender(); } if (v.kind === 'unmount') { show = false; rerender(); }
    }); const root = createRoot(host); host.addEventListener('recovery-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness/>));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Recovery races', exact: true });
  const recoveryPanel = host.locator('[data-panel="recovery"]');
  const writerPanel = host.locator('[data-panel="writer"]');
  const region = recoveryPanel.getByRole('region', { name: 'Retained Run now requests', exact: true });
  const control = (detail: Record<string, unknown>) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('recovery-control', { detail })), detail);
  const open = async () => {
    for (const panel of [recoveryPanel, writerPanel]) {
      await panel.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
      await expect(panel.getByRole('button', { name: 'Refresh routines', exact: true })).toHaveAttribute('aria-disabled', 'false');
    }
  };
  const owner = host.getByRole('button', { name: 'Owner focus choice', exact: true });
  const outer = host.locator('[data-outer-scroll]');
  const detail = region.locator('[data-run-request-detail]');
  /** Starts the exact inspection whose read is held, then resolves it so the detail and
   *  its controls actually render before any comparison or action is attempted. */
  const inspectAndResolve = async () => {
    await region.getByRole('button', { name: /^Inspect retained Run now: /u }).click();
    await expect(host).toHaveAttribute('data-reads', '1');
    await control({ kind: 'read', index: 0 });
    await expect(detail).toBeVisible();
  };
  return { host, region, recoveryPanel, writerPanel, control, open, owner, outer, detail, inspectAndResolve, dispose: () => host.evaluate(el => el.dispatchEvent(new Event('recovery-dispose'))) };
}
const OWNER = 'Owner focus choice';
const active = (page: Page) => page.evaluate(() => document.activeElement!.textContent ?? '');
for (const held of ['read', 'compare'] as const) for (const outcome of ['accepted', 'failed'] as const) test(`mounted held ${held} completion cannot steal deliberately moved focus or scroll (${outcome})`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open();
    if (held === 'compare') {
      await f.inspectAndResolve();
      await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
      await expect(f.host).toHaveAttribute('data-compares', '1');
    } else {
      await f.region.getByRole('button', { name: /^Inspect retained Run now: /u }).click();
      await expect(f.host).toHaveAttribute('data-reads', '1');
    }
    // A real scrollable outer container with content taller than its viewport.
    const scrolled = await f.outer.evaluate(el => { el.scrollTop = 200; return el.scrollTop; });
    expect(scrolled).toBeGreaterThan(0);
    const panelTop = await f.region.evaluate(el => el.getBoundingClientRect().top);
    // The owner deliberately moves focus to a non-recovery control while the reply holds.
    await f.owner.focus(); expect(await active(page)).toBe(OWNER);
    if (held === 'compare') await f.control({ kind: 'compare', index: 0, disposition: outcome === 'accepted' ? 'accepted' : 'absent', failure: outcome === 'failed' ? 'runtime_unavailable' : undefined });
    else await f.control({ kind: 'read', index: 0, failure: outcome === 'failed' ? 'runtime_unavailable' : undefined });
    await expect(f.region).toContainText(held === 'compare'
      ? (outcome === 'failed' ? 'unresolved' : outcome === 'accepted' ? 'Verified accepted' : 'Verified absent')
      : (outcome === 'failed' ? 'unresolved' : 'Request captured locally'));
    expect(await active(page)).toBe(OWNER);
    expect(await f.outer.evaluate(el => el.scrollTop)).toBe(scrolled);
    expect(await f.region.evaluate(el => el.getBoundingClientRect().top)).toBe(panelTop);
    // No later commit replays focus onto a recovery control either.
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' });
    expect(await active(page)).toBe(OWNER);
  } finally { await f.dispose(); }
});
for (const kind of ['acknowledge', 'release'] as const) for (const moved of ['focus', 'blur'] as const) test(`mounted held ${kind} removal keeps a deliberate ${moved} instead of stealing focus`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.inspectAndResolve();
    await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
    await f.control({ kind: 'compare', index: 0, disposition: kind === 'acknowledge' ? 'accepted' : 'absent' });
    await expect(f.region).toContainText(kind === 'acknowledge' ? 'Verified accepted' : 'Verified absent');
    await f.region.getByRole('button', { name: kind === 'acknowledge' ? 'Acknowledge accepted request' : 'Release retained request', exact: true }).click();
    await expect(f.host).toHaveAttribute('data-actions', '1');
    const scrolled = await f.outer.evaluate(el => { el.scrollTop = 200; return el.scrollTop; });
    expect(scrolled).toBeGreaterThan(0);
    // The owner deliberately moves focus or directly blurs while cleanup is still held.
    if (moved === 'focus') { await f.owner.focus(); expect(await active(page)).toBe(OWNER); }
    else await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    const panelTop = await f.region.evaluate(el => el.getBoundingClientRect().top);
    await f.control({ kind: 'action', index: 0 });
    await expect(f.region).toContainText('Matching local request removed');
    if (moved === 'focus') expect(await active(page)).toBe(OWNER);
    else expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    expect(await f.outer.evaluate(el => el.scrollTop)).toBe(scrolled);
    expect(await f.region.evaluate(el => el.getBoundingClientRect().top)).toBe(panelTop);
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' });
    expect(await active(page)).toBe(moved === 'focus' ? OWNER : '');
  } finally { await f.dispose(); }
});
test('mounted removal returns focus to discovery when the initiating action still owns it', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.inspectAndResolve();
    await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
    await f.control({ kind: 'compare', index: 0, disposition: 'accepted' });
    await f.region.getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click();
    await expect(f.host).toHaveAttribute('data-actions', '1');
    await f.control({ kind: 'action', index: 0 });
    await expect(f.region).toContainText('Matching local request removed');
    await expect(f.region.getByRole('button', { name: 'Refresh retained Run now requests', exact: true })).toBeFocused();
    await expect(f.detail).toHaveCount(0);
    // Remount without any intervening navigation: the earlier restoration is not replayed.
    await f.owner.focus(); expect(await active(page)).toBe(OWNER);
    const summariesBefore = Number(await f.host.getAttribute('data-summaries'));
    await f.control({ kind: 'remount' });
    // The remounted view really re-read discovery, then left the owner's focus alone.
    await expect.poll(async () => Number(await f.host.getAttribute('data-summaries'))).toBeGreaterThan(summariesBefore);
    expect(await active(page)).toBe(OWNER);
    await expect(f.detail).toHaveCount(0);
  } finally { await f.dispose(); }
});
test('mounted authoritative removal settles a genuine connected parent operation and preserves replacement ownership', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open();
    // A genuine connected parent Run now in the independent writer panel: its custody
    // capture is held, so that panel owns an unresolved operation registered for exactly
    // this retained tuple while the recovery view stays interactive.
    await f.writerPanel.getByRole('button', { name: 'Run now', exact: true }).first().click();
    await expect(f.host).toHaveAttribute('data-parent-writes', '1');
    await f.inspectAndResolve();
    await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
    await f.control({ kind: 'compare', index: 0, disposition: 'accepted' });
    await expect(f.region).toContainText('Verified accepted');
    // Authoritative removal in the recovery view settles that exact registered operation.
    await f.region.getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click();
    await expect(f.host).toHaveAttribute('data-actions', '1');
    await f.control({ kind: 'action', index: 0 });
    await expect(f.region).toContainText('Matching local request removed');
    // The held parent reply now arrives. Because removal settled that exact operation,
    // its completion retires the owning write instead of leaving it retained forever.
    await f.control({ kind: 'auto' });
    await f.control({ kind: 'parent', index: 0 });
    await expect(f.writerPanel.getByRole('button', { name: 'Retry original operation', exact: true })).toHaveCount(0);
    // A replacement write is owned independently and is not refused as a retained
    // operation: the earlier settlement neither blocks nor steals the newer one.
    const runNow = f.writerPanel.getByRole('button', { name: 'Run now', exact: true }).first();
    await expect(runNow).toBeEnabled(); await runNow.click();
    await expect(f.host).toHaveAttribute('data-parent-writes', '2');
    await expect(f.writerPanel).not.toContainText('Resolve the retained original operation');
    await f.control({ kind: 'parent', index: 1 });
    await expect(f.writerPanel.getByRole('button', { name: 'Retry original operation', exact: true })).toHaveCount(0);
  } finally { await f.dispose(); }
});
