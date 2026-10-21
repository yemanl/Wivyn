import { test, expect } from './fixtures.js';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { RunNowJournalSchema } from '@wivyn/contracts';
import type { ElectronApplication, Page } from '@playwright/test';
import type { EventEmitter } from 'node:events';
type Seam = { installed: boolean; dropped: number; restore(): void };
const region = (page: Page) => page.getByRole('region', { name: 'Retained Run now requests', exact: true });
const status = (page: Page) => page.locator('[data-run-request-status]');
const seam = (app: ElectronApplication) => app.evaluate(() => (globalThis as unknown as { __runNowSeam: Seam }).__runNowSeam);
async function open(page: Page) {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
  await expect(region(page).getByRole('button', { name: 'Refresh retained Run now requests', exact: true })).toHaveAttribute('aria-disabled', 'false');
}
async function journal(desktop: { directory: string }) {
  return RunNowJournalSchema.parse(JSON.parse(await readFile(join(desktop.directory, 'desktop-run-now-requests.json'), 'utf8'))).entries;
}
async function seed(page: Page, title: string) {
  const source = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const routine = await page.evaluate(async ({ conversationId, title }) => {
    const p = await window.wivyn.proactive.propose({ conversationId, proposalId: crypto.randomUUID(), routineId: crypto.randomUUID(), expectedRevision: 0, title, content: 'No provider permission', capabilities: [], budget: { modelRequests: 1, toolCalls: 0, durationMs: 60000 }, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T10:00:00.000Z' } });
    return window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
  }, { conversationId: source, title });
  return { source, routine };
}

/**
 * Spec-local Main transport seam. It records the exact v7 Run now request id and
 * withholds only that Engine reply (`lost`) or the whole request (`undelivered`)
 * while Main custody, files, IPC, ordinary traffic and the trusted fixture remain
 * unchanged. No production fault flag is added.
 */
export function withholdRunNowInMain(_electron: unknown, options: { mode: 'lost' | 'undelivered'; maximum?: number }) {
  const maximum = options.maximum ?? 1;
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 64) throw new Error('Invalid Run now bound');
  const { EventEmitter } = process.getBuiltinModule('events');
  const emit = EventEmitter.prototype.emit;
  const ids = new Set<string>();
  let restorePost: (() => void) | undefined;
  const state: Seam = { installed: false, dropped: 0, restore() {
    if (EventEmitter.prototype.emit === intercept) EventEmitter.prototype.emit = emit;
    restorePost?.();
  } };
  (globalThis as typeof globalThis & { __runNowSeam?: Seam }).__runNowSeam = state;
  function intercept(this: InstanceType<typeof EventEmitter> & { postMessage?: (request: unknown) => void }, name: string | symbol, ...args: unknown[]) {
    const message = args[0] as { schemaVersion?: unknown; kind?: unknown; id?: unknown } | undefined;
    // A lost reply is withheld only for the exact Engine correlation of the captured mutation.
    if (options.mode === 'lost' && name === 'message' && message?.schemaVersion === 7 && message.kind === 'occurrence' && typeof message.id === 'string' && ids.has(message.id)) return true;
    if (name === 'message' && message?.schemaVersion === 1 && message.kind === 'health' && typeof this.postMessage === 'function') {
      state.installed = true;
      const worker = this; const post = worker.postMessage!;
      function withhold(request: unknown) {
        const input = request as { schemaVersion?: unknown; operation?: unknown; id?: unknown } | undefined;
        if (input?.schemaVersion === 7 && input.operation === 'routine_run_now' && state.dropped < maximum) {
          state.dropped++;
          if (options.mode === 'lost' && typeof input.id === 'string') ids.add(input.id);
          if (state.dropped === maximum) restorePost?.();
          if (options.mode === 'undelivered') {
            // Definite local transport failure before Engine receives the mutation.
            queueMicrotask(() => worker.emit('message', { schemaVersion: 7, id: input.id, kind: 'error', code: 'runtime_unavailable' }));
            return;
          }
        }
        return post.call(worker, request);
      }
      restorePost = () => { if (worker.postMessage === withhold) worker.postMessage = post; };
      worker.postMessage = withhold;
    }
    return Reflect.apply(emit, this, [name, ...args]);
  }
  EventEmitter.prototype.emit = intercept as typeof EventEmitter.prototype.emit;
}

async function install(app: ElectronApplication, page: Page, mode: 'lost' | 'undelivered') {
  await app.evaluate(withholdRunNowInMain, { mode });
  await page.evaluate(() => window.wivyn.getHealth());
  await expect.poll(async () => (await seam(app)).installed).toBe(true);
}

test('committed lost-ACK Run now survives complete Electron/Engine quit; keyless discovery proves acceptance without resubmission', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  const { source, routine } = await seed(page, 'Committed custody');
  await open(page); const row = page.locator(`[data-routine-id="${routine.routineId}"]`);
  await install(app, page, 'lost');
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect.poll(async () => (await journal(desktop)).length).toBe(1);
  const saved = (await journal(desktop))[0]!;
  expect(saved.input.conversationId).toBe(source); expect(saved.input.routineId).toBe(routine.routineId); expect(saved.input.requestId).toBeTruthy(); expect(saved.input.expectedRevision).toBe(routine.revision);
  expect(new Date(saved.capturedAt).toISOString()).toBe(saved.capturedAt); expect((await seam(app)).dropped).toBe(1);
  // Main's caller timeout has elapsed by teardown; Engine committed the exact control/occurrence.
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  const occurrence = await page.evaluate(async input => (await window.wivyn.proactive.occurrences({ routineId: input.routineId, limit: 32 })).items.find(o => o.kind === 'run_now' && o.revision === input.expectedRevision)!, saved.input);
  expect(occurrence.kind).toBe('run_now'); expect(occurrence.revision).toBe(routine.revision);
  await expect(region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true })).toBeEnabled();
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const detail = region(page).locator('[data-run-request-detail]');
  await expect(detail).toContainText(source); await expect(detail).toContainText(routine.routineId); await expect(detail).toContainText(saved.input.requestId);
  await expect(detail).toContainText(`Expected revision: ${routine.revision}`); await expect(detail).toContainText(saved.capturedAt); await expect(detail).toContainText('not Engine acceptance or reservation time');
  await detail.getByRole('button', { name: 'Compare retained request', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(region(page)).toContainText('Verified accepted'); await expect(region(page)).toContainText(occurrence.occurrenceId);
  await expect(region(page).getByRole('button', { name: 'Acknowledge accepted request', exact: true })).toBeEnabled();
  const view = region(page).getByRole('button', { name: 'View accepted requested run', exact: true });
  await expect(view).toBeEnabled(); await view.click();
  const receipt = page.getByRole('region', { name: 'Requested routine run', exact: true });
  await expect(receipt).toContainText(occurrence.scheduledAt);
  await region(page).getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click();
  await expect.poll(async () => journal(desktop)).toEqual([]);
  await expect(region(page).getByRole('button', { name: 'Refresh retained Run now requests', exact: true })).toBeFocused();
  await expect(region(page)).toContainText('Matching local request removed');
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(source);
  await desktop.capture('run-now-committed-lost-ack-keyless-recovery');
});

