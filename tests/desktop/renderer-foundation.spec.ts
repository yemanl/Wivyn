import { build } from 'vite';
import { resolve, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { PendingJournalSchema } from '@wivyn/contracts';
import { test, expect } from './fixtures.js';

// Genuine native Engine/SQLite journeys; the supplemental mount below covers
// presentation providers only and does not replace these admission assertions.
test('foundation: Nova Send/Retry preserves the retained original across full restart', async ({ desktop }) => {
  let { page } = await desktop.launch({ fault: 'before-admission' });
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  const send = page.getByRole('button', { name: 'Send', exact: true });
  await editor.fill('Public Nova original request.');
  await expect(send).toHaveAttribute('data-slot', 'button');
  expect(await send.evaluate(element => ({shrink:getComputedStyle(element).flexShrink,select:getComputedStyle(element).userSelect}))).toEqual({shrink:'0',select:'none'});
  await send.focus(); await page.keyboard.press('Enter');
  await expect(page.getByRole('alert')).toContainText('Admission unknown');
  await expect(editor).toHaveAttribute('readonly', '');
  const retained = PendingJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-pending.json'), 'utf8'))).submissions[0]!;
  const retry = page.getByRole('button', { name: 'Retry admission', exact: true });
  await expect(retry).toHaveAttribute('data-slot', 'button');
  await expect(retry.locator('svg')).toHaveAttribute('aria-hidden', 'true');
  expect(desktop.calls()).toBe(0);
  await desktop.capture('foundation-retained-retry-900');
  await desktop.stop();
  ({ page } = await desktop.launch());
  const originalRetry = page.getByRole('button', { name: 'Retry admission', exact: true });
  await expect(originalRetry).toBeEnabled(); await originalRetry.focus(); await page.keyboard.press('Space');
  await expect(page.locator('.assistant-message > p')).toBeVisible();
  const saved = await page.evaluate(id => window.wivyn.getConversation(id), retained.conversationId);
  expect(saved.snapshot.requests).toHaveLength(1);
  expect(saved.snapshot.requests[0]).toMatchObject({requestId:retained.requestId,message:retained.message});
  expect(saved.snapshot.requests[0]?.outcome.status).toBe('answered');
  expect(desktop.calls()).toBe(1);
});

test('foundation: one production toast host survives panels and real pending/failed/expanded states', async ({ desktop }) => {
  desktop.mode('partial');
  const { app, page } = await desktop.launch();
  const host = page.locator('section[aria-label="Notifications alt+T"]');
  await expect(host).toHaveCount(1);
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
  await host.evaluate(element => { (element as HTMLElement).dataset.foundationIdentity = 'original'; });
  for (const panel of ['Memories', 'Skills & actions', 'Routines & inbox']) {
    await page.getByRole('button', {name:panel,exact:true}).click();
    await expect(host).toHaveCount(1); await expect(host).toHaveAttribute('data-foundation-identity', 'original');
    await page.locator('.memory-content:not([hidden])').getByRole('button', {name:panel === 'Memories' ? 'Back' : 'Back to conversation',exact:true}).click();
    await expect(page.getByRole('button', {name:panel,exact:true})).toBeFocused();
  }
  const editor = page.getByRole('textbox', { name: 'Message', exact: true });
  for (const width of [900,760]) {
    await app.evaluate(({BrowserWindow},width)=>{BrowserWindow.getAllWindows()[0]!.setSize(width,width===900?700:560);},width);
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
    await desktop.capture(`foundation-ready-${width}`);
    await editor.fill('Public expanded foundation draft.\n'.repeat(40));
    await expect(page.locator('.connection')).toBeInViewport({ratio:1});
    await expect(page.getByRole('button',{name:'Send',exact:true})).toBeInViewport({ratio:1});
    await desktop.capture(`foundation-expanded-${width}`);
    await editor.fill('');
  }
  await editor.fill('Public held foundation request.'); await editor.press('Enter');
  await expect.poll(desktop.calls).toBe(1);
  await expect(page.locator('.outcome')).toContainText('Admitted — awaiting committed answer');
  for (const width of [900,760]) {
    await app.evaluate(({BrowserWindow},width)=>{BrowserWindow.getAllWindows()[0]!.setSize(width,width===900?700:560);},width);
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
    await desktop.capture(`foundation-pending-${width}`);
  }
  desktop.releaseGeneration();
  await expect(page.locator('.assistant-message > p')).toBeVisible();
  desktop.mode('fail'); await editor.fill('Public failed foundation request.'); await editor.press('Enter');
  await expect(page.locator('.failed .outcome')).toBeVisible();
  for (const width of [900,760]) {
    await app.evaluate(({BrowserWindow},width)=>{BrowserWindow.getAllWindows()[0]!.setSize(width,width===900?700:560);},width);
    await expect.poll(()=>page.evaluate(()=>innerWidth)).toBe(width);
    await expect(page.locator('.connection')).toBeInViewport({ratio:1});
    await desktop.capture(`foundation-failed-${width}`);
  }
  await expect(host).toHaveCount(1); await expect(host).toHaveAttribute('data-foundation-identity', 'original');
  await expect(page.locator('[data-sonner-toast]')).toHaveCount(0);
});

test('foundation supplemental: production presentation uses reduced motion and a CSP-compatible keyboard-dismissible toast', async ({ desktop }) => {
  const { app, page } = await desktop.launch({keyless:true});
  const violations: string[] = [];
  page.on('console',message=>{if(/Content Security Policy|Refused to apply|Refused to execute/i.test(message.text()))violations.push(message.text());});
  await page.emulateMedia({ reducedMotion:'reduce' });
  const calls = desktop.calls();
  // Use a separate test-owned instance of production presentation code. Detach
  // the ordinary root during this isolated exercise; no shipped test hook/demo
  // or second visible toaster is introduced. Native journeys above own custody.
  const contents = `
      import React, {useContext} from 'react';
      import {createRoot} from 'react-dom/client';
      import {flushSync} from 'react-dom';
      import {MotionConfigContext, useReducedMotion} from 'motion/react';
      import {toast} from 'sonner';
      import {Presentation} from './Presentation';
      const original=document.getElementById('root'); original.remove();
      const fixture=document.createElement('div'); fixture.id='foundation-fixture'; document.body.append(fixture);
      const root=createRoot(fixture);
      function Probe(){const config=useContext(MotionConfigContext);const reduced=useReducedMotion();return <div data-testid="motion-probe" data-policy={config.reducedMotion} data-reduced={String(reduced)}>Public test-owned presentation</div>}
      flushSync(()=>root.render(<Presentation><Probe /></Presentation>));
      fixture.addEventListener('foundation-toast',()=>toast('Public test-owned toast',{description:'Local styling under the existing CSP.',duration:Infinity}));
      fixture.addEventListener('foundation-dispose',()=>{flushSync(()=>root.unmount());fixture.remove();document.body.append(original);},{once:true});
    `;
  const renderer = resolve(import.meta.dirname,'../../apps/renderer');
  const virtualEntry = resolve(renderer,'src/foundation-test-owned.tsx');
  // The real renderer Vite config supplies Tailwind/aliases and the same Sonner
  // CSS-injection removal used by the production bundle.
  const bundle = await build({ root: renderer, logLevel: 'error', define: { 'process.env.NODE_ENV': '"production"' }, plugins: [{
    name: 'foundation-test-owned-entry',
    resolveId(id) { if (id === virtualEntry) return virtualEntry; },
    load(id) { if (id === virtualEntry) return contents; },
  }], build: { write: false, minify: false, lib: { entry: virtualEntry, formats: ['iife'], name: 'FoundationExercise' } } });
  if ('on' in bundle) throw new Error('Unexpected watch build');
  const outputs = (Array.isArray(bundle) ? bundle : [bundle]).flatMap(item => item.output);
  const code = outputs.filter(item => item.type === 'chunk').map(item => item.code).join('\n');
  expect(code).not.toContain('__insertCSS');
  await app.evaluate(({BrowserWindow},code)=>BrowserWindow.getAllWindows()[0]!.webContents.executeJavaScript(code),code);
  const fixture=page.locator('#foundation-fixture');
  try {
    await expect(page.locator('section[aria-label="Notifications alt+T"]')).toHaveCount(1);
    await expect(fixture.getByTestId('motion-probe')).toHaveAttribute('data-policy','user');
    await expect(fixture.getByTestId('motion-probe')).toHaveAttribute('data-reduced','true');
    await fixture.evaluate(element=>element.dispatchEvent(new Event('foundation-toast')));
    const toast=fixture.locator('[data-sonner-toast]');
    await expect(toast).toContainText('Public test-owned toast');
    await expect(toast).toHaveAttribute('data-mounted','true');
    await expect(fixture.locator('.wivyn-toaster[data-sonner-toaster]')).toHaveCount(1);
    await expect(fixture.locator('.wivyn-toaster[data-sonner-toaster]')).toHaveAttribute('data-sonner-theme','dark');
    expect(await toast.evaluate(element=>{const css=getComputedStyle(element);return {background:css.backgroundColor,text:css.color,transition:css.transitionDuration,animation:css.animationName,shadow:css.boxShadow};})).toEqual({background:'rgb(34, 27, 44)',text:'rgb(232, 227, 238)',transition:'0s',animation:'none',shadow:'none'});
    await page.keyboard.press('Alt+t');
    await expect(fixture.locator('[data-sonner-toaster]')).toBeFocused();
    const close=toast.getByRole('button',{name:'Close toast',exact:true});
    await close.focus(); await desktop.capture('foundation-toast-reduced-motion'); await page.keyboard.press('Enter');
    await expect(toast).toHaveCount(0);
    expect(violations).toEqual([]); expect(desktop.calls()).toBe(calls);
  } finally { await fixture.evaluate(element=>element.dispatchEvent(new Event('foundation-dispose'))); }
  await expect(page.locator('section[aria-label="Notifications alt+T"]')).toHaveCount(1);
});
