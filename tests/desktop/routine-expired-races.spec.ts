import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './fixtures.js';
// Supplemental mounted ports for ordering/focus. Native storage/expiry and full
// process recovery use the separate genuine routine-expired.spec.ts journeys.
async function mount(app: ElectronApplication, page: Page) {
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'expired-review-races.tsx', loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Expired review races');
    Object.assign(host.style, { position: 'fixed', inset: '35px 4px 4px', background: 'var(--background)', zIndex: '100', display: 'flex', flexDirection: 'column', overflow: 'hidden' }); document.body.append(host);
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const p = { proposalId: id(1), routineId: id(2), conversationId: id(3), expectedRevision: 0, title: 'Expired original', content: '<original saved instructions>', schedule: { kind: 'once', zone: 'UTC', at: '2020-01-01T00:00:00.000Z' }, capabilities: [], budget: { modelRequests: 2, toolCalls: 0, durationMs: 120000 }, digest: 'a'.repeat(64), expiresAt: '2020-01-01T00:15:00.000Z' };
    const other = { ...p, proposalId: id(4), routineId: id(5), title: 'Newer destination', content: 'Newer exact instructions' };
    let navigation = id(10), connected = true, visible = true, version = 0, render, holdProposal = false, holdRoutine = true, failNavigation = false, holdPages = false;
    const reads = [], routineReads = [], pageReads = [], writes = [], previews = new Map();
    host.dataset.pages = '0'; host.dataset.pageSettled = '0'; host.dataset.reads = '0'; host.dataset.routines = '0'; host.dataset.writes = '0'; host.dataset.confirm = '0'; host.dataset.payloads = '[]';
    const client = {
      inboxFiltered: async () => ({ items: [], next: null }), resident: async () => ({ enabled: false, notifications: false }),
      inboxItem: async ({ itemId }) => ({ itemId, eventId: itemId, conversationId: p.conversationId, taskId: null, routineId: itemId === id(10) ? p.routineId : other.routineId, target: { kind: 'routine_proposal', proposalId: itemId === id(10) ? p.proposalId : other.proposalId }, createdAt: p.expiresAt, read: false, hidden: false }),
      routinesFiltered: async () => ({ items: [], next: null }),
      pendingProposals: async () => {
        if (!holdPages) return { items: [], next: null };
        try { return await new Promise((resolve, reject) => { pageReads.push({ resolve, reject }); host.dataset.pages = String(pageReads.length); }); }
        finally { host.dataset.pageSettled = String(Number(host.dataset.pageSettled) + 1); }
      }, capabilities: async () => [],
      proposal: async ({ proposalId }) => {
        if (proposalId === other.proposalId && failNavigation) throw new Error('runtime_unavailable');
        if (previews.has(proposalId)) return { state: 'pending', proposal: previews.get(proposalId) };
        if (proposalId === p.proposalId && holdProposal) return new Promise((resolve, reject) => { reads.push({ resolve, reject }); host.dataset.reads = String(reads.length); });
        return { state: 'expired', proposal: proposalId === p.proposalId ? p : other };
      },
      routine: async () => { if (!holdRoutine) throw new Error('not_found'); return new Promise((resolve, reject) => { routineReads.push({ resolve, reject }); host.dataset.routines = String(routineReads.length); }); },
      propose: input => new Promise((resolve, reject) => { writes.push({ input, resolve, reject }); host.dataset.writes = String(writes.length); host.dataset.payloads = JSON.stringify(writes.map(w => w.input)); }),
      confirm: async () => { host.dataset.confirm = String(Number(host.dataset.confirm) + 1); return {}; }
    };
    function App() { const [, change] = React.useState(0); render = () => change(n => n + 1); return <><button>Owner focus choice</button><div style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>{visible && <ProactivePanel key={version} conversationId={id(99)} client={client} connected={connected} onBack={() => { visible = false; render(); }} onLocked={() => {}} onAction={() => {}} onReference={() => ({ status: 'refused', message: 'diagnostic' })} readPlatform={async () => ({ resident: 'disabled', notification: 'disabled', navigation })} />}</div></>; }
    host.addEventListener('expired-control', e => { const v = e.detail;
      if (v.kind === 'hold-page') holdPages = true;
      if (v.kind === 'page-read') { holdPages = false; const r = pageReads[v.index]; if (v.failure) r.reject(new Error(v.failure)); else r.resolve({ items: [], next: null }); }
      if (v.kind === 'hold-proposal') holdProposal = true;
      if (v.kind === 'proposal-read') { holdProposal = false; const r = reads[v.index]; if (v.failure) r.reject(new Error(v.failure)); else r.resolve({ state: v.state || 'expired', proposal: v.mismatch ? { ...p, conversationId: id(88) } : p }); }
      if (v.kind === 'routine-read') { holdRoutine = false; const r = routineReads[v.index]; if (v.exists) r.resolve({ routineId: p.routineId }); else r.reject(new Error(v.failure || 'not_found')); }
      if (v.kind === 'write') { const w = writes[v.index]; if (v.failure) w.reject(new Error(v.failure)); else { const proposal = { ...w.input, digest: 'b'.repeat(64), expiresAt: '2099-01-01T00:15:00.000Z' }; previews.set(proposal.proposalId, proposal); w.resolve(proposal); } }
      if (v.kind === 'navigate') { failNavigation = !!v.failure; navigation = id(11); }
      if (v.kind === 'disconnect') { connected = false; render(); }
      if (v.kind === 'reconnect') { connected = true; render(); }
      if (v.kind === 'unmount') { visible = false; render(); }
      if (v.kind === 'remount') { visible = true; version++; render(); }
    });
    const root = createRoot(host); host.addEventListener('expired-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<App />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Expired review races', exact: true });
  const center = host.getByRole('region', { name: 'Routines', exact: true });
  const control = (detail: { kind: string; index?: number; failure?: string; exists?: boolean; mismatch?: boolean; state?: string }) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('expired-control', { detail })), detail);
  const prepare = center.getByRole('button', { name: 'Prepare a fresh review', exact: true }); await expect(prepare).toBeEnabled();
  return { host, center, control, prepare, editor: host.getByRole('form', { name: 'Modify routine', exact: true }), owner: host.getByRole('button', { name: 'Owner focus choice', exact: true }), dispose: () => host.evaluate(el => el.dispatchEvent(new Event('expired-dispose'))) };
}

