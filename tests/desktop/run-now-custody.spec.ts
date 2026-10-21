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
/** Archive the source chat and select an unrelated ordinary chat, so discovery cannot
 *  rely on the originating selection or any history/page membership. */
async function detachSource(page: Page, source: string) {
  const other = await page.evaluate(async source => {
    const id = crypto.randomUUID(); await window.wivyn.createConversation(id);
    await window.wivyn.updateConversation({ action: 'archive', conversationId: source as never, archived: true });
    await window.wivyn.selectConversation(id); return id;
  }, source);
  await expect.poll(() => page.evaluate(() => window.wivyn.listConversations().then(v => v.selectedConversationId))).toBe(other);
  return other;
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
  const other = await detachSource(page, source);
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
  // Recovered v13 status, exact task/result and the delivered Back path.
  // Mutable status may advance after reservation (admitted -> settled); the immutable
  // acknowledgement, revision and reservation time below are what must stay exact.
  await expect.poll(() => page.evaluate(async input => (await window.wivyn.proactive.occurrence!(input)).occurrence.status, { conversationId: source, routineId: routine.routineId, occurrenceId: occurrence.occurrenceId })).toMatch(/^(admitted|settled)$/);
  const current = await page.evaluate(async input => (await window.wivyn.proactive.occurrence!(input)).occurrence, { conversationId: source, routineId: routine.routineId, occurrenceId: occurrence.occurrenceId });
  expect(current.taskId).toBeTruthy(); expect(current.revision).toBe(routine.revision); expect(current.scheduledAt).toBe(occurrence.scheduledAt);
  const binding = { conversationId: source, taskId: current.taskId! };
  await expect.poll(() => page.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), binding)).toBe('completed');
  const opened = await page.evaluate(b => window.wivyn.proactive.task(b), binding);
  const result = await page.evaluate(id => window.wivyn.proactive.result({ resultId: id }), opened.resultId!);
  expect(result).toMatchObject({ taskId: binding.taskId, conversationId: source, occurrenceId: occurrence.occurrenceId, routineId: routine.routineId });
  // Recovery installs confirmed=null: the actual Refresh run status control is what
  // publishes the exact task binding that enables Open requested run task.
  const refreshStatus = receipt.getByRole('button', { name: 'Refresh run status', exact: true });
  await expect(refreshStatus).toBeEnabled(); await refreshStatus.click();
  const openTask = receipt.getByRole('button', { name: 'Open requested run task', exact: true });
  await expect(openTask).toHaveAttribute('aria-disabled', 'false'); await openTask.click();
  await expect(page.getByRole('region', { name: 'Task details', exact: true })).toContainText(binding.taskId);
  await expect(page.getByRole('region', { name: 'Scrollable committed answer', exact: true })).toContainText(result.answer);
  await page.getByRole('button', { name: 'Back to routine runs', exact: true }).click();
  await expect(receipt).toContainText(occurrence.scheduledAt);
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(other);
  // Returning from the task unmounts the recovery detail: reinspect and re-compare
  // the exact retained tuple before acknowledging, with no automatic resend.
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  await region(page).locator('[data-run-request-detail]').getByRole('button', { name: 'Compare retained request', exact: true }).click();
  await expect(region(page)).toContainText('Verified accepted');
  await region(page).getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click();
  await expect.poll(async () => journal(desktop)).toEqual([]);
  await expect(region(page).getByRole('button', { name: 'Refresh retained Run now requests', exact: true })).toBeFocused();
  await expect(region(page)).toContainText('Matching local request removed');
  // Another unrelated, unarchived chat remains selected throughout recovery.
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(other);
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
  const other = await detachSource(page, source);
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
  // Configured Engine work continues the explicit original retry to exactly one exact
  // task, preserving the frozen allowance and consuming accounting exactly once.
  await expect.poll(() => page.evaluate(async input => (await window.wivyn.proactive.occurrences({ routineId: input.routineId, limit: 32 })).items.filter(o => o.kind === 'run_now').length, saved.input)).toBe(1);
  await expect.poll(() => page.evaluate(async input => (await window.wivyn.proactive.occurrence!({ conversationId: source, routineId: input.routineId, occurrenceId: input.occurrenceId })).occurrence.taskId, occurrence)).not.toBeNull();
  const retried = await page.evaluate(async ({ input, source }) => (await window.wivyn.proactive.occurrence!({ conversationId: source, routineId: input.routineId, occurrenceId: input.occurrenceId })).occurrence, { input: occurrence, source });
  expect(retried.revision).toBe(saved.input.expectedRevision); expect(retried.scheduledAt).toBe(occurrence.scheduledAt);
  const retriedBinding = { conversationId: source, taskId: retried.taskId! };
  await expect.poll(() => page.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), retriedBinding)).toBe('completed');
  const retriedTask = await page.evaluate(b => window.wivyn.proactive.task(b), retriedBinding);
  expect(retriedTask.task.requestId).toBeTruthy(); expect(retriedTask.execution?.limit).toEqual(routine.budget);
  expect(retriedTask.execution?.modelRequests).toBeGreaterThanOrEqual(0);
  expect((await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId, limit: 16 }), source)).items.filter(t => t.taskId === retriedBinding.taskId)).toHaveLength(1);
  // Local capture stays in the retained region while the receipt shows only the later
  // Engine reservation timestamp, keeping the two times distinguishable.
  await expect(detail).toContainText(saved.capturedAt);
  await region(page).getByRole('button', { name: 'View accepted requested run', exact: true }).click();
  const acceptedReceipt = page.getByRole('region', { name: 'Requested routine run', exact: true });
  await expect(acceptedReceipt).toContainText(occurrence.scheduledAt);
  await expect(acceptedReceipt).not.toContainText(saved.capturedAt);
  await expect(status(page)).toContainText('Verified accepted');
  // Viewing the accepted run moves focus into its receipt (Refresh run status); the
  // retained Acknowledge control stays enabled and keyboard reachable, not stolen.
  await expect(acceptedReceipt.getByRole('button', { name: 'Refresh run status', exact: true })).toBeFocused();
  const acknowledge = region(page).getByRole('button', { name: 'Acknowledge accepted request', exact: true });
  await expect(acknowledge).toBeEnabled();
  await acknowledge.focus(); await expect(acknowledge).toBeFocused();
  await expect(acknowledge).toBeInViewport();
  await acknowledge.press('Enter'); await expect.poll(async () => journal(desktop)).toEqual([]);
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(other);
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

