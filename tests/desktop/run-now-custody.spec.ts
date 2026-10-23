import { captureDesign } from './design-capture.js';
import { test, expect, ANSWER } from './fixtures.js';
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
/** Open while Main's persistence latch is closed: discovery cannot report ready. */
async function openLatched(page: Page) {
  await page.getByRole('button', { name: 'Routines & inbox', exact: true }).click();
  await page.getByRole('navigation', { name: 'Proactive views' }).getByRole('button', { name: 'Routines', exact: true }).click();
  await expect(region(page)).toContainText('Local persistence is uncertain');
}
/**
 * Reads the live retained journal. It is poll-safe: a not-yet-written (or already
 * removed) file is an ordinary intermediate state, so absence is reported as an empty
 * journal instead of throwing ENOENT through `expect.poll`. Malformed content still
 * throws, because that is a real integrity failure rather than a timing state.
 */
async function journal(desktop: { directory: string }) {
  let bytes: string;
  try { bytes = await readFile(join(desktop.directory, 'desktop-run-now-requests.json'), 'utf8'); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw error; }
  return RunNowJournalSchema.parse(JSON.parse(bytes)).entries;
}
/**
 * Reads the retained journal without assuming the live path is readable. While a
 * test obstruction replaces it with a directory, the exact preserved bytes live at
 * `<journal>.original`; after restoration they are back at the live path. This keeps
 * evidence-reading ordering explicit instead of failing with EISDIR.
 */
async function journalEvidence(desktop: { directory: string }, where: 'live' | 'preserved') {
  const base = join(desktop.directory, 'desktop-run-now-requests.json');
  const bytes = await readFile(where === 'live' ? base : base + '.original', 'utf8');
  return { entries: RunNowJournalSchema.parse(JSON.parse(bytes)).entries, bytes };
}
async function seed(page: Page, title: string, options: { capabilities?: boolean; budget?: { modelRequests: number; toolCalls: number; durationMs: number } } = {}) {
  const source = (await page.evaluate(() => window.wivyn.getConversation())).snapshot.conversationId;
  await page.evaluate(() => window.wivyn.automaticMemory.setEnabled(false));
  const selected = options.capabilities ? await page.evaluate(() => window.wivyn.proactive.capabilities()) : [];
  const routine = await page.evaluate(async ({ conversationId, title, capabilities, budget }) => {
    // The frozen allowance is part of the retained request's plan and must survive the
    // original retry unchanged; capabilities select what the configured provider may do.
    const p = await window.wivyn.proactive.propose({ conversationId, proposalId: crypto.randomUUID(), routineId: crypto.randomUUID(), expectedRevision: 0, title, content: 'Synthetic scheduled work', capabilities, budget, schedule: { kind: 'once', zone: 'UTC', at: '2099-10-21T10:00:00.000Z' } });
    return window.wivyn.proactive.confirm({ proposalId: p.proposalId, digest: p.digest, expectedRevision: 0 });
  }, { conversationId: source, title, capabilities: selected, budget: options.budget ?? { modelRequests: 1, toolCalls: 0, durationMs: 60000 } });
  return { source, routine };
}
/**
 * Asserts the exact occurrence reached exactly one completed task whose frozen allowance,
 * original binding and accounting are unchanged, and whose committed result is readable.
 * A configured provider must really have consumed requests; keyless absence cannot admit.
 */
