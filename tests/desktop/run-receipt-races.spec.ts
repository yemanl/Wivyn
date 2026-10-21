import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { Page, ElectronApplication } from '@playwright/test';
import { test, expect } from './fixtures.js';
// Supplemental mounted public-port ordering/focus; native execution/restart is run-receipt.spec.ts.
async function mount(app: ElectronApplication, page: Page) {
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'receipt-races.tsx', loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom';
    import { ProactivePanel } from './ProactivePanel';
    const host = document.createElement('section'); host.setAttribute('role', 'region'); host.setAttribute('aria-label', 'Receipt races');
    Object.assign(host.style, { position: 'fixed', inset: '40px 4px 4px', background: 'var(--background)', zIndex: '100', display: 'flex', flexDirection: 'column', overflow: 'hidden' }); document.body.append(host);
    const id = n => '00000000-0000-4000-8000-' + String(n).padStart(12,'0');
    let r = { routineId: id(1), conversationId: id(2), title: 'Captured run source', content: 'Saved original', revision: 3, status: 'paused', confirmedAt: '2026-10-21T00:00:00.000Z', nextAt: null, capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 1001 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T00:00:00.000Z' } };
    let connected = true, show = true, mount = 0, offpage = false, rerender; const writes = [], reads = [], acks = new Map();
    host.dataset.writes = '0'; host.dataset.reads = '0'; host.dataset.payloads = '[]';
    const client = { capabilities: async () => [], pendingProposals: async () => ({ items: [], next: null }), resident: async () => ({ enabled:false, notifications:false }), inboxFiltered: async () => ({items:[],next:null}),
      routinesFiltered: async () => ({ items: offpage ? [] : [r], next: null }), occurrences: async () => ({items:[],next:null}),
      runNow: input => new Promise((resolve,reject) => { if (!acks.has(input.requestId)) acks.set(input.requestId,{ occurrenceId:id(100 + acks.size), routineId:input.routineId, revision:input.expectedRevision, kind:'run_now', scheduledAt:'2026-10-21T00:00:00.000Z', taskId:null,status:'reserved',reason:'none' }); writes.push({input,resolve,reject}); host.dataset.writes=String(writes.length); host.dataset.payloads=JSON.stringify(writes.map(w=>w.input)); }),
      occurrence: input => new Promise((resolve,reject) => { reads.push({input,resolve,reject});host.dataset.reads=String(reads.length); }) };
    function Harness() { const [,set] = React.useState(0);rerender=()=>set(n=>n+1);return <><button>Owner choice</button><div className="memory-content" style={{flex:1,minHeight:0,overflow:'hidden'}}>{show && <ProactivePanel key={mount} conversationId={id(99)} connected={connected} client={client} readPlatform={async()=>({resident:'disabled',notification:'disabled',navigation:null})} onBack={()=>{show=false;rerender();}} onLocked={()=>{}} onAction={()=>{}} onReference={()=>({status:'refused',message:'diagnostic'})}/>}</div></>; }
    host.addEventListener('receipt-control',e=>{const v=e.detail;
      if(v.kind==='write'){const w=writes[v.index];if(v.failure) w.reject(new Error(v.failure));else w.resolve(v.mismatch?{...acks.get(w.input.requestId),revision:999}:acks.get(w.input.requestId));}
      if(v.kind==='read'){const read=reads[v.index];if(v.failure)read.reject(new Error('private diagnostic'));else {const ack=[...acks.values()].find(a=>a.occurrenceId===read.input.occurrenceId);read.resolve({conversationId:read.input.conversationId,occurrence:{...ack,status:v.task?'admitted':'blocked',reason:v.task?'none':'capacity',taskId:v.task?id(200):null,...(v.mismatch?{scheduledAt:'2026-10-22T00:00:00.000Z'}:{})}});}}
      if(v.kind==='offpage'){offpage=true;r={...r,revision:4};}
      if(v.kind==='remount'){show=true;mount++;rerender();}
      if(v.kind==='unmount'){show=false;rerender();}
      if(v.kind==='disconnect'){connected=false;rerender();} if(v.kind==='reconnect'){connected=true;rerender();}
    }); const root=createRoot(host);host.addEventListener('receipt-dispose',()=>{flushSync(()=>root.unmount());host.remove();});flushSync(()=>root.render(<Harness/>));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Receipt races', exact: true });
  const control = (detail: { kind: string; index?: number; failure?: string; task?: boolean; mismatch?: boolean }) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('receipt-control', { detail })), detail);
  const open = async () => { await host.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click(); await expect(host.getByRole('button', { name: 'Refresh routines', exact: true })).toHaveAttribute('aria-disabled', 'false'); };
  return { host, control, open, receipt: host.getByRole('region', { name: 'Requested routine run', exact: true }), dispose: () => host.evaluate(el => el.dispatchEvent(new Event('receipt-dispose'))) };
}
test('unknown and mismatched Run now replies retain original operation across remount, off-page revision changes and overlapping retry', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.host.getByRole('button', { name: 'Modify plan', exact: true }).click();
    await f.host.getByLabel('Duration in milliseconds', { exact: true }).fill('1e3');
    await f.host.getByRole('button', { name: 'Run now', exact: true }).focus(); await page.keyboard.press('Space'); await expect(f.host).toHaveAttribute('data-writes', '1');
    await f.control({ kind: 'write', index: 0, failure: 'runtime_unavailable' });
    // Legacy clients without the custody bridge still retain and refocus the
    // original mutation's explicit retry control after an unknown reply.
    const retry = f.host.getByRole('button', { name: 'Retry original operation', exact: true }); await expect(retry).toBeVisible(); await expect(retry).toBeFocused();
    const payload = JSON.parse((await f.host.getAttribute('data-payloads'))!)[0];
    await f.control({ kind: 'offpage' }); await f.control({ kind: 'remount' }); await f.open(); await expect(f.host.getByRole('button', { name: 'Run now', exact: true })).toHaveCount(0);
    await expect(f.host.getByLabel('Duration in milliseconds', { exact: true })).toHaveValue('1e3'); await expect(f.host).toHaveAttribute('data-writes', '1');
    await retry.click(); await expect(f.host).toHaveAttribute('data-writes', '2'); await f.control({ kind: 'remount' }); await f.open(); await expect(retry).toBeDisabled();
    await f.control({ kind: 'write', index: 1, mismatch: true }); await expect(retry).toBeEnabled(); await expect(f.receipt).toHaveCount(0);
    await retry.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-writes', '3'); await f.control({ kind: 'write', index: 2 });
    await expect(f.receipt).toContainText('saved revision 3', { ignoreCase: true }); await expect(f.receipt.getByRole('button', { name: 'Refresh run status', exact: true })).toBeFocused();
    const payloads = JSON.parse((await f.host.getAttribute('data-payloads'))!); expect(payloads).toEqual([payload, payload, payload]); await expect(retry).toHaveCount(0); await expect(f.host).toHaveAttribute('data-reads', '0'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});