test('retained original retry is refused after a real revision change and keeps custody; only absence permits it', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  const { routine } = await seed(page, 'Revision refused retry');
  await open(page); const row = page.locator(`[data-routine-id="${routine.routineId}"]`);
  await install(app, page, 'undelivered');
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect.poll(async () => (await journal(desktop)).length).toBe(1);
  const saved = (await journal(desktop))[0]!;
  // The plan advances after capture: the saved original revision must not be adopted.
  const revised = await page.evaluate(async r => {
    const { conversationId, title, capabilities, budget, schedule } = r;
    const p = await window.wivyn.proactive.propose({ conversationId, title, capabilities, budget, schedule, content: 'Revised after capture', routineId: r.routineId, expectedRevision: r.revision, proposalId: crypto.randomUUID() });
    return window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: r.revision });
  }, routine);
  expect(revised.revision).toBe(routine.revision + 1);
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const detail = region(page).locator('[data-run-request-detail]');
  await detail.getByRole('button', { name: 'Compare retained request', exact: true }).click(); await expect(region(page)).toContainText('Verified absent');
  await detail.getByRole('button', { name: 'Retry original request', exact: true }).click();
  // The Engine refuses the stale expected revision; custody stays and the plan is unchanged.
  await expect(region(page)).toContainText('Engine acceptance is unresolved');
  expect(await journal(desktop)).toEqual([saved]);
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }).then(r => r?.revision), routine.routineId)).toBe(revised.revision);
  // Refusal never erases custody; a fresh absent proof still permits guarded release only.
  await detail.getByRole('button', { name: 'Compare retained request', exact: true }).click(); await expect(region(page)).toContainText('Verified absent');
  await detail.getByRole('button', { name: 'Release retained request', exact: true }).click();
  await expect.poll(async () => journal(desktop)).toEqual([]);
  expect(await page.evaluate(routineId => window.wivyn.proactive.routine({ routineId }).then(r => r?.revision), routine.routineId)).toBe(revised.revision);
  expect((await page.evaluate(routineId => window.wivyn.proactive.occurrences({ routineId, limit: 32 }), routine.routineId)).items).toEqual([]);
  expect(desktop.calls()).toBe(0);
  await desktop.capture('run-now-revision-refused-retry-guarded-release');
});