async function completed(page: Page, conversationId: string, occurrence: { routineId: string; occurrenceId: string; scheduledAt: string; revision: number }, budget: { modelRequests: number; toolCalls: number; durationMs: number }) {
  const binding = await (async () => {
    let taskId: string | null = null;
    await expect.poll(() => page.evaluate(async input => (await window.wivyn.proactive.occurrence!(input)).occurrence.taskId, { conversationId, routineId: occurrence.routineId, occurrenceId: occurrence.occurrenceId })).not.toBeNull();
    taskId = await page.evaluate(async input => (await window.wivyn.proactive.occurrence!(input)).occurrence.taskId, { conversationId, routineId: occurrence.routineId, occurrenceId: occurrence.occurrenceId });
    return { conversationId, taskId: taskId! };
  })();
  await expect.poll(() => page.evaluate(b => window.wivyn.proactive.task(b).then(d => d.task.status), binding)).toBe('completed');
  const detail = await page.evaluate(b => window.wivyn.proactive.task(b), binding);
  expect(detail.task.conversationId).toBe(conversationId);
  expect(detail.execution?.limit).toEqual(budget);
  expect(detail.execution?.modelRequests).toBeGreaterThan(0);
  expect(detail.execution?.modelRequests).toBeLessThanOrEqual(budget.modelRequests);
  // Exactly one task for this occurrence: no converging duplicate was admitted.
  const tasks = await page.evaluate(conversationId => window.wivyn.proactive.tasks({ conversationId, limit: 32 }), conversationId);
  expect(tasks.items.filter(t => t.taskId === binding.taskId)).toHaveLength(1);
  const result = await page.evaluate(resultId => window.wivyn.proactive.result({ resultId }), detail.resultId!);
  // The committed result is the exact occurrence association, not just a truthy id.
  expect(result).toMatchObject({ taskId: binding.taskId, conversationId, occurrenceId: occurrence.occurrenceId, routineId: occurrence.routineId });
  return { ...binding, detail, result };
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
  // Main's caller timeout has elapsed; the Engine committed the exact control/occurrence.
  // With configured provider execution the journey establishes the exact completed task
  // and result BEFORE shutdown, so keyless recovery proves only custody preservation.
  const occurrence = await page.evaluate(async input => (await window.wivyn.proactive.occurrences({ routineId: input.routineId, limit: 32 })).items.find(o => o.kind === 'run_now' && o.revision === input.expectedRevision)!, saved.input);
  expect(occurrence.kind).toBe('run_now'); expect(occurrence.revision).toBe(routine.revision);
  const binding = await completed(page, source, occurrence, routine.budget);
  const answeredCalls = desktop.calls();
  expect(answeredCalls).toBeGreaterThan(0);
  const other = await detachSource(page, source);
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  // The retained identity is discovered from Main alone, with the source archived and a
  // different ordinary chat selected; discovery itself never resends.
  await expect(region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true })).toBeEnabled();
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const detail = region(page).locator('[data-run-request-detail]');
  await expect(detail).toContainText(source); await expect(detail).toContainText(routine.routineId); await expect(detail).toContainText(saved.input.requestId);
  await expect(detail).toContainText(`Expected revision: ${routine.revision}`); await expect(detail).toContainText(saved.capturedAt); await expect(detail).toContainText('not Engine acceptance or reservation time');
  await detail.getByRole('button', { name: 'Compare retained request', exact: true }).focus(); await page.keyboard.press('Enter');
  await expect(region(page)).toContainText('Verified accepted'); await expect(region(page)).toContainText(occurrence.occurrenceId);
  expect(desktop.calls()).toBe(answeredCalls);
  await expect(region(page).getByRole('button', { name: 'Acknowledge accepted request', exact: true })).toBeEnabled();
  await captureDesign(desktop, app, page, 'run-now-retained-accepted', detail.getByRole('button', { name: 'Acknowledge accepted request', exact: true }));
  const view = region(page).getByRole('button', { name: 'View accepted requested run', exact: true });
  await expect(view).toBeEnabled(); await view.click();
  const receipt = page.getByRole('region', { name: 'Requested routine run', exact: true });
  await expect(receipt).toContainText(occurrence.scheduledAt);
  // Recovered v13 status, exact task/result and the delivered Back path.
  const current = await page.evaluate(async input => (await window.wivyn.proactive.occurrence!(input)).occurrence, { conversationId: source, routineId: routine.routineId, occurrenceId: occurrence.occurrenceId });
  expect(current.taskId).toBe(binding.taskId); expect(current.revision).toBe(routine.revision); expect(current.scheduledAt).toBe(occurrence.scheduledAt);
  // Recovery installs confirmed=null: the actual Refresh run status control is what
  // publishes the exact task binding that enables Open requested run task.
  const refreshStatus = receipt.getByRole('button', { name: 'Refresh run status', exact: true });
  await expect(refreshStatus).toBeEnabled(); await refreshStatus.click();
  const openTask = receipt.getByRole('button', { name: 'Open requested run task', exact: true });
  await expect(openTask).toHaveAttribute('aria-disabled', 'false'); await openTask.click();
  await expect(page.getByRole('region', { name: 'Task details', exact: true })).toContainText(binding.taskId);
  await expect(page.getByRole('region', { name: 'Scrollable committed answer', exact: true })).toContainText(ANSWER);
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
  expect(desktop.calls()).toBe(answeredCalls);
  await desktop.capture('run-now-committed-lost-ack-keyless-recovery');
});

