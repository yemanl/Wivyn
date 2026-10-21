import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { ElectronApplication, Page } from '@playwright/test';
import { test, expect } from './fixtures.js';

// Supplemental mounted production panel/controllers with held public ports.
// Genuine native execution and full process restart are in routine-repair.spec.ts.
async function mount(app: ElectronApplication, page: Page) {
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'routine-repair-races.tsx', loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Routine repair races');
    Object.assign(host.style, { position: 'fixed', inset: '40px 4px 4px', background: 'var(--background)', zIndex: '100', display: 'flex', flexDirection: 'column', overflow: 'hidden' }); document.body.append(host);
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
    const a = { id: id(1), label: 'Duplicate <label>' }, b = { id: id(2), label: 'Duplicate <label>' };
    let r = { routineId: id(10), conversationId: id(11), title: 'Repair source', content: 'Saved exact instructions', revision: 3, status: 'paused', confirmedAt: '2026-10-20T00:00:00.000Z', nextAt: null,
      capabilities: [a, b], budget: { modelRequests: 3, toolCalls: 1, durationMs: 123457 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-20T09:00:00.000Z' } };
    const reads = [], writes = [], pages = [], previews = new Map(); let connected = true, show = true, mount = 0, rerender, holdPages = false;
    host.dataset.pages = '0'; host.dataset.locked = 'false'; host.dataset.discovery = '0'; host.dataset.proposals = '0'; host.dataset.confirmations = '0'; host.dataset.payloads = '[]';
    const client = { capabilities: () => new Promise((resolve, reject) => { reads.push({ resolve, reject }); host.dataset.discovery = String(reads.length); }),
      routinesFiltered: async () => { if (holdPages) await new Promise((resolve, reject) => { pages.push({ resolve, reject }); host.dataset.pages = String(pages.length); }); return { items: [r], next: null }; }, routine: async () => r, occurrences: async () => ({ items: [], next: null }),
      pendingProposals: async () => ({ items: [], next: null }), proposal: async ({ proposalId }) => { if (!previews.has(proposalId)) throw new Error('not_found'); return { proposal: previews.get(proposalId), state: 'pending' }; },
      propose: input => new Promise((resolve, reject) => { writes.push({ input, resolve, reject }); host.dataset.proposals = String(writes.length); host.dataset.payloads = JSON.stringify(writes.map(w => w.input)); }),
      confirm: async input => { host.dataset.confirmations = String(Number(host.dataset.confirmations) + 1); const p = previews.get(input.proposalId); r = { ...r, ...p, revision: r.revision + 1, status: 'active' }; return r; },
      resident: async () => ({ enabled: false, notifications: false }), inboxFiltered: async () => ({ items: [], next: null }) };
    function Harness() {
      const [, setVersion] = React.useState(0); rerender = () => setVersion(n => n + 1);
      return <><button>Owner focus choice</button><div className="memory-content" style={{ flex: 1, minHeight: 0, overflow: 'hidden' }}>
        {show && <ProactivePanel key={mount} conversationId={id(99)} client={client} connected={connected} readPlatform={async () => ({ resident: 'disabled', notification: 'disabled', navigation: null })}
        onBack={() => { show = false; rerender(); }} onLocked={value => { host.dataset.locked = String(value); }} onAction={() => {}} onReference={() => ({ status: 'refused', message: 'diagnostic' })} />}</div></>;
    }
    host.addEventListener('repair-control', e => {
      const v = e.detail;
      if (v.kind === 'discovery') { const read = reads[v.index]; if (v.failure) read.reject(new Error('private diagnostic')); else read.resolve(v.choices === 'empty' ? [] : v.choices === 'relabeled' ? [{ ...a, label: 'Changed current label' }, b] : v.choices === 'replaced' ? [{ ...a, id: id(4) }, b] : [a, b]); }
      if (v.kind === 'proposal') { const write = writes[v.index]; if (v.failure) write.reject(new Error(v.failure)); else { const p = { ...write.input, digest: 'a'.repeat(64), expiresAt: '2099-10-20T09:15:00.000Z' }; previews.set(p.proposalId, p); write.resolve(p); } }
      if (v.kind === 'hold-page') holdPages = true;
      if (v.kind === 'page') { holdPages = false; const read = pages[v.index]; if (v.failure) read.reject(new Error(v.failure)); else read.resolve(); }
      if (v.kind === 'disconnect') { connected = false; rerender(); }
      if (v.kind === 'reconnect') { connected = true; rerender(); }
      if (v.kind === 'remount') { mount++; show = true; rerender(); }
      if (v.kind === 'unmount') { show = false; rerender(); }
      if (v.kind === 'revision') { r = { ...r, revision: r.revision + 1 }; }
    });
    const root = createRoot(host); host.addEventListener('repair-dispose', () => { flushSync(() => root.unmount()); host.remove(); }); flushSync(() => root.render(<Harness />));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Routine repair races', exact: true });
  const control = (detail: { kind: string; index?: number; choices?: string; failure?: string }) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('repair-control', { detail })), detail);
  const routines = host.getByRole('region', { name: 'Routines', exact: true });
  const open = async () => {
    await host.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
    await expect(routines.getByRole('button', { name: 'Modify plan', exact: true })).toBeEnabled();
  };
  const tools = host.getByRole('group', { name: 'Tools for the modified plan', exact: true });
  const editor = host.getByRole('form', { name: 'Modify routine', exact: true });
  return { host, control, open, routines, tools, editor, refresh: tools.getByRole('button', { name: 'Refresh routine capabilities', exact: true }), review: editor.getByRole('button', { name: 'Review modified plan', exact: true }),
    dispose: () => host.evaluate(el => el.dispatchEvent(new Event('repair-dispose'))) };
}

