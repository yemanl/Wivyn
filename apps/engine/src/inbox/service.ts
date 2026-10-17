import { createHash } from 'node:crypto';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import type { Tx } from '@earendil-works/pi-durable';
import { z } from 'zod';
import { InboxFilteredInputSchema, InboxDecisionSchema, InboxItemSchema, ResidentSettingsSchema, TaskResultSchema, TaskSummarySchema, type InboxItem, type PublicPage } from '@wivyn/contracts';
import type { InboxModule, InboxModulePorts } from '../proactive-contracts/ports.js';
import { InboxError, InboxCatalog, InboxManifest, InboxRows, ManifestSchema, catalogId, decodeCursor, decodeFilteredCursor, encodeCursor, liveRow, manifest, parse, row } from './store.js';

const EventSchema = z.strictObject({ eventId: z.uuid(), sequence: z.number().int().positive().safe(), conversationId: z.uuid(),
  at: z.iso.datetime({ precision: 3 }), target: InboxItemSchema.shape.target, taskId: z.uuid().nullable(), routineId: z.uuid().nullable() });
const EventsSchema = z.strictObject({ items: z.array(EventSchema).max(32), through: z.number().int().nonnegative().safe(), more: z.boolean() });
const PageSchema = z.strictObject({ hidden: z.boolean(), cursor: z.string().min(1).max(512).optional(), limit: z.number().int().min(1).max(32).default(16) });
const BindingSchema = z.strictObject({ itemId: z.uuid(), conversationId: z.uuid().optional() });
export function createInboxService(ports: InboxModulePorts) {
  let tail: Promise<unknown> = Promise.resolve();
  function serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = tail.then(async () => {
      try { return await operation(); }
      catch (error) { if (error instanceof InboxError) throw error; throw new InboxError('runtime_unavailable'); }
    });
    tail = next.catch(() => {});
    return next;
  }
  const commit = <T>(operation: (tx: Tx) => Promise<T>): Promise<T> => ports.coordinate(() => ports.harness.commit(operation, context));
  async function get(input: { itemId: string; conversationId?: string }) {
    const binding = parse(BindingSchema, input, 'invalid_input');
    if (!await manifest(ports.harness)) throw new InboxError('not_found');
    const value = await row(ports.harness, binding.itemId);
    if (!value || (binding.conversationId !== undefined && value.item.conversationId !== binding.conversationId)) throw new InboxError('not_found');
    return value.item;
  }
  async function verify(event: z.infer<typeof EventSchema>) {
    if (event.target.kind === 'attention' && event.target.taskId !== event.taskId) throw new InboxError('corrupt_store');
    if (event.target.kind === 'routine' && event.target.routineId !== event.routineId) throw new InboxError('corrupt_store');
    if (event.taskId) {
      const task = parse(TaskSummarySchema, await ports.sources.task(event.taskId));
      if (task.taskId !== event.taskId || task.conversationId !== event.conversationId) throw new InboxError('corrupt_store');
      if (event.target.kind === 'result' && (task.status !== 'completed' || task.resultId !== event.target.resultId)) throw new InboxError('corrupt_store');
    }
    if (event.target.kind === 'result') {
      const result = parse(TaskResultSchema, await ports.sources.result(event.target.resultId));
      if (result.resultId !== event.target.resultId || result.taskId !== event.taskId || result.conversationId !== event.conversationId || result.routineId !== event.routineId) throw new InboxError('corrupt_store');
    }
  }
  async function consume(source: 'tasks' | 'routines') {
    const state = await manifest(ports.harness);
    const after = state?.consumed[source] ?? 0;
    const page = parse(EventsSchema, await ports.sources.events({ source, after, limit: 32 }));
    let previous = after;
    for (const event of page.items) {
      if (event.sequence <= previous) throw new InboxError('corrupt_store');
      previous = event.sequence;
      // Snapshot distinguishes an absent family member from a corrupt persisted null seed.
      if (await row(ports.harness, event.eventId) && !state) throw new InboxError('corrupt_store');
      await verify(event);
    }
    if (page.through !== previous || (!page.items.length && page.more)) throw new InboxError('corrupt_store');
    if (!page.items.length) return false;
    await commit<void>(async tx => {
      const m = await tx.doc(InboxManifest); parse(ManifestSchema, m);
      if (m.consumed[source] !== after) throw new InboxError('conflict');
      for (const event of page.items) {
        const { sequence: _sequence, ...identity } = event;
        const fingerprint = createHash('sha256').update(JSON.stringify(identity)).digest('hex');
        const record = await tx.doc(InboxRows, event.eventId, null);
        if (record.row) {
          const existing = await liveRow(tx, event.eventId);
          if (existing.source !== source || existing.fingerprint !== fingerprint) throw new InboxError('conflict');
          continue;
        }
        if (m.count === Number.MAX_SAFE_INTEGER) throw new InboxError('capacity');
        const catalog = await tx.doc(InboxCatalog, String(Math.floor(m.count / 32)), null);
        if (catalog.ids.length !== m.count % 32 || new Set(catalog.ids).size !== catalog.ids.length) throw new InboxError('corrupt_store');
        record.row = { source, fingerprint, notification: 'pending', item: parse(InboxItemSchema, {
          itemId: event.eventId, eventId: event.eventId, conversationId: event.conversationId, taskId: event.taskId,
          routineId: event.routineId, target: event.target, createdAt: event.at, read: false, hidden: false,
        }) };
        catalog.ids.push(event.eventId); m.count++;
      }
      m.consumed[source] = page.through;
    });
    return page.more;
  }
  async function notify() {
    const state = await manifest(ports.harness);
    if (!state?.settings.notifications) return;
    const high = Math.min(state.count, state.notified + 32);
    for (let position = state.notified; position < high; position++) {
      const id = await catalogId(ports.harness, position, state.count);
      const claimed = await commit<boolean>(async tx => {
        const m = await tx.doc(InboxManifest); parse(ManifestSchema, m);
        if (!m.settings.notifications || m.notified !== position) return false;
        const record = await liveRow(tx, id);
        m.notified = position + 1;
        if (record.notification !== 'pending' || record.item.hidden || record.item.read) return false;
        record.notification = 'claimed'; return true;
      });
      if (!claimed) continue;
      let outcome: 'sent' | 'failed' = 'failed';
      try { if (await ports.notifications.notify({ itemId: id, title: 'Wivyn', body: 'A task update is available.' }) === 'sent') outcome = 'sent'; } catch { /* A claimed attempt is never automatically resent. */ }
      await commit<void>(async tx => { (await liveRow(tx, id)).notification = outcome; });
    }
  }
  async function scan(query: { hidden: boolean; unreadOnly: boolean; cursor?: string | undefined; limit: number }, filtered: boolean): Promise<PublicPage<InboxItem>> {
    const m = await manifest(ports.harness);
    if (!m) { if (query.cursor) throw new InboxError('cursor_invalid'); return { items: [], next: null }; }
    const now = Date.now();
    const cursor = query.cursor
      ? filtered ? decodeFilteredCursor(query.cursor, m.key, query.hidden, query.unreadOnly, m.count, now) : decodeCursor(query.cursor, m.key, query.hidden, m.count, now)
      : filtered ? { v: 2 as const, store: 'inbox-filtered' as const, filter: query.hidden, unreadOnly: query.unreadOnly, high: m.count, position: 0, expires: now + 900_000 }
      : { v: 1 as const, store: 'inbox' as const, filter: query.hidden, high: m.count, position: 0, expires: now + 900_000 };
    const items: InboxItem[] = [];
    for (let scanned = 0; scanned < 32 && cursor.position < cursor.high && items.length < query.limit; scanned++, cursor.position++) {
      const id = await catalogId(ports.harness, cursor.position, m.count);
      const value = await row(ports.harness, id);
      if (!value) throw new InboxError('corrupt_store');
      if (value.item.hidden === query.hidden && (!query.unreadOnly || !value.item.read)) items.push(value.item);
    }
    return { items, next: cursor.position === cursor.high ? null : encodeCursor(cursor, m.key) };
  }
  const service = {
    /** At most 1024 events/source and 32 notification candidates per call. D schedules bounded follow-up passes. */
    reconcile: () => serial(async () => {
      for (const source of ['tasks', 'routines'] as const) for (let page = 0; page < 32; page++) if (!await consume(source)) break;
      await notify();
    }),
    page: (input: { hidden: boolean; cursor?: string; limit: number }) => serial(() => scan({ ...parse(PageSchema, input, 'invalid_input'), unreadOnly: false }, false)),
    filteredPage: (input: import('@wivyn/contracts').InboxFilteredInput) => serial(() => scan(parse(InboxFilteredInputSchema, input, 'invalid_input'), true)),
    get: (input: { itemId: string; conversationId?: string }) => serial(() => get(input)),
    /** Does not mark read or approve anything. D reauthorizes current target in its destination flow. */
    target: (input: { itemId: string; conversationId?: string }) => serial(async () => (await get(input)).target),
    result: (input: { itemId: string; conversationId?: string }) => serial(async () => {
      const item = await get(input);
      if (item.target.kind !== 'result') throw new InboxError('not_found');
      const value = parse(TaskResultSchema, await ports.sources.result(item.target.resultId));
      if (value.resultId !== item.target.resultId || value.taskId !== item.taskId || value.conversationId !== item.conversationId || value.routineId !== item.routineId) throw new InboxError('not_found');
      return value;
    }),
    decide: (input: { itemId: string; read: boolean; hidden: boolean }) => serial(async () => {
      const decision = parse(InboxDecisionSchema, input, 'invalid_input');
      await get({ itemId: decision.itemId });
      return commit<InboxItem>(async tx => {
        const value = await liveRow(tx, decision.itemId);
        value.item.read = decision.read; value.item.hidden = decision.hidden;
        return parse(InboxItemSchema, value.item);
      });
    }),
    settings: () => serial(async () => (await manifest(ports.harness))?.settings ?? { enabled: false, notifications: false }),
    setSettings: (input: { enabled: boolean; notifications: boolean }) => serial(async () => {
      const settings = parse(ResidentSettingsSchema, input, 'invalid_input');
      const current = await manifest(ports.harness);
      if (current || settings.enabled || settings.notifications) await commit<void>(async tx => {
        const m = await tx.doc(InboxManifest); parse(ManifestSchema, m); m.settings = settings;
      });
      await ports.resident.apply(settings);
      return settings;
    }),
  } satisfies InboxModule & Record<string, unknown>;
  return service;
}