test('captured-but-undelivered Run now forwards no Engine mutation; keyless absence permits only explicit original retry with distinct capture/reservation times', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  const { source, routine } = await seed(page, 'Undelivered custody', { capabilities: true, budget: { modelRequests: 4, toolCalls: 1, durationMs: 60000 } });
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
  // Keyless reopen: an absent request must be discoverable, inspectable and comparable
  // without any provider, and none of those reads may send or admit work.
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const detail = region(page).locator('[data-run-request-detail]');
  await detail.getByRole('button', { name: 'Compare retained request', exact: true }).click(); await expect(region(page)).toContainText('Verified absent');
  expect(desktop.calls()).toBe(calls); expect(await journal(desktop)).toHaveLength(1);
  await captureDesign(desktop, app, page, 'run-now-retained-absent', detail.getByRole('button', { name: 'Retry original request', exact: true }));
  for (const size of [[760, 560], [900, 700]] as const) {
    await app.evaluate(({ BrowserWindow }, size) => BrowserWindow.getAllWindows()[0]!.setSize(size[0], size[1]), [...size] as [number, number]);
    for (const theme of ['light', 'dark'] as const) {
      await app.evaluate(({ nativeTheme }, theme) => { nativeTheme.themeSource = theme; }, theme); await page.emulateMedia({ colorScheme: null, forcedColors: 'active', reducedMotion: 'reduce' });
      await expect(detail).toContainText(saved.capturedAt); expect(await detail.evaluate(el => el.scrollWidth <= el.clientWidth + 1)).toBe(true);
    }
  }
  // Explicit configured continuation: real provider execution is restored for the
  // intended retry only. The retained tuple and capturedAt must not change.
  await desktop.stop(); desktop.mode('answer'); ({ app, page } = await desktop.launch()); await open(page);
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const retryDetail = region(page).locator('[data-run-request-detail]');
  await retryDetail.getByRole('button', { name: 'Compare retained request', exact: true }).click(); await expect(region(page)).toContainText('Verified absent');
  expect(await journal(desktop)).toEqual([saved]);
  const retry = region(page).getByRole('button', { name: 'Retry original request', exact: true });
  // A composition/229 keydown must not trigger the explicit retry.
  await retry.focus(); await retry.dispatchEvent('keydown', { key: 'Enter', keyCode: 229, isComposing: true }); expect(desktop.calls()).toBe(calls);
  await expect(region(page).getByRole('button', { name: 'Retry original request', exact: true })).toBeEnabled();
  await page.keyboard.press('Enter');
  await expect(region(page)).toContainText('Verified accepted', { timeout: 30_000 });
  await expect.poll(() => page.evaluate(async input => (await window.wivyn.proactive.occurrences({ routineId: input.routineId, limit: 32 })).items.filter(o => o.kind === 'run_now').length, saved.input)).toBe(1);
  const occurrence = await page.evaluate(async input => (await window.wivyn.proactive.occurrences({ routineId: input.routineId, limit: 32 })).items.find(o => o.kind === 'run_now')!, saved.input);
  expect(occurrence.routineId).toBe(saved.input.routineId); expect(occurrence.revision).toBe(saved.input.expectedRevision);
  expect(Date.parse(occurrence.scheduledAt)).toBeGreaterThanOrEqual(Date.parse(saved.capturedAt));
  // The original retry converges on exactly one exact completed task with the original
  // frozen allowance and the original conversation binding.
  const binding = await completed(page, source, occurrence, routine.budget);
  expect(binding.detail.execution!.modelRequests).toBeGreaterThan(0);
  expect(desktop.calls()).toBeGreaterThan(calls);
  // Local capture stays in the retained region while the receipt shows only the later
  // Engine reservation timestamp, keeping the two times distinguishable.
  await expect(retryDetail).toContainText(saved.capturedAt);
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
  // Genuine recovery cleanup failure: the obstruction is armed for the explicit
  // acknowledgement only, so Main's real persistence path fails on a real filesystem
  // while comparison authority, Engine state and every other channel stay unchanged.
  await app.evaluate(async ({ app: electronApp, ipcMain }) => {
    const { mkdir, rename } = process.getBuiltinModule('node:fs/promises');
    const { join } = process.getBuiltinModule('node:path');
    const file = join(electronApp.getPath('userData'), '..', 'engine', 'desktop-run-now-requests.json');
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const key = 'wivyn:run_now_request', original = handlers.get(key)!;
    ipcMain.removeHandler(key);
    ipcMain.handle(key, async (event, ...args: unknown[]) => {
      const request = args[0] as { operation: string };
      if (request.operation === 'acknowledge') {
        // Preserve the retained bytes beside the obstruction, then make the production
        // atomic rename target a directory: EISDIR/ENOTEMPTY, not a synthetic reply.
        try { await rename(file, file + '.original'); } catch { /* already obstructed */ }
        await mkdir(file, { recursive: true });
      }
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
  await expect(region(page).getByRole('button', { name: /Retry original request|Release retained request|Acknowledge accepted request/ })).toHaveCount(0);
  await expect(detail.getByRole('button', { name: 'Compare retained request', exact: true })).toHaveAttribute('aria-disabled', 'true');
  // Remount the panel: the closed latch comes from Main, not from view memory, and the
  // accepted identity is still reported even though custody reads now fail.
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await openLatched(page);
  await expect(region(page)).toContainText('Verified accepted');
  expect((await page.evaluate(() => window.wivyn.listConversations())).selectedConversationId).toBe(other);
  const calls = desktop.calls();
  await desktop.capture('run-now-cleanup-failure-retained');
  // Remove only the test obstruction and restore the exact preserved bytes; this
  // session's Main latch is deliberately not reset.
  await app.evaluate(async ({ app: electronApp }) => {
    const { rm, rename } = process.getBuiltinModule('node:fs/promises');
    const { join } = process.getBuiltinModule('node:path');
    const file = join(electronApp.getPath('userData'), '..', 'engine', 'desktop-run-now-requests.json');
    await rm(file, { recursive: true, force: true });
    await rename(file + '.original', file);
  });
  // The preserved request survived verbatim on disk.
  expect(await journal(desktop)).toEqual([saved]);
  // Full quit and keyless reopen: the exact preserved bytes are re-read and nothing is resent.
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  await expect(region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true })).toBeEnabled();
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const reopenedDetail = region(page).locator('[data-run-request-detail]');
  await expect(reopenedDetail).toContainText(saved.input.requestId);
  await reopenedDetail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
  await expect(region(page)).toContainText('Verified accepted');
  const accepted = await page.evaluate(async input => (await window.wivyn.proactive.occurrences({ routineId: input.routineId, limit: 32 })).items.find(o => o.kind === 'run_now')!, saved.input);
  await expect(region(page)).toContainText(accepted.occurrenceId);
  expect(desktop.calls()).toBe(calls);
});

test('genuine normal Run now with an automatic cleanup persistence failure latches custody, keeps acceptance and survives failed reads plus keyless reopen', async ({ desktop }) => {
  let { app, page } = await desktop.launch();
  const { source, routine } = await seed(page, 'Automatic cleanup failure', { capabilities: true, budget: { modelRequests: 4, toolCalls: 1, durationMs: 60000 } });
  await open(page); const row = page.locator(`[data-routine-id="${routine.routineId}"]`);
  const calls = desktop.calls();
  // Spec-local obstruction of the production persistence step only. It is armed for the
  // automatic acknowledgement that follows a genuine accept, so capture and forwarding
  // are unaffected; when it fires it replaces the real journal with a directory that
  // holds a byte-identical copy, so the production atomic rename fails on the filesystem.
  await app.evaluate(async ({ app: electronApp, ipcMain }) => {
    const { mkdir, rename, readFile: read } = process.getBuiltinModule('node:fs/promises');
    const { join } = process.getBuiltinModule('node:path');
    const file = join(electronApp.getPath('userData'), '..', 'engine', 'desktop-run-now-requests.json');
    const state = { fired: false, preserved: '' };
    (globalThis as unknown as { __cleanupFault: typeof state }).__cleanupFault = state;
    const handlers = (ipcMain as unknown as { _invokeHandlers: Map<string, (...a: unknown[]) => unknown> })._invokeHandlers;
    const key = 'wivyn:run_now_request', original = handlers.get(key)!;
    ipcMain.removeHandler(key);
    ipcMain.handle(key, async (event, ...args: unknown[]) => {
      const request = args[0] as { operation: string };
      if (request.operation === 'acknowledge' && !state.fired) {
        state.fired = true;
        state.preserved = await read(file, 'utf8');
        await rename(file, file + '.original');
        await mkdir(file);
      }
      return original(event, ...args);
    });
  });
  await row.getByRole('button', { name: 'Run now', exact: true }).click();
  // Genuine acceptance is published first; the real cleanup persistence failure then
  // leaves verified acceptance with an explicitly unresolved local removal.
  const receiptRegion = page.getByRole('region', { name: 'Requested routine run', exact: true });
  await expect(receiptRegion).toBeVisible({ timeout: 30_000 });
  // The receipt's own alert keeps the authoritative verdict truthful and actionable.
  await expect(receiptRegion).toContainText('Verified accepted. Local request cleanup is unresolved');
  // The obstruction is active, so evidence is read from the byte-identical preserved
  // copy rather than the now-unreadable live path.
  const preserved = await journalEvidence(desktop, 'preserved');
  expect(preserved.entries).toHaveLength(1);
  const saved = preserved.entries[0]!;
  expect(saved.input.conversationId).toBe(source); expect(saved.input.routineId).toBe(routine.routineId);
  const fault = await app.evaluate(() => (globalThis as unknown as { __cleanupFault: { fired: boolean; preserved: string } }).__cleanupFault);
  expect(fault.fired).toBe(true);
  expect(fault.preserved).toContain(saved.input.requestId);
  // The bytes the fault preserved are exactly the bytes on disk before the obstruction.
  expect(JSON.parse(fault.preserved).entries).toEqual(preserved.entries);
  expect(desktop.calls()).toBeGreaterThan(calls);
  const occurrence = await page.evaluate(async routineId => (await window.wivyn.proactive.occurrences({ routineId, limit: 32 })).items.find(o => o.kind === 'run_now')!, routine.routineId);
  expect(occurrence.revision).toBe(saved.input.expectedRevision);
  const binding = await completed(page, source, occurrence, routine.budget);
  // An ordinary discovery read now hits the closed latch instead of reporting an empty
  // list, so the owner cannot be told that nothing is retained.
  const refreshRetained = region(page).getByRole('button', { name: 'Refresh retained Run now requests', exact: true });
  await expect(refreshRetained).toHaveAttribute('aria-disabled', 'false');
  await refreshRetained.click();
  await expect(region(page)).toContainText('Local persistence is uncertain');
  await expect(region(page)).toContainText('Verified accepted');
  await expect(region(page).getByRole('button', { name: /Retry original request|Release retained request|Acknowledge accepted request/ })).toHaveCount(0);
  // Remount cannot clear the latch, because the latch belongs to Main, not the view.
  await page.getByRole('button', { name: 'Back to conversation', exact: true }).click();
  await openLatched(page);
  // Reconnect re-reads through the same Main instance and stays latched.
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0]!.webContents.reload());
  await page.waitForLoadState('domcontentloaded'); await openLatched(page);
  expect(desktop.calls()).toBeGreaterThanOrEqual(calls + 1);
  // Only the test obstruction is removed, restoring the exact preserved bytes; the
  // production latch itself is never reset, so this session stays uncertain.
  await app.evaluate(async ({ app: electronApp }) => {
    const { rm, rename } = process.getBuiltinModule('node:fs/promises');
    const { join } = process.getBuiltinModule('node:path');
    const file = join(electronApp.getPath('userData'), '..', 'engine', 'desktop-run-now-requests.json');
    await rm(file, { recursive: true, force: true });
    await rename(file + '.original', file);
  });
  // After restoring only the test obstruction, the live journal equals the snapshot
  // taken before it and is byte-identical to the preserved copy.
  const restored = await journalEvidence(desktop, 'live');
  expect(restored.entries).toEqual(preserved.entries);
  expect(restored.bytes).toBe(preserved.bytes);
  // Full quit and keyless reopen: the retained request is re-read from disk and still
  // proves the same acceptance, with no provider configured and nothing resent.
  const reopenedCalls = desktop.calls();
  await desktop.stop(); ({ app, page } = await desktop.launch({ keyless: true })); await open(page);
  await region(page).getByRole('button', { name: `Inspect retained Run now: ${routine.routineId}`, exact: true }).click();
  const keylessDetail = region(page).locator('[data-run-request-detail]');
  await keylessDetail.getByRole('button', { name: 'Compare retained request', exact: true }).click();
  await expect(region(page)).toContainText('Verified accepted');
  await expect(region(page)).toContainText(occurrence.occurrenceId);
  await expect(region(page)).toContainText(saved.capturedAt);
  expect(desktop.calls()).toBe(reopenedCalls);
  expect(binding.taskId).toBeTruthy();
  await desktop.capture('run-now-automatic-cleanup-persistence-failure');
});