for (const ownerMoved of [false, true]) test(`mounted fresh eligibility waits for authoritative absence and respects ${ownerMoved ? 'owner movement and blur' : 'keyboard entry/cancel/review focus'}`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 560));
    await page.emulateMedia({ forcedColors: 'active', reducedMotion: 'reduce' });
    await f.prepare.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-routines', '1'); await expect(f.host.getByRole('status').filter({ hasText: 'Checking the exact expired proposal' })).toBeVisible();
    await expect(f.editor).toHaveCount(0); await expect(f.host).toHaveAttribute('data-writes', '0');
    if (ownerMoved) { await f.owner.focus(); await f.owner.evaluate(el => (el as HTMLElement).blur()); }
    await f.control({ kind: 'routine-read', index: 0 });
    const text = f.editor.getByLabel('Instructions', { exact: true }); await expect(text).toHaveValue('<original saved instructions>');
    if (ownerMoved) expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    else { await expect(text).toBeFocused(); await expect(text).toBeInViewport(); }
    await text.fill('Edited recovered definition'); await f.editor.getByLabel('UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)', { exact: true }).fill('2099-01-01T00:00:00.000Z');
    const review = f.editor.getByRole('button', { name: 'Review modified plan', exact: true }); await expect(review).toHaveAttribute('aria-disabled', 'false'); await review.focus(); await page.keyboard.press('Space');
    await expect(f.host).toHaveAttribute('data-writes', '1'); await f.control({ kind: 'write', index: 0, failure: 'runtime_unavailable' });
    const frozen = JSON.parse((await f.host.getAttribute('data-payloads'))!)[0];
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'reconnect' }); await expect(f.host).toHaveAttribute('data-writes', '1');
    await f.control({ kind: 'remount' }); await f.host.getByRole('navigation').getByRole('button', { name: 'Routines', exact: true }).click();
    await expect(f.editor.getByLabel('Instructions', { exact: true })).toHaveValue('Edited recovered definition');
    await f.editor.getByLabel('Instructions', { exact: true }).fill('Newer unsubmitted text');
    const retry = f.host.getByRole('button', { name: 'Retry original operation', exact: true }); await retry.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-writes', '2');
    expect(JSON.parse((await f.host.getAttribute('data-payloads'))!)).toEqual([frozen, frozen]);
    await f.control({ kind: 'write', index: 1 });
    // A newer editor value is not consumed by settlement of its older operation.
    await expect(f.editor.getByLabel('Instructions', { exact: true })).toHaveValue('Newer unsubmitted text'); await expect(f.host).toHaveAttribute('data-confirm', '0'); expect(desktop.calls()).toBe(0);
    await f.host.getByRole('button', { name: 'Cancel modifications', exact: true }).click(); await expect(f.editor).toHaveCount(0); await expect(f.center.getByRole('button', { name: 'Refresh routines', exact: true })).toBeFocused();
    await desktop.capture('expired-routine-eligibility-frozen-retry-focus');
  } finally { await f.dispose(); }
});

