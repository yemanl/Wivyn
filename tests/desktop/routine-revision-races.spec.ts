import { build } from 'esbuild';
import { resolve } from 'node:path';
import type { Page, ElectronApplication } from '@playwright/test';
import { test, expect } from './fixtures.js';
// Supplemental held public ports exercise ordering/focus only. Native proof is routine-revision.spec.ts.
async function mount(app: ElectronApplication, page: Page) {
  const bundle = await build({ stdin: { resolveDir: resolve(import.meta.dirname, '../../apps/renderer/src'), sourcefile: 'revision-races.tsx', loader: 'tsx', contents: `
    import React from 'react'; import { createRoot } from 'react-dom/client'; import { flushSync } from 'react-dom'; import { ProactivePanel } from './ProactivePanel';
    const host=document.createElement('section');host.setAttribute('role','region');host.setAttribute('aria-label','Revision races');Object.assign(host.style,{position:'fixed',inset:'40px 4px 4px',background:'var(--background)',zIndex:'100',display:'flex',flexDirection:'column',overflow:'hidden'});document.body.append(host);
    const id=n=>'00000000-0000-4000-8000-'+String(n).padStart(12,'0');
    let r={routineId:id(1),conversationId:id(2),revision:1,status:'active',title:'Saved original title',content:'Saved original instructions',capabilities:[],budget:{modelRequests:3,toolCalls:0,durationMs:123457},schedule:{kind:'once',zone:'UTC',at:'2099-01-01T00:00:00.000Z'},confirmedAt:'2026-10-21T00:00:00.000Z',nextAt:null};
    let connected=true,show=true,key=0,render; const reads=[],writes=[],previews=new Map();host.dataset.reads='0';host.dataset.writes='0';host.dataset.payloads='[]';host.dataset.confirmations='0';
    const client={capabilities:async()=>[],resident:async()=>({enabled:false,notifications:false}),inboxFiltered:async()=>({items:[],next:null}),pendingProposals:async()=>({items:[...previews.values()].map(v=>{const {proposalId,routineId,conversationId,title,expectedRevision,expiresAt}=v.proposal;return {proposalId,routineId,conversationId,title,expectedRevision,expiresAt};}),next:null}),routinesFiltered:async()=>({items:[r],next:null}),occurrences:async()=>({items:[],next:null}),
      pause:async input=>{r={...r,revision:r.revision+1,status:'paused'};return r;},resume:async input=>{r={...r,revision:r.revision+1,status:'active'};return r;},
      propose:input=>new Promise((resolve,reject)=>{writes.push({input,resolve,reject});host.dataset.writes=String(writes.length);host.dataset.payloads=JSON.stringify(writes.map(w=>w.input));}),
      proposal:async input=>previews.get(input.proposalId),
      routine:input=>new Promise((resolve,reject)=>{reads.push({input,resolve,reject});host.dataset.reads=String(reads.length);}),
      confirm:async()=>{host.dataset.confirmations=String(Number(host.dataset.confirmations)+1);throw new Error('policy_denied');}};
    function Harness(){const[,set]=React.useState(0);render=()=>set(n=>n+1);return <><button>Owner destination</button><div className="memory-content" style={{flex:1,minHeight:0,overflow:'hidden'}}>{show&&<ProactivePanel key={key} conversationId={id(99)} connected={connected} client={client} readPlatform={async()=>({resident:'disabled',notification:'disabled',navigation:null})} onBack={()=>{show=false;render();}} onLocked={()=>{}} onAction={()=>{}} onReference={()=>({status:'refused',message:'diagnostic'})}/>}</div></>;}
    host.addEventListener('revision-control',e=>{const v=e.detail;
      if(v.kind==='write'){const w=writes[v.index];if(v.failure)w.reject(new Error(v.failure));else{const proposal={...w.input,digest:'a'.repeat(64),expiresAt:'2099-01-01T00:00:00.000Z'};previews.set(proposal.proposalId,{state:'pending',proposal});w.resolve(proposal);}}
      if(v.kind==='read'){const q=reads[v.index];if(v.failure)q.reject(new Error(v.failure));else q.resolve({...r,...(v.wrong?{conversationId:id(999)}:{})});}
      if(v.kind==='remount'){show=true;key++;render();}if(v.kind==='unmount'){show=false;render();}if(v.kind==='disconnect'){connected=false;render();}if(v.kind==='reconnect'){connected=true;render();}
    });const root=createRoot(host);host.addEventListener('revision-dispose',()=>{flushSync(()=>root.unmount());host.remove();});flushSync(()=>root.render(<Harness/>));
  ` }, bundle: true, write: false, platform: 'browser', format: 'iife', jsx: 'automatic', define: { 'process.env.NODE_ENV': '"production"' } });
  await app.evaluate(({ BrowserWindow }, code) => BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code), bundle.outputFiles[0]!.text);
  const host = page.getByRole('region', { name: 'Revision races', exact: true });
  const control = (detail: { kind: string; index?: number; failure?: string | undefined; wrong?: boolean }) => host.evaluate((el, detail) => el.dispatchEvent(new CustomEvent('revision-control', { detail })), detail);
  const open = async () => { await host.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click(); await expect(host.getByRole('button', { name: 'Refresh routines', exact: true })).toHaveAttribute('aria-disabled', 'false'); };
  const editor = host.getByRole('form', { name: 'Modify routine', exact: true });
  const inspect = host.getByRole('button', { name: 'Inspect current saved plan', exact: true });
  const current = host.getByRole('region', { name: 'Inspected current saved plan', exact: true });
  const review = editor.getByRole('button', { name: 'Review modified plan', exact: true });
  async function conflict() {
    await open(); await host.getByRole('button', { name: 'Modify plan', exact: true }).click(); await expect(review).toHaveAttribute('aria-disabled', 'false');
    await editor.getByLabel('Instructions', { exact: true }).fill('Retained modified content'); await host.getByRole('button', { name: 'Pause', exact: true }).click();
    await review.click(); await expect(host).toHaveAttribute('data-writes', '1'); await control({ kind: 'write', index: 0, failure: 'conflict' }); await expect(inspect).toHaveAttribute('aria-disabled', 'false');
  }
  return { host, control, open, editor, inspect, current, review, conflict, dispose: () => host.evaluate(el => el.dispatchEvent(new Event('revision-dispose'))) };
}
for (const failure of [false, true]) test(`held revision inspection ${failure ? 'failure' : 'success'} respects edited/newer navigation, cancellation and deliberate focus/blur`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.conflict(); const owner = f.host.getByRole('button', { name: 'Owner destination', exact: true });
    await f.inspect.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-reads', '1');
    await f.editor.getByLabel('Tool calls', { exact: true }).fill(' invalid raw '); await f.control({ kind: 'read', index: 0, failure: failure ? 'not_found' : undefined });
    await expect(f.current).toHaveCount(0); await expect(f.editor.getByLabel('Tool calls', { exact: true })).toHaveValue(' invalid raw '); await expect(f.editor.getByLabel('Tool calls', { exact: true })).toBeFocused();
    await f.inspect.click(); await owner.focus(); await owner.evaluate(el => (el as HTMLElement).blur()); await f.control({ kind: 'read', index: 1 });
    await expect(f.current).toBeVisible(); expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    await f.host.getByRole('button', { name: 'Cancel inspection', exact: true }).click(); await expect(f.inspect).toBeFocused();
    await f.inspect.click(); await f.host.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Inbox', exact: true }).click(); await f.open();
    await f.inspect.click(); await f.control({ kind: 'read', index: 3 }); await owner.focus(); await f.control({ kind: 'read', index: 2, failure: failure ? 'runtime_unavailable' : undefined });
    await expect(f.current).toContainText('revision 2, paused'); await expect(owner).toBeFocused();
    await f.host.getByRole('button', { name: 'Cancel inspection', exact: true }).click(); await f.inspect.click(); await f.control({ kind: 'remount' }); await f.open();
    await f.control({ kind: 'read', index: 4, failure: failure ? 'runtime_unavailable' : undefined }); await expect(f.current).toHaveCount(0); await expect(f.editor.getByLabel('Tool calls', { exact: true })).toHaveValue(' invalid raw ');
    await f.inspect.click(); await f.control({ kind: 'disconnect' }); await f.control({ kind: 'read', index: 5 }); await f.control({ kind: 'reconnect' }); await expect(f.current).toHaveCount(0); await expect(f.host).toHaveAttribute('data-writes', '1'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});