test('receipt status generations preserve newer reads and owner focus through failures, navigation, disconnect and remount without replay', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.open(); await f.host.getByRole('button', { name: 'Run now', exact: true }).click(); await f.control({ kind: 'write', index: 0 });
    const refresh = f.receipt.getByRole('button', { name: 'Refresh run status', exact: true }); await expect(refresh).toBeFocused();
    const owner = f.host.getByRole('button', { name: 'Owner choice', exact: true });
    await refresh.click(); await expect(f.host).toHaveAttribute('data-reads', '1'); await f.control({ kind: 'read', index: 0, task: true });
    const launch = f.receipt.getByRole('button', { name: 'Open requested run task', exact: true }); await expect(launch).toHaveAttribute('aria-disabled', 'false');
    await refresh.click(); await owner.focus(); await owner.evaluate(el => (el as HTMLElement).blur()); await f.control({ kind: 'read', index: 1, mismatch: true });
    await expect(launch).toHaveAttribute('aria-disabled', 'true'); await expect(f.receipt).toContainText('Last confirmed scheduling state: admitted'); expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await refresh.click(); await expect(f.host).toHaveAttribute('data-reads', '3');
    await f.host.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Inbox', exact: true }).click();
    await f.open(); await refresh.click(); await expect(f.host).toHaveAttribute('data-reads', '4'); await f.control({ kind: 'read', index: 3, task: true }); await owner.focus();
    await f.control({ kind: 'read', index: 2, failure: 'runtime_unavailable' }); await expect(launch).toHaveAttribute('aria-disabled', 'false'); await expect(owner).toBeFocused();
    await refresh.click(); await f.control({ kind: 'disconnect' }); await f.control({ kind: 'read', index: 4, task: false }); await f.control({ kind: 'reconnect' }); await expect(launch).toHaveAttribute('aria-disabled', 'true');
    await expect(f.receipt).toContainText('Last confirmed scheduling state: admitted'); await f.control({ kind: 'remount' }); await f.open(); await expect(f.receipt).toContainText('admitted'); await expect(f.host).toHaveAttribute('data-reads', '5'); await expect(f.host).toHaveAttribute('data-writes', '1'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});