for (const transition of ['navigate', 'disconnect', 'unmount'] as const) test(`mounted delayed expired eligibility cannot install a draft after ${transition}`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.control({ kind: 'hold-proposal' }); await f.prepare.click(); await expect(f.host).toHaveAttribute('data-reads', '1');
    await f.control({ kind: transition });
    if (transition === 'navigate') await expect(f.center).toContainText('Newer destination');
    else if (transition === 'disconnect') await expect(f.host).toContainText('Engine connection unavailable');
    else await expect(f.center).toHaveCount(0);
    await f.control({ kind: 'proposal-read', index: 0 }); await expect(f.editor).toHaveCount(0); await expect(f.host).toHaveAttribute('data-routines', '0'); await expect(f.host).toHaveAttribute('data-writes', '0');
    if (transition === 'navigate') await expect(f.center).not.toContainText('Expired original');
    expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});

for (const failure of ['runtime_unavailable', 'exists', 'mismatch'] as const) test(`mounted eligibility ${failure} preserves original and offers explicit retry without effects`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    if (failure === 'mismatch') await f.control({ kind: 'hold-proposal' });
    await f.prepare.focus(); await page.keyboard.press('Space');
    if (failure === 'mismatch') { await expect(f.host).toHaveAttribute('data-reads', '1'); await f.control({ kind: 'proposal-read', index: 0, mismatch: true }); }
    else { await expect(f.host).toHaveAttribute('data-routines', '1'); await f.control({ kind: 'routine-read', index: 0, ...(failure === 'exists' ? { exists: true } : { failure }) }); }
    await expect(f.host.getByRole('alert').filter({ hasText: 'Could not prepare this expired first-time plan' })).toBeVisible(); await expect(f.editor).toHaveCount(0); await expect(f.center).toContainText('<original saved instructions>');
    await expect(f.center.getByRole('button', { name: 'Confirm this exact plan', exact: true })).toBeDisabled(); await expect(f.prepare).toBeEnabled();
    await expect(f.host).toHaveAttribute('data-writes', '0'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});