test('mounted routine repair exact-pair discovery, reordered failure/success, edits during refresh and focus-safe removal', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await expect(f.host).toHaveAttribute('data-discovery', '1');
    await f.refresh.click(); await expect(f.host).toHaveAttribute('data-discovery', '2');
    await f.control({ kind: 'discovery', index: 1, choices: 'relabeled' });
    const obsolete = f.tools.getByRole('checkbox', { name: /Unavailable saved selection/ });
    await expect(obsolete).toBeChecked(); await expect(f.tools.getByRole('checkbox', { name: /Changed current label/ })).not.toBeChecked(); await expect(f.tools.getByRole('checkbox', { name: /Changed current label/ })).toBeDisabled();
    await f.control({ kind: 'discovery', index: 0, failure: 'runtime_unavailable' }); await expect(f.tools.getByText(/Routine capability discovery unavailable/)).toHaveCount(0);
    await obsolete.focus(); await page.keyboard.press('Space'); await expect(obsolete).toHaveCount(0); await expect(f.refresh).toBeFocused(); await expect(f.refresh).toBeInViewport();
    await f.refresh.click(); await expect(f.host).toHaveAttribute('data-discovery', '3');
    // Latest deliberate removal remains authoritative when the refresh resolves.
    await f.tools.getByRole('checkbox', { name: /Duplicate <label>/ }).uncheck();
    await f.control({ kind: 'discovery', index: 2, choices: 'both' });
    await expect(f.tools.getByRole('checkbox')).toHaveCount(2); await expect(f.tools.getByRole('checkbox').nth(0)).not.toBeChecked(); await expect(f.tools.getByRole('checkbox').nth(1)).not.toBeChecked();
    await f.refresh.click(); await f.control({ kind: 'discovery', index: 3, failure: 'runtime_unavailable' }); await expect(f.review).toHaveAttribute('aria-disabled', 'true'); await expect(f.tools.getByRole('alert')).toContainText('not an empty discovery');
    await f.refresh.focus(); await page.keyboard.press('Enter'); await f.control({ kind: 'discovery', index: 4, choices: 'empty' }); await expect(f.tools.getByText('No capabilities currently available.', { exact: true })).toBeVisible(); await expect(f.review).toHaveAttribute('aria-disabled', 'false');
    await f.refresh.click(); await f.refresh.click(); await f.control({ kind: 'discovery', index: 6, choices: 'empty' }); await f.control({ kind: 'discovery', index: 5, choices: 'both' });
    await expect(f.tools.getByRole('checkbox')).toHaveCount(0); await expect(f.refresh).toBeFocused();
    await f.review.click(); await expect(f.host).toHaveAttribute('data-proposals', '1');
    const owner = f.host.getByRole('button', { name: 'Owner focus choice', exact: true }); await owner.focus(); await owner.evaluate(el => (el as HTMLElement).blur());
    await f.control({ kind: 'proposal', index: 0 }); await expect(f.editor).toHaveCount(0); await expect(f.routines.getByRole('button', { name: 'Confirm this exact plan', exact: true })).toBeEnabled();
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true); await expect(f.host).toHaveAttribute('data-confirmations', '0'); expect(desktop.calls()).toBe(0);
    await desktop.capture('routine-repair-discovery-focus-races');
  } finally { await f.dispose(); }
});