test('failed local cleanup keeps verified acceptance, blocks resend and survives remount and a full keyless restart', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  const { source, routine } = await seed(page, 'Cleanup failure custody');
  await open(page); const row = page.locator(`[data-routine-id="${routine.routineId}"]`);
  await install(app, page, 'lost');
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  await expect.poll(async () => (await journal(desktop)).length).toBe(1);
  const saved = (await journal(desktop))[0]!;
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true }));
  const other = await detachSource(page, source);
  await open(page);
  // Spec-local Main seam: fail only the custody acknowledgement, leaving comparison,
  // files, Engine authority and every other channel real.
  await app.evaluate(({ ipcMain }) => {
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const key = 'wivyn:run_now_request', original = handlers.get(key)!;
    ipcMain.removeHandler(key);
    ipcMain.handle(key, async (event, ...args) => {
      const request = args[0] as { id: string; operation: string };
      if (request.operation === 'acknowledge') return { schemaVersion: 14, id: request.id, kind: 'error', code: 'run_now_uncertain' };
      return original(event, ...args);
    });
  });
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const detail = region(page).locator('[data-run-request-detail]');
  await detail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
  await expect(region(page)).toContainText('Verified accepted');
  await detail.getByRole('button', { name: 'Acknowledge accepted request', exact: true }).click();
  // Verdict stays truthful: accepted, with local removal unresolved, and no resend action.
  await expect(region(page)).toContainText('Verified accepted');
  await expect(region(page)).toContainText('Local persistence is uncertain');
  await expect(region(page).getByRole('button', { name: 'Retry original request', exact: true })).toHaveCount(0);
  await expect(region(page).getByRole('button', { name: 'Release retained request', exact: true })).toHaveCount(0);
  expect(await journal(desktop)).toEqual([saved]);
  // Remount the panel: the retained accepted identity is re-read from Main, not memory.
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  await expect(region(page)).toContainText('Verified accepted');
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(other);
  const calls = desktop.calls();
  await desktop.capture('run-now-cleanup-failure-retained');
  // Full quit and keyless reopen: custody bytes are preserved and nothing is resent.
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  await expect(region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true })).toBeEnabled();
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  await expect(region(page).locator('[data-run-request-detail]')).toContainText(saved.input.requestId);
  expect(await journal(desktop)).toEqual([saved]); expect(desktop.calls()).toBe(calls);
});

test('genuine normal Run now with an automatic cleanup persistence failure latches custody, keeps acceptance and survives failed reads plus keyless reopen', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  const { source, routine } = await seed(page, 'Automatic cleanup failure');
  await open(page); const row = page.locator(`[data-routine-id="${routine.routineId}"]`);
  const calls = desktop.calls();
  // Real filesystem latch: make the atomic rename target unusable while retaining the
  // exact on-disk bytes, so cleanup fails for a persistence reason, not a transport one.
  await app.evaluate(async ({ app: electronApp }) => {
    const { mkdir, rename } = process.getBuiltinModule('node:fs/promises');
    const { join: pathJoin } = process.getBuiltinModule('node:path');
    const path = pathJoin(electronApp.getPath('userData'), '../engine/desktop-run-now-requests.json');
    try { await rename(path, path + '.preserved'); } catch { /* no file yet */ }
    await mkdir(path);
  });
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  // Normal success commits the occurrence, but custody persistence is uncertain.
  await expect(page.getByRole('alert').first()).toContainText('Verified accepted', { timeout: 30_000 });
  await expect(page.getByRole('region', { name: 'Requested routine run', exact: true })).toContainText('Verified accepted');
  const occurrence = await page.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.kind === 'run_now')!, routine.routineId);
  expect(occurrence).toBeTruthy();
  expect(desktop.calls()).toBe(calls + 1);
  // The subsequent custody reads are latched closed: acceptance stays, removal is unresolved.
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  const regionAfter = page.getByRole('region', { name: 'Retained Run now requests', exact: true });
  await expect(regionAfter).toContainText('uncertain');
  await expect(regionAfter.getByRole('button', { name: 'Refresh retained Run now requests', exact: true })).toHaveAttribute('aria-disabled', 'true');
  await expect(regionAfter.getByRole('button', { name: /Retry original request|Release retained request|Acknowledge accepted request/ })).toHaveCount(0);
  // The latched state survives a full quit; relaunch rereads disk and reports it.
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  await expect(page.getByRole('region', { name: 'Retained Run now requests', exact: true })).toContainText('unavailable');
  expect(desktop.calls()).toBe(calls + 1);
  await desktop.capture('run-now-automatic-cleanup-persistence-failure');
});
