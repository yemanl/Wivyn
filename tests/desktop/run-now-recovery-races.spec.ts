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
    let captureHeld = true;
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
        // A genuine connected parent Run now. Its custody capture replaces the retained
        // tuple with the exact captured binding. The reply may be held (default) or made
        // to fail immediately, which is the realistic unknown-reply state after which only
        // recovery settlement can retire the owning operation.
        capture: value => { current = { input: value, capturedAt: '2026-10-21T00:00:00.000Z' }; entries = [current];
          host.dataset.capturedRoutineId = value.routineId; host.dataset.capturedRequestId = value.requestId;
          host.dataset.parentWrites = String(Number(host.dataset.parentWrites) + 1);
          if (!captureHeld) return Promise.reject(new Error('runtime_unavailable'));
          return new Promise((resolve, reject) => { parentWrites.push({ value, resolve, reject }); }); },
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
      if (v.kind === 'capture-held') { captureHeld = v.value !== false; }
      if (v.kind === 'discover') { entries = [current]; rerender(); }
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
const activeText = (page: Page) => page.evaluate(() => document.activeElement!.textContent ?? '');
const isBody = (page: Page) => page.evaluate(() => document.activeElement === document.body);
for (const held of ['read', 'compare'] as const) for (const outcome of ['success', 'failure'] as const) test(`mounted held ${held} ${outcome} after a direct blur keeps body focus, the panel and outer scroll`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open();
    // Resolve the prerequisite inspection, then hold the reply that is under test.
    if (held === 'compare') {
      await f.inspectAndResolve();
      await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).focus();
      expect(await activeText(page)).toBe('Compare retained request');
      await page.keyboard.press('Enter');
      await expect(f.host).toHaveAttribute('data-compares', '1');
    } else {
      const inspect = f.region.getByRole('button', { name: /^Inspect retained Run now: /u });
      await inspect.focus(); expect(await activeText(page)).toMatch(/^Inspect retained Run now: /u);
      await page.keyboard.press('Enter');
      await expect(f.host).toHaveAttribute('data-reads', '1');
    }
    // A real scrollable outer container with content taller than its viewport.
    const scrolled = await f.outer.evaluate(el => { el.scrollTop = 200; return el.scrollTop; });
    expect(scrolled).toBeGreaterThan(0);
    const panelTop = await f.region.evaluate(el => el.getBoundingClientRect().top);
    const before = await f.region.innerText();
    // The initiator is still mounted and still owns focus; blur it directly to
    // nonfocusable content while the reply is held.
    expect(await page.evaluate(() => document.activeElement !== document.body)).toBe(true);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    expect(await isBody(page)).toBe(true);
    if (held === 'compare') await f.control({ kind: 'compare', index: 0, disposition: outcome === 'success' ? 'accepted' : 'absent', failure: outcome === 'failure' ? 'runtime_unavailable' : undefined });
    else await f.control({ kind: 'read', index: 0, failure: outcome === 'failure' ? 'runtime_unavailable' : undefined });
    await expect(f.region).toContainText(held === 'compare'
      ? (outcome === 'failure' ? 'unresolved' : 'Verified')
      : (outcome === 'failure' ? 'unresolved' : 'Request captured locally'));
    // The completion must not steal focus back to the panel or scroll the owner away.
    expect(await isBody(page)).toBe(true);
    expect(await f.outer.evaluate(el => el.scrollTop)).toBe(scrolled);
    expect(await f.region.evaluate(el => el.getBoundingClientRect().top)).toBe(panelTop);
    if (held === 'compare') {
      // The already-rendered detail is unchanged by the held comparison outcome.
      expect(before).toContain('Exact retained request');
      await expect(f.detail).toContainText('00000000-0000-4000-8000-000000000003');
    } else if (outcome === 'success') {
      // A successful inspection legitimately renders the detail, but focus stays put.
      await expect(f.detail).toContainText('00000000-0000-4000-8000-000000000003');
      expect(await isBody(page)).toBe(true);
    } else {
      await expect(f.detail).toHaveCount(0);
    }
    // Later commits cannot replay the retired focus either.
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' });
    expect(await isBody(page)).toBe(true);
    expect(await f.outer.evaluate(el => el.scrollTop)).toBe(scrolled);
  } finally { await f.dispose(); }
});
for (const held of ['read', 'compare'] as const) test(`mounted held ${held} completion keeps a deliberate owner focus move (${held})`, async ({ desktop }) => {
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
    const scrolled = await f.outer.evaluate(el => { el.scrollTop = 200; return el.scrollTop; });
    expect(scrolled).toBeGreaterThan(0);
    const panelTop = await f.region.evaluate(el => el.getBoundingClientRect().top);
    await f.owner.focus(); expect(await activeText(page)).toBe(OWNER);
    if (held === 'compare') await f.control({ kind: 'compare', index: 0, disposition: 'accepted' });
    else await f.control({ kind: 'read', index: 0 });
    await expect(f.region).toContainText(held === 'compare' ? 'Verified accepted' : 'Request captured locally');
    expect(await activeText(page)).toBe(OWNER);
    expect(await f.outer.evaluate(el => el.scrollTop)).toBe(scrolled);
    expect(await f.region.evaluate(el => el.getBoundingClientRect().top)).toBe(panelTop);
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' });
    expect(await activeText(page)).toBe(OWNER);
  } finally { await f.dispose(); }
});
for (const kind of ['acknowledge', 'release'] as const) test(`mounted held ${kind} removal preserves a deliberate owner focus move (${kind})`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.inspectAndResolve();
    await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
    await f.control({ kind: 'compare', index: 0, disposition: kind === 'acknowledge' ? 'accepted' : 'absent' });
    await expect(f.region).toContainText(kind === 'acknowledge' ? 'Verified accepted' : 'Verified absent');
    const action = f.region.getByRole('button', { name: kind === 'acknowledge' ? 'Acknowledge accepted request' : 'Release retained request', exact: true });
    await action.focus();
    expect(await activeText(page)).toBe(kind === 'acknowledge' ? 'Acknowledge accepted request' : 'Release retained request');
    await page.keyboard.press('Enter');
    await expect(f.host).toHaveAttribute('data-actions', '1');
    const scrolled = await f.outer.evaluate(el => { el.scrollTop = 200; return el.scrollTop; });
    expect(scrolled).toBeGreaterThan(0);
    // The owner deliberately moves focus to a still-mounted control while cleanup is held.
    await f.owner.focus(); expect(await activeText(page)).toBe(OWNER);
    const panelTop = await f.region.evaluate(el => el.getBoundingClientRect().top);
    await f.control({ kind: 'action', index: 0 });
    await expect(f.region).toContainText('Matching local request removed');
    // Removal must not steal the moved focus and must not scroll the owner away.
    expect(await activeText(page)).toBe(OWNER);
    expect(await f.outer.evaluate(el => el.scrollTop)).toBe(scrolled);
    expect(await f.region.evaluate(el => el.getBoundingClientRect().top)).toBe(panelTop);
    // Later commits cannot replay it either, and a later direct blur is left alone.
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' });
    expect(await activeText(page)).toBe(OWNER);
    await page.evaluate(() => (document.activeElement as HTMLElement).blur());
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' });
    expect(await isBody(page)).toBe(true);
  } finally { await f.dispose(); }
});
for (const kind of ['acknowledge', 'release'] as const) test(`mounted held ${kind} removal restores discovery only because its own control was removed (${kind})`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.inspectAndResolve();
    await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
    await f.control({ kind: 'compare', index: 0, disposition: kind === 'acknowledge' ? 'accepted' : 'absent' });
    const action = f.region.getByRole('button', { name: kind === 'acknowledge' ? 'Acknowledge accepted request' : 'Release retained request', exact: true });
    await action.focus(); await page.keyboard.press('Enter');
    await expect(f.host).toHaveAttribute('data-actions', '1');
    // Starting the action clears proof, so this very control unmounts while cleanup is
    // still held: the owner has not moved anywhere, and focus is lost to the body.
    await expect(f.region.getByRole('button', { name: kind === 'acknowledge' ? 'Acknowledge accepted request' : 'Release retained request', exact: true })).toHaveCount(0);
    expect(await isBody(page)).toBe(true);
    const scrolled = await f.outer.evaluate(el => { el.scrollTop = 200; return el.scrollTop; });
    expect(scrolled).toBeGreaterThan(0);
    const panelTop = await f.region.evaluate(el => el.getBoundingClientRect().top);
    await f.control({ kind: 'action', index: 0 });
    await expect(f.region).toContainText('Matching local request removed');
    // Focus returns to discovery because the initiating control itself was removed, and
    // the panel does not scroll the owner's position away.
    await expect(f.region.getByRole('button', { name: 'Refresh retained Run now requests', exact: true })).toBeFocused();
    expect(await f.outer.evaluate(el => el.scrollTop)).toBe(scrolled);
    expect(await f.region.evaluate(el => el.getBoundingClientRect().top)).toBe(panelTop);
    // That restoration is one-shot: a later commit does not replay it.
    await f.owner.focus(); expect(await activeText(page)).toBe(OWNER);
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' });
    expect(await activeText(page)).toBe(OWNER);
  } finally { await f.dispose(); }
});
test('mounted recovery removal retires a finished unknown parent operation and preserves replacement ownership', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open();
    // The writer's genuine Run now finishes with an unknown reply: no held completion can
    // retire the operation later, so only authoritative recovery removal can.
    await f.control({ kind: 'capture-held', value: false });
    await f.writerPanel.getByRole('button', { name: 'Run now', exact: true }).first().click();
    await expect(f.host).toHaveAttribute('data-parent-writes', '1');
    await expect(f.writerPanel.getByRole('button', { name: 'Retry original operation', exact: true })).toBeVisible();
    // The captured binding is a different tuple than the seeded one, so discovery must be
    // explicitly refreshed and the exact captured routine awaited before inspection.
    const capturedRoutine = (await f.host.getAttribute('data-captured-routine-id'))!;
    const capturedControl = (await f.host.getAttribute('data-captured-request-id'))!;
    const summariesBefore = Number(await f.host.getAttribute('data-summaries'));
    await f.region.getByRole('button', { name: 'Refresh retained Run now requests', exact: true }).click();
    await expect.poll(async () => Number(await f.host.getAttribute('data-summaries'))).toBeGreaterThan(summariesBefore);
    const inspect = f.region.getByRole('button', { name: `Inspect retained Run now: ${capturedRoutine}`, exact: true });
    await expect(inspect).toBeEnabled(); await inspect.click();
    await expect(f.host).toHaveAttribute('data-reads', '1');
    await f.control({ kind: 'read', index: 0 });
    await expect(f.detail).toBeVisible();
    // The displayed detail is the exact captured binding, not the earlier seed.
    await expect(f.detail).toContainText(capturedRoutine);
    await expect(f.detail).toContainText(capturedControl);
    await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
    await f.control({ kind: 'compare', index: 0, disposition: 'accepted' });
    await expect(f.region).toContainText('Verified accepted');
    await f.region.getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click();
    await expect(f.host).toHaveAttribute('data-actions', '1');
    await f.control({ kind: 'action', index: 0 });
    await expect(f.region).toContainText('Matching local request removed');
    // Recovery removal itself retired that exact registered operation: the retained
    // unknown-reply control is gone without any held completion being resolved.
    await expect(f.writerPanel.getByRole('button', { name: 'Retry original operation', exact: true })).toHaveCount(0);
    // A replacement write is owned independently, is not refused as a retained operation,
    // and its own completion does not resurrect the earlier one.
    const runNow = f.writerPanel.getByRole('button', { name: 'Run now', exact: true }).first();
    await expect(runNow).toBeEnabled(); await runNow.click();
    await expect(f.host).toHaveAttribute('data-parent-writes', '2');
    await expect(f.writerPanel).not.toContainText('Resolve the retained original operation');
    await expect(f.writerPanel.getByRole('button', { name: 'Retry original operation', exact: true })).toBeVisible();
  } finally { await f.dispose(); }
});
test('mounted recovery removal settles a held parent completion without blocking a replacement', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open();
    // Held-completion variant: the parent reply is still in flight when removal runs, so
    // its settlement must be deferred to its own completion rather than dropped.
    await f.writerPanel.getByRole('button', { name: 'Run now', exact: true }).first().click();
    await expect(f.host).toHaveAttribute('data-parent-writes', '1');
    const capturedRoutine = (await f.host.getAttribute('data-captured-routine-id'))!;
    const summariesBefore = Number(await f.host.getAttribute('data-summaries'));
    await f.region.getByRole('button', { name: 'Refresh retained Run now requests', exact: true }).click();
    await expect.poll(async () => Number(await f.host.getAttribute('data-summaries'))).toBeGreaterThan(summariesBefore);
    await f.region.getByRole('button', { name: `Inspect retained Run now: ${capturedRoutine}`, exact: true }).click();
    await expect(f.host).toHaveAttribute('data-reads', '1');
    await f.control({ kind: 'read', index: 0 });
    await f.detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
    await f.control({ kind: 'compare', index: 0, disposition: 'accepted' });
    await f.region.getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click();
    await expect(f.host).toHaveAttribute('data-actions', '1');
    await f.control({ kind: 'action', index: 0 });
    await expect(f.region).toContainText('Matching local request removed');
    // The held parent reply completes: its post-success path consumes the deferred
    // settlement and retires the owning operation.
    await f.control({ kind: 'auto' });
    await f.control({ kind: 'parent', index: 0 });
    await expect(f.writerPanel.getByRole('button', { name: 'Retry original operation', exact: true })).toHaveCount(0);
    const runNow = f.writerPanel.getByRole('button', { name: 'Run now', exact: true }).first();
    await expect(runNow).toBeEnabled(); await runNow.click();
    await expect(f.host).toHaveAttribute('data-parent-writes', '2');
  } finally { await f.dispose(); }
});