for (const replacement of [false, true]) test(`mounted unknown proposal retains original UUID/payload through disconnect/remount; ${replacement ? 'replacement draft survives' : 'original draft settles to exact preview'}`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: 0, choices: 'both' });
    await f.tools.getByRole('checkbox').nth(1).uncheck();
    const instructions = f.editor.getByLabel('Instructions', { exact: true });
    await expect(instructions).toHaveAccessibleName('Instructions'); await expect(instructions).toHaveValue('Saved exact instructions');
    const instructionsId = await instructions.getAttribute('id'); expect(instructionsId).toBeTruthy();
    await f.editor.getByText('Instructions', { exact: true }).click(); await expect(instructions).toBeFocused();
    await instructions.fill(''); await expect(instructions).toHaveValue(''); await expect(instructions).toHaveAccessibleName('Instructions');
    await instructions.fill('Frozen original repair'); await expect(instructions).toHaveValue('Frozen original repair');
    await expect(instructions).toHaveAttribute('id', instructionsId!); await expect(instructions).toHaveAccessibleName('Instructions');
    await f.editor.getByLabel('Model requests', { exact: true }).fill('4');
    await f.editor.getByLabel('Tool calls', { exact: true }).fill('0');
    await f.editor.getByLabel('Duration in milliseconds', { exact: true }).fill('100001');
    await f.review.click(); await expect(f.host).toHaveAttribute('data-proposals', '1'); const frozen = JSON.parse((await f.host.getAttribute('data-payloads'))!)[0];
    await f.control({ kind: 'disconnect' }); await f.control({ kind: 'proposal', index: 0, failure: 'runtime_unavailable' });
    await f.control({ kind: 'reconnect' }); await expect(f.host).toHaveAttribute('data-proposals', '1');
    await f.control({ kind: 'remount' }); await f.open(); await expect(f.host).toHaveAttribute('data-discovery', '2');
    await f.control({ kind: 'discovery', index: 1, choices: 'both' });
    await expect(f.editor.getByLabel('Instructions', { exact: true })).toHaveValue('Frozen original repair');
    await expect(f.editor.getByLabel('Duration in milliseconds', { exact: true })).toHaveValue('100001');
    expect(frozen.budget).toEqual({ modelRequests: 4, toolCalls: 0, durationMs: 100001 });
    if (replacement) {
      await f.control({ kind: 'revision' }); await f.routines.getByRole('button', { name: 'Refresh routines', exact: true }).click();
      await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: 2, choices: 'replaced' });
      await f.editor.getByLabel('Title', { exact: true }).fill('Replacement editor survives');
      await expect(f.editor.getByLabel('Duration in milliseconds', { exact: true })).toHaveValue('123457');
      await f.editor.getByLabel('Tool calls', { exact: true }).fill('');
      await f.editor.getByLabel('Duration in milliseconds', { exact: true }).fill('1001');
    }
    await expect(f.review).toHaveAttribute('aria-disabled', 'true');
    const retry = f.host.getByRole('button', { name: 'Retry original operation', exact: true }); await retry.focus(); await page.keyboard.press('Space'); await expect(f.host).toHaveAttribute('data-proposals', '2');
    expect(JSON.parse((await f.host.getAttribute('data-payloads'))!)).toEqual([frozen, frozen]);
    await f.control({ kind: 'proposal', index: 1 }); await expect(retry).toHaveCount(0);
    if (replacement) { await expect(f.editor.getByLabel('Tool calls', { exact: true })).toHaveValue(''); await expect(f.editor.getByLabel('Duration in milliseconds', { exact: true })).toHaveValue('1001'); await expect(f.editor.getByLabel('Title', { exact: true })).toHaveValue('Replacement editor survives'); await expect(f.refresh).toBeFocused(); await expect(f.refresh).toBeInViewport(); await expect(f.routines.getByRole('button', { name: 'Confirm this exact plan', exact: true })).toHaveCount(0); }
    else { await expect(f.editor).toHaveCount(0); await expect(f.routines.getByRole('button', { name: 'Confirm this exact plan', exact: true })).toBeFocused(); }
    await expect(f.host).toHaveAttribute('data-confirmations', '0'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});