for (const code of ['conflict', 'runtime_unavailable'] as const) for (const unavailable of [false, true]) test(`mounted late ${code} cannot replace a newer saved ${unavailable ? 'destination refusal' : 'preview'}`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.prepare.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-routines', '1');
    await f.control({ kind: 'routine-read', index: 0 });
    const instructions = f.editor.getByLabel('Instructions', { exact: true }); await expect(instructions).toBeFocused();
    await instructions.fill('Exact retained review instructions');
    await f.editor.getByLabel('UTC instant (YYYY-MM-DDTHH:mm:ss.sssZ)', { exact: true }).fill('2099-01-01T00:00:00.000Z');
    const review = f.editor.getByRole('button', { name: 'Review modified plan', exact: true }); await expect(review).toHaveAttribute('aria-disabled', 'false'); await review.focus(); await page.keyboard.press('Space');
    await expect(f.host).toHaveAttribute('data-writes', '1'); const payloads = await f.host.getAttribute('data-payloads');
    await f.control({ kind: 'navigate', ...(unavailable ? { failure: 'runtime_unavailable' } : {}) });
    const destinationError = 'Could not open saved destination. Refresh authoritative Engine state.';
    if (unavailable) await expect(f.center.getByRole('alert')).toHaveText(destinationError);
    else { await expect(f.center).toContainText('Newer exact instructions'); await expect(f.host.getByRole('alert')).toHaveCount(0); }
    await f.owner.focus(); await f.owner.evaluate(el => (el as HTMLElement).blur());
    await f.control({ kind: 'write', index: 0, failure: code });
    const retry = f.host.getByRole('button', { name: 'Retry original operation', exact: true });
    if (code === 'runtime_unavailable') await expect(retry).toBeEnabled(); else { await expect(f.prepare).toBeEnabled(); await expect(retry).toHaveCount(0); }
    if (unavailable) await expect(f.center.getByRole('alert')).toHaveText(destinationError);
    else { await expect(f.center).toContainText('Newer exact instructions'); await expect(f.host.getByRole('alert')).toHaveCount(0); }
    await expect(instructions).toHaveValue('Exact retained review instructions'); expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect(f.host).toHaveAttribute('data-payloads', payloads!); await expect(f.host).toHaveAttribute('data-writes', '1'); await expect(f.host).toHaveAttribute('data-confirm', '0'); expect(desktop.calls()).toBe(0);
    await desktop.capture('expired-routine-stale-failure-presentation');
  } finally { await f.dispose(); }
});


for (const unavailable of [false, true]) test(`mounted explicit routine refresh failure preserves newer saved ${unavailable ? 'refusal' : 'preview'} and owner focus`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.control({ kind: 'hold-page' });
    const refresh = f.center.getByRole('button', { name: 'Refresh routines', exact: true });
    await refresh.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-pages', '1');
    const payloads = await f.host.getAttribute('data-payloads');
    await f.control({ kind: 'navigate', ...(unavailable ? { failure: 'runtime_unavailable' } : {}) });
    const destinationError = 'Could not open saved destination. Refresh authoritative Engine state.';
    if (unavailable) await expect(f.center.getByRole('alert')).toHaveText(destinationError);
    else { await expect(f.center).toContainText('Newer exact instructions'); await expect(f.host.getByRole('alert')).toHaveCount(0); }
    await f.owner.focus(); await f.owner.evaluate(el => (el as HTMLElement).blur());
    await f.control({ kind: 'page-read', index: 0, failure: 'runtime_unavailable' }); await expect(f.host).toHaveAttribute('data-page-settled', '1');
    if (unavailable) await expect(f.center.getByRole('alert')).toHaveText(destinationError);
    else { await expect(f.center).toContainText('Newer exact instructions'); await expect(f.host.getByRole('alert')).toHaveCount(0); }
    await expect(f.host.getByText('Could not refresh pending proposals. Refresh authoritative Engine state.', { exact: true })).toHaveCount(0);
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await expect(f.host).toHaveAttribute('data-payloads', payloads!); await expect(f.host).toHaveAttribute('data-writes', '0'); await expect(f.host).toHaveAttribute('data-confirm', '0'); expect(desktop.calls()).toBe(0);
    await desktop.capture('expired-routine-stale-explicit-refresh');
  } finally { await f.dispose(); }
});