test('unknown fresh proposal after adoption keeps exact original retry and blocks recovery across remount; wrong binding read stays unavailable', async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.conflict(); await f.inspect.click(); await f.control({ kind: 'read', index: 0, wrong: true }); await expect(f.current).toHaveCount(0);
    await expect(f.host.getByRole('alert').filter({ hasText: 'Could not verify a newer editable revision' })).toBeVisible();
    await f.inspect.click(); await f.control({ kind: 'read', index: 1 }); const adopt = f.current.getByRole('button', { name: 'Prepare retained edits against revision 2', exact: true });
    await adopt.focus(); await page.keyboard.press('Space'); await expect(f.editor.getByLabel('Instructions', { exact: true })).toBeFocused();
    await f.editor.getByLabel('Duration in milliseconds', { exact: true }).fill('123458'); await f.review.click(); await expect(f.host).toHaveAttribute('data-writes', '2');
    await f.control({ kind: 'write', index: 1, failure: 'runtime_unavailable' }); const retry = f.host.getByRole('button', { name: 'Retry original operation', exact: true }); await expect(retry).toBeEnabled();
    const payload = JSON.parse((await f.host.getAttribute('data-payloads'))!)[1]; expect(payload).toMatchObject({ expectedRevision: 2, content: 'Retained modified content', budget: { modelRequests: 3, toolCalls: 0, durationMs: 123458 } });
    await f.control({ kind: 'remount' }); await f.open(); await expect(f.review).toHaveAttribute('aria-disabled', 'true'); await expect(f.inspect).toHaveCount(0); await expect(f.host).toHaveAttribute('data-writes', '2');
    await retry.click(); await expect(f.host).toHaveAttribute('data-writes', '3'); await f.control({ kind: 'remount' }); await f.open(); await expect(retry).toBeDisabled();
    await f.control({ kind: 'write', index: 2 }); await expect(f.editor).toHaveCount(0);
    await f.host.getByRole('button', { name: 'Refresh routines', exact: true }).click(); await expect(f.host.getByRole('button', { name: 'Confirm this exact plan', exact: true })).toBeEnabled();
    expect(JSON.parse((await f.host.getAttribute('data-payloads'))!)[2]).toEqual(payload); await expect(f.host).toHaveAttribute('data-confirmations', '0'); await expect(retry).toHaveCount(0); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});