test('mounted obsolete discovery after unmount/disconnect and definite proposal conflict retain editable original revision', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click();
    await f.control({ kind: 'unmount' }); await f.control({ kind: 'discovery', index: 0, choices: 'empty' });
    await f.control({ kind: 'remount' }); await f.open(); await f.control({ kind: 'discovery', index: 1, choices: 'both' }); await expect(f.tools.getByRole('checkbox').nth(0)).toBeChecked();
    await f.refresh.click(); await f.control({ kind: 'disconnect' }); await f.control({ kind: 'discovery', index: 2, choices: 'empty' }); await f.control({ kind: 'reconnect' });
    await expect(f.review).toHaveAttribute('aria-disabled', 'true'); await f.refresh.click(); await f.control({ kind: 'discovery', index: 3, choices: 'both' });
    await f.review.focus(); await page.keyboard.press('Enter'); await f.control({ kind: 'proposal', index: 0, failure: 'conflict' });
    await expect(f.editor.getByLabel('Instructions', { exact: true })).toHaveValue('Saved exact instructions'); await expect(f.review).toBeFocused();
    await expect(f.host.getByRole('button', { name: 'Retry original operation', exact: true })).toHaveCount(0);
    await f.review.click(); await expect(f.host).toHaveAttribute('data-proposals', '2');
    const inputs = JSON.parse((await f.host.getAttribute('data-payloads'))!); expect(inputs[0].proposalId).not.toBe(inputs[1].proposalId); expect(inputs[1].expectedRevision).toBe(3);
    await f.control({ kind: 'proposal', index: 1 }); await expect(f.routines.getByRole('button', { name: 'Confirm this exact plan', exact: true })).toBeFocused(); await expect(f.host).toHaveAttribute('data-confirmations', '0');
  } finally { await f.dispose(); }
});

test('authoritative late proposal settlement retires the retained operation after remount without replay or obsolete presentation', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: 0, choices: 'both' });
    await f.review.click(); await expect(f.host).toHaveAttribute('data-proposals', '1');
    await f.control({ kind: 'remount' }); await f.open(); await f.control({ kind: 'discovery', index: 1, choices: 'both' });
    await expect(f.host.getByRole('button', { name: 'Retry original operation', exact: true })).toBeVisible();
    const owner = f.host.getByRole('button', { name: 'Owner focus choice', exact: true }); await owner.focus();
    await f.control({ kind: 'proposal', index: 0 });
    await expect(f.editor).toHaveCount(0); await expect(f.host.getByRole('button', { name: 'Retry original operation', exact: true })).toHaveCount(0);
    await expect(f.host.getByText(/A previous reply is unknown|Reply unknown/)).toHaveCount(0);
    await expect(f.routines.getByRole('button', { name: 'Confirm this exact plan', exact: true })).toHaveCount(0); await expect(owner).toBeFocused();
    await expect(f.host).toHaveAttribute('data-proposals', '1'); await expect(f.host).toHaveAttribute('data-confirmations', '0');
    await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: 2, choices: 'both' }); await expect(f.review).toHaveAttribute('aria-disabled', 'false');
  } finally { await f.dispose(); }
});