test('captured-but-undelivered Run now forwards no Engine mutation; keyless absence permits only explicit original retry with distinct capture/reservation times', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  const { source, routine } = await seed(page, 'Undelivered custody');
  await open(page); const row = page.locator(`[data-routine-id="${routine.routineId}"]`);
  const calls = desktop.calls();
  await install(app, page, 'undelivered');
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect.poll(async () => (await journal(desktop)).length).toBe(1);
  const saved = (await journal(desktop))[0]!; expect(saved.input.routineId).toBe(routine.routineId);
  expect((await seam(app)).dropped).toBe(1);
  expect((await page.evaluate(routineId => window.wivyn.proactive.occurrences({ routineId, limit: 32 }), routine.routineId)).items).toEqual([]);
  expect(desktop.calls()).toBe(calls);
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const detail = region(page).locator('[data-run-request-detail]');
  await detail.getByRole('button', { name: 'Compare retained request', exact: true }).click(); await expect(region(page)).toContainText('Verified absent');
  expect(desktop.calls()).toBe(calls); expect(await journal(desktop)).toHaveLength(1);
  for (const size of [[760, 560], [900, 700]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), [...size] as [number, number]);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme); await page.emulateMedia({ colorScheme: null, forcedColors: 'active', reducedMotion: 'reduce' });
      await expect(detail).toContainText(saved.capturedAt); expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  }
  const retry = region(page).getByRole('button', { name: 'Retry original request', exact: true });
  await retry.focus(); await retry.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true }); expect(desktop.calls()).toBe(calls);
  await page.keyboard.press('Enter'); await expect(region(page)).toContainText('Verified accepted');
  await expect.poll(() => page.evaluate(async input => (await window.wivyn.proactive.occurrences({ routineId: input.routineId, limit: 32 })).items.find(o => o.kind === 'run_now')?.occurrenceId ?? null, saved.input)).not.toBeNull();
  const occurrence = await page.evaluate(async input => (await window.wivyn.proactive.occurrences({ routineId: input.routineId, limit: 32 })).items.find(o => o.kind === 'run_now')!, saved.input);
  expect(occurrence.revision).toBe(saved.input.expectedRevision); expect(Date.parse(occurrence.scheduledAt)).toBeGreaterThanOrEqual(Date.parse(saved.capturedAt));
  // A run reservation is not necessarily a provider dispatch, so only the native occurrence is required here.
  // Local capture stays in the retained region while the receipt shows only the later
  // Engine reservation timestamp, keeping the two times distinguishable.
  await expect(detail).toContainText(saved.capturedAt);
  await region(page).getByRole('button', { name: 'View accepted requested run', exact: true }).click();
  const acceptedReceipt = page.getByRole('region', { name: 'Requested routine run', exact: true });
  await expect(acceptedReceipt).toContainText(occurrence.scheduledAt);
  await expect(acceptedReceipt).not.toContainText(saved.capturedAt);
  await expect(status(page)).toContainText('Verified accepted');
  await expect(region(page).getByRole('button', { name: 'Acknowledge accepted request', exact: true })).toBeFocused();
  await region(page).getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click(); await expect.poll(async () => journal(desktop)).toEqual([]);
  await desktop.capture('run-now-undelivered-original-retry');
});