for (const failure of [false, true]) test(`direct Inspect blur to body prevents focus and panel reveal after held ${failure ? 'failure' : 'success'}`, async ({ desktop }) => {
  const { app, page } = await desktop.launch({ keyless: true }); const f = await mount(app, page);
  try {
    await f.conflict();
    await f.inspect.scrollIntoViewIfNeeded(); await f.inspect.focus(); await page.keyboard.press('Enter'); await expect(f.host).toHaveAttribute('data-reads', '1');
    // Blur Inspect itself, with no intervening focused destination. This also
    // models clicking nonfocusable text while the initiating control is mounted.
    await f.inspect.evaluate(el => (el as HTMLElement).blur());
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true);
    const reading = () => f.host.evaluate(el => ({ panel: el.querySelector<HTMLElement>('[aria-label="Routines and inbox"]')!.scrollTop, outer: window.scrollY }));
    const before = await reading();
    await f.control({ kind: 'read', index: 0, failure: failure ? 'not_found' : undefined });
    if (failure) await expect(f.host.getByRole('alert').filter({ hasText: 'Could not verify a newer editable revision' })).toBeVisible();
    else await expect(f.current).toBeVisible();
    await expect(f.inspect).toHaveAttribute('aria-disabled', 'false');
    expect(await page.evaluate(() => document.activeElement === document.body)).toBe(true); expect(await reading()).toEqual(before);
    // Explicit cancellation/adoption retain their intentional removal transfers.
    await f.host.getByRole('button', { name: 'Cancel inspection', exact: true }).click(); await expect(f.inspect).toBeFocused(); await expect(f.inspect).toBeInViewport();
    await f.inspect.focus(); await page.keyboard.press('Space'); await f.control({ kind: 'read', index: 1 });
    const adopt = f.current.getByRole('button', { name: 'Prepare retained edits against revision 2', exact: true });
    await adopt.focus(); await page.keyboard.press('Enter'); await expect(f.editor.getByLabel('Instructions', { exact: true })).toBeFocused(); await expect(f.editor.getByLabel('Instructions', { exact: true })).toBeInViewport();
    await expect(f.host).toHaveAttribute('data-writes', '1'); await expect(f.host).toHaveAttribute('data-confirmations', '0'); expect(desktop.calls()).toBe(0);
  } finally { await f.dispose(); }
});