test('mounted remount serializes the original proposal and retry, then preserves a newer unknown proposal and its exact explicit retry', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: 0, choices: 'both' });
    await f.review.click(); await expect(f.host).toHaveAttribute('data-proposals', '1');
    await f.control({ kind: 'remount' }); await f.open(); await f.control({ kind: 'discovery', index: 1, choices: 'both' });
    const retry = f.host.getByRole('button', { name: 'Retry original operation', exact: true }); await expect(retry).toBeDisabled();
    // Guard direct handler activation too; an unsettled original cannot be resent.
    await retry.dispatchEvent('click'); await expect(f.host).toHaveAttribute('data-proposals', '1'); await expect(f.host).toHaveAttribute('data-locked', 'true');
    await f.control({ kind: 'proposal', index: 0 }); await expect(retry).toHaveCount(0); await expect(f.host).toHaveAttribute('data-locked', 'false');
    await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: 2, choices: 'both' });
    await f.editor.getByLabel('Title', { exact: true }).fill('Newer retained repair'); await f.review.click(); await expect(f.host).toHaveAttribute('data-proposals', '2');
    const payload = JSON.parse((await f.host.getAttribute('data-payloads'))!)[1];
    await f.control({ kind: 'proposal', index: 0 }); // An already-settled old response has no newer ownership.
    await f.control({ kind: 'proposal', index: 1, failure: 'runtime_unavailable' }); await expect(retry).toBeEnabled();
    await expect(f.editor.getByLabel('Title', { exact: true })).toHaveValue('Newer retained repair'); await expect(f.host).toHaveAttribute('data-locked', 'false');
    await f.control({ kind: 'remount' }); await f.open(); await f.control({ kind: 'discovery', index: 3, choices: 'both' }); await expect(retry).toBeEnabled();
    await retry.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-proposals', '3');
    expect(JSON.parse((await f.host.getAttribute('data-payloads'))!).slice(1)).toEqual([payload, payload]);
    await f.control({ kind: 'proposal', index: 2 }); await expect(retry).toHaveCount(0);
    await expect(f.routines.getByRole('list', { name: 'Plans awaiting confirmation' })).toContainText('Newer retained repair'); await expect(f.host).toHaveAttribute('data-confirmations', '0');
    expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});

for (const failure of [false, true]) test(`mounted cancellation during held routine-page ${failure ? 'failure' : 'success'} uses a persistent keyboard fallback and respects owner movement`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 560));
  try {
    await f.open();
    for (const moved of [false, true]) {
      await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: moved ? 1 : 0, choices: 'both' });
      await f.control({ kind: 'hold-page' }); await f.routines.getByRole('button', { name: 'Refresh routines', exact: true }).click();
      await expect(f.host).toHaveAttribute('data-pages', moved ? '2' : '1');
      const cancel = f.host.getByRole('button', { name: 'Cancel modifications', exact: true });
      await cancel.focus(); await page.keyboard.press(moved ? 'Space' : 'Enter'); await expect(f.editor).toHaveCount(0);
      const tab = f.host.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true });
      await expect(tab).toBeFocused(); await expect(tab).toBeInViewport();
      const owner = f.host.getByRole('button', { name: 'Owner focus choice', exact: true }); if (moved) await owner.focus();
      await f.control({ kind: 'page', index: moved ? 1 : 0, ...(failure ? { failure: 'runtime_unavailable' } : {}) });
      await expect(moved ? owner : tab).toBeFocused(); await expect(f.host).toHaveAttribute('data-proposals', '0');
      if (failure) { await f.routines.getByRole('button', { name: 'Refresh routines', exact: true }).click(); await expect(f.routines.getByRole('button', { name: 'Modify plan', exact: true })).toBeEnabled(); }
    }
    expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});