test('captured-undelivered Run now retains custody, refuses dependent lifecycle changes and allows only guarded release', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  const { routine } = await seed(page, 'Guarded release');
  await open(page); const row = page.locator(`[data-routine-id="${routine.routineId}"]`);
  // Pause first: Run now is valid for a paused plan, and the saved revision is exact.
  await row.getByRole('button', { name: 'Pause', exact: true }).click();
  await expect.poll(() => page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }).then(r => r?.revision), routine.routineId)).toBe(routine.revision + 1);
  const paused = await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }), routine.routineId);
  await install(app, page, 'undelivered');
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect.poll(async () => (await journal(desktop)).length).toBe(1);
  const saved = (await journal(desktop))[0]!;
  expect(saved.input.expectedRevision).toBe(paused!.revision);
  // Dependent lifecycle changes are refused while the original operation is unknown,
  // and the routine page is restored so the owner can still inspect it.
  await expect(row.getByRole('button', { name: 'Resume', exact: true })).toBeEnabled();
  await row.getByRole('button', { name: 'Resume', exact: true }).click();
  // Exactly one alert announces the refusal; the routine page must not duplicate it.
  await expect(page.getByRole('alert')).toHaveCount(1);
  await expect(page.getByRole('alert')).toContainText('Resolve the retained original operation before starting another change');
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }).then(r => r?.revision), routine.routineId)).toBe(paused!.revision);
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const detail = region(page).locator('[data-run-request-detail]');
  await detail.getByRole('button', { name: 'Compare retained request', exact: true }).click(); await expect(region(page)).toContainText('Verified absent');
  // Guarded release removes only local custody; it cannot cancel work or change the plan.
  await detail.getByRole('button', { name: 'Release retained request', exact: true }).click();
  await expect.poll(async () => journal(desktop)).toEqual([]);
  await expect(region(page)).toContainText('Matching local request removed');
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }).then(r => r?.revision), routine.routineId)).toBe(paused!.revision);
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }).then(r => r?.status), routine.routineId)).toBe('paused');
  expect(await page.evaluate(routineId => window.wivyn.proactive.occurrences({ routineId, limit: 32 }).then(p => p.items), routine.routineId)).toEqual([]);
  expect(desktop.calls()).toBe(0);
  await desktop.capture('run-now-guarded-release');
});