for (const choices of ['empty', 'replaced', 'relabeled']) test(`mounted current-checkbox retirement after ${choices} discovery restores focus after rendering without stealing owner movement`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.setSize(760, 560));
  try {
    await f.open();
    for (const moved of ['stay', 'other', 'blur']) {
      const base = moved === 'stay' ? 0 : moved === 'other' ? 2 : 4;
      await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: base, choices: 'both' });
      await f.refresh.focus(); await page.keyboard.press('Enter');
      const current = f.tools.getByRole('checkbox').nth(0); await current.focus(); await expect(current).toBeFocused();
      const owner = f.host.getByRole('button', { name: 'Owner focus choice', exact: true });
      if (moved !== 'stay') { await owner.focus(); if (moved === 'blur') await owner.evaluate(el => (el as HTMLElement).blur()); }
      await f.control({ kind: 'discovery', index: base + 1, choices });
      await expect(f.tools.getByRole('checkbox', { name: /Unavailable saved selection/ }).first()).toBeChecked();
      if (moved === 'stay') { await expect(f.refresh).toBeFocused(); await expect(f.refresh).toBeInViewport(); }
      if (moved === 'other') await expect(owner).toBeFocused();
      if (moved === 'blur') expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      await expect(f.review).toHaveAttribute('aria-disabled', 'true');
      await f.host.getByRole('button', { name: 'Cancel modifications', exact: true }).click();
    }
    await expect(f.host).toHaveAttribute('data-proposals', '0'); await expect(f.host).toHaveAttribute('data-confirmations', '0'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});

for (const status of ['loading', 'unavailable'] as const) for (const failure of [false, true]) test(`mounted Space deselection during ${status} discovery recovers focus through later ${failure ? 'failure' : 'success'} and respects deliberate focus movement`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  await app.evaluate(({ BrowserWindow }, width) => BrowserWindow.getAllWindows()[0]!.setSize(width, width === 760 ? 560 : 700), failure ? 760 : 900);
  try {
    await f.open(); let nextRead = 0;
    for (const moved of ['stay', 'other', 'blur']) {
      await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click(); await f.control({ kind: 'discovery', index: nextRead++, choices: 'both' });
      await f.refresh.click(); let held = nextRead++;
      await expect(f.host).toHaveAttribute('data-discovery', String(nextRead));
      if (status === 'unavailable') {
        await f.control({ kind: 'discovery', index: held, failure: 'runtime_unavailable' });
        await expect(f.tools.getByRole('alert')).toContainText('Routine capability discovery unavailable');
      } else await expect(f.tools.getByRole('status')).toContainText('Reading current routine capabilities');
      const current = f.tools.getByRole('checkbox').nth(0);
      await expect(current).toBeChecked(); await expect(current).toBeEnabled();
      await current.evaluate(el => el.setAttribute('data-deselect-probe', 'same-current-input'));
      await current.focus(); await page.keyboard.press('Space');
      await expect(current).not.toBeChecked(); await expect(current).toBeDisabled();
      await expect(current).toHaveAttribute('data-deselect-probe', 'same-current-input');
      await expect(f.refresh).toBeFocused(); await expect(f.refresh).toBeInViewport();
      await expect(f.review).toHaveAttribute('aria-disabled', 'true');
      if (status === 'unavailable') { await f.refresh.click(); held = nextRead++; await expect(f.host).toHaveAttribute('data-discovery', String(nextRead)); }
      const owner = f.host.getByRole('button', { name: 'Owner focus choice', exact: true });
      if (moved !== 'stay') { await owner.focus(); if (moved === 'blur') await owner.evaluate(el => (el as HTMLElement).blur()); }
      await f.control({ kind: 'discovery', index: held, choices: 'both', ...(failure ? { failure: 'runtime_unavailable' } : {}) });
      await expect(f.review).toHaveAttribute('aria-disabled', failure ? 'true' : 'false');
      await expect(current).not.toBeChecked(); await expect(f.tools.getByRole('checkbox').nth(1)).toBeChecked();
      await expect(current).toHaveAttribute('data-deselect-probe', 'same-current-input');
      if (failure) await expect(current).toBeDisabled(); else await expect(current).toBeEnabled();
      if (moved === 'stay') await expect(f.refresh).toBeFocused();
      if (moved === 'other') await expect(owner).toBeFocused();
      if (moved === 'blur') expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
      await f.host.getByRole('button', { name: 'Cancel modifications', exact: true }).click();
    }
    await expect(f.host).toHaveAttribute('data-proposals', '0'); await expect(f.host).toHaveAttribute('data-confirmations', '0'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});

test('mounted raw allowance errors survive reordered discovery and remount; definite refusal retains correction and fresh review captures exact integers', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.routines.getByRole('button', { name: 'Modify plan', exact: true }).click();
    const requests = f.editor.getByLabel('Model requests', { exact: true }), tools = f.editor.getByLabel('Tool calls', { exact: true }), duration = f.editor.getByLabel('Duration in milliseconds', { exact: true });
    await requests.fill('32.000000000000001'); await tools.fill(''); await duration.fill('1000.00000000000001');
    const ids = await Promise.all([requests, tools, duration].map(input => input.getAttribute('id'))); expect(new Set(ids).size).toBe(3);
    await f.refresh.click(); await duration.fill('123457'); await f.control({ kind: 'discovery', index: 1, choices: 'both' });
    await f.control({ kind: 'discovery', index: 0, failure: 'runtime_unavailable' });
    await expect(requests).toHaveValue('32.000000000000001'); await expect(tools).toHaveValue(''); await expect(duration).toHaveValue('123457');
    await expect(duration).toHaveAttribute('aria-invalid', 'false'); await expect(requests).toHaveAttribute('aria-invalid', 'true');
    await f.review.click({ force: true }); await f.review.focus(); await page.keyboard.press('Enter'); await f.editor.evaluate(form => (form as HTMLFormElement).requestSubmit());
    await expect(f.host).toHaveAttribute('data-proposals', '0');
    await f.control({ kind: 'remount' }); await f.open(); await f.control({ kind: 'discovery', index: 2, choices: 'both' });
    await expect(requests).toHaveValue('32.000000000000001'); await expect(tools).toHaveValue('');
    await requests.fill('3'); await tools.fill('0'); await expect(f.editor.getByRole('alert')).toHaveCount(0);
    await f.review.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-proposals', '1');
    const original = JSON.parse((await f.host.getAttribute('data-payloads'))!)[0]; expect(original.budget).toEqual({ modelRequests: 3, toolCalls: 0, durationMs: 123457 });
    await f.control({ kind: 'proposal', index: 0, failure: 'policy_denied' });
    await expect(requests).toHaveValue('3'); await expect(tools).toHaveValue('0'); await expect(duration).toHaveValue('123457'); await expect(f.review).toBeFocused();
    await duration.fill('1001'); await f.review.click(); await expect(f.host).toHaveAttribute('data-proposals', '2');
    const next = JSON.parse((await f.host.getAttribute('data-payloads'))!)[1]; expect(next.budget.durationMs).toBe(1001); expect(next.proposalId).not.toBe(original.proposalId);
    expect(next.routineId).toBe(original.routineId); expect(next.expectedRevision).toBe(original.expectedRevision);
    const owner = f.host.getByRole('button', { name: 'Owner focus choice', exact: true }); await owner.focus();
    await f.control({ kind: 'proposal', index: 1 }); await expect(owner).toBeFocused(); await expect(f.editor).toHaveCount(0);
    await expect(f.routines.getByRole('list', { name: 'Plans awaiting confirmation' })).toContainText('1.001 seconds');
    await expect(f.host).toHaveAttribute('data-confirmations', '0'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});
