import { ModuleError, type pulse, type ChangesetSummary, type OpView } from '@wivyn/protocol';
import type { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { MindValue, Op, Rejection } from '../../runtime/mind.js';
import { mindCursor, mindPosition } from '../../runtime/mind-cursor.js';
import type { MindLog } from './log.js';
import type { mindSleep } from './sleep.js';
import type { mindExploration } from './exploration.js';
import type { wakingPresence } from './presence.js';
import type { mindReminders } from './reminders.js';
export const PULSE_VIEW_SCHEMA = `CREATE TABLE exploration_settings(id INTEGER PRIMARY KEY CHECK(id=1),per_run_tokens INTEGER NOT NULL,daily_tokens INTEGER NOT NULL,updated_at INTEGER NOT NULL);
CREATE INDEX events_page ON events(at DESC,id DESC);CREATE INDEX sleeps_state_started ON sleeps(state,started_at DESC);CREATE INDEX sleeps_state_ended ON sleeps(state,ended_at DESC);CREATE INDEX curiosities_state ON curiosities(status,id);CREATE INDEX changesets_reverts ON changesets(reverts);`;
export const pulseViewTables = {
  exploration_settings: {
    keys: ['id'],
    columns: ['id', 'per_run_tokens', 'daily_tokens', 'updated_at'],
    digest: false as const,
  },
};
function visibilityDetail(raw: string) {
  try {
    const value = JSON.parse(raw) as Record<string, unknown>;
    const safe = Object.fromEntries(
      [
        'reason',
        'module',
        'expected',
        'actual',
        'jobId',
        'kind',
        'conversationId',
        'requestId',
        'taskId',
        'project',
        'before',
        'after',
      ]
        .filter(key => typeof value[key] === 'string')
        .map(key => [key, String(value[key]).slice(0, key === 'before' || key === 'after' ? 1200 : 512)]),
    );
    if (Number.isSafeInteger(value.seq)) safe.seq = String(value.seq);
    return JSON.stringify(safe).slice(0, 4000);
  } catch {
    return 'Visibility event';
  }
}
const visibleFields: Record<string, readonly string[]> = {
  nodes: ['title', 'content', 'when_to_recall', 'kind', 'status', 'source', 'scope'],
  edges: ['src', 'dst', 'kind'],
  triggers: ['term', 'node_id'],
  evidence: ['quote', 'role', 'conversation_id', 'request_id'],
  tombstones: ['scope'],
  mood: ['felt'],
  appraisals: ['felt'],
  concerns: ['summary', 'when_to_surface', 'status'],
  narrative: ['text'],
  autobiography: ['text'],
  dispositions: ['kind', 'statement', 'status'],
  stances: ['topic', 'position', 'status'],
  expectations: ['about', 'claim'],
  relationship: ['summary'],
  relationship_events: ['kind', 'text'],
  presence: ['text'],
  curiosities: ['question', 'status', 'exploration'],
  workspace: ['scene'],
};
export function operationView(op: Op): OpView {
  const display = (value: MindValue) => {
    if (value === null) return null;
    const row =
      typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, MindValue>) : {};
    const strings = Object.fromEntries(
      (visibleFields[op.op] ?? []).filter(key => typeof row[key] === 'string').map(key => [key, row[key]]),
    );
    return (Object.keys(strings).length ? JSON.stringify(strings) : `${op.op} record`).slice(0, 100000);
  };
  return {
    module: op.module,
    op: op.op.slice(0, 100),
    id: op.id.slice(0, 4000),
    summary:
      `${op.after === null ? 'Removed' : op.before === null ? 'Added' : 'Updated'} ${op.module}.${op.op}`.slice(
        0,
        2000,
      ),
    before: display(op.before),
    after: display(op.after),
  };
}
export function pulseViews(
  db: () => DatabaseSync,
  ctx: ModuleContext,
  log: () => MindLog,
  sleep: () => ReturnType<typeof mindSleep>,
  presence: () => ReturnType<typeof wakingPresence>,
  exploration: () => ReturnType<typeof mindExploration>,
  drain: () => Promise<number> = async () => 0,
  reminders?: () => ReturnType<typeof mindReminders>,
) {
  const summary = (row: Record<string, unknown>): ChangesetSummary => ({
    id: String(row.id),
    kind: (row.kind ?? row.legacy_kind) as ChangesetSummary['kind'],
    summary: String(row.summary).slice(0, 2000),
    origin: row.origin as ChangesetSummary['origin'],
    createdAt: new Date(Number(row.created_at)).toISOString(),
    reverted: !!db().prepare('SELECT 1 FROM changesets WHERE reverts=? LIMIT 1').get(String(row.id)),
  });
  function operationPage(id: string, field: 'ops' | 'rejected', cursor?: string) {
    const position = mindPosition(cursor, [field, id]);
    if (position !== null && (!Number.isSafeInteger(position) || Number(position) < 0))
      throw new ModuleError('invalid_cursor');
    const rows = db()
      .prepare(
        `SELECT j.key,j.value FROM changesets c,json_each(c.${field}) j WHERE c.id=? AND j.key>? LIMIT 101`,
      )
      .all(id, (position as number | null) ?? -1);
    return {
      rows: rows.slice(0, 100).map(row => JSON.parse(String(row.value)) as Op | Rejection),
      next: rows.length > 100 ? mindCursor([field, id], Number(rows[99]!.key)) : null,
    };
  }
  const rejectionView = (rejection: Rejection) => ({
    op: operationView(rejection.op),
    reason: rejection.reason.slice(0, 2000),
  });
  const budget = () => {
    const row = db().prepare('SELECT * FROM exploration_settings WHERE id=1').get();
    return row
      ? { perRunTokens: Number(row.per_run_tokens), dailyTokens: Number(row.daily_tokens) }
      : { perRunTokens: 80000, dailyTokens: 300000 };
  };
  return {
    presence: async () => {
      const value = presence().read();
      return {
        text: value.text,
        composedAt: value.composedAt === null ? null : new Date(value.composedAt).toISOString(),
      };
    },
    presenceShown: async ({ composedAt }: { composedAt: string }) => {
      await presence().markShown(Date.parse(composedAt));
      return null;
    },
    changesets: async ({ cursor }: z.input<typeof pulse.methods.changesets.input>) => {
      const position = mindPosition(cursor, ['changesets']);
      if (position !== null && (!Number.isSafeInteger(position) || Number(position) < 1))
        throw new ModuleError('invalid_cursor');
      const rows = db()
        .prepare(
          'SELECT seq,id,kind,legacy_kind,summary,origin,created_at FROM changesets WHERE seq<? ORDER BY seq DESC LIMIT 101',
        )
        .all((position as number | null) ?? Number.MAX_SAFE_INTEGER);
      return {
        changesets: rows.slice(0, 100).map(summary),
        next: rows.length > 100 ? mindCursor(['changesets'], Number(rows[99]!.seq)) : null,
      };
    },
    changeset: async ({ id, opsCursor, rejectedCursor }: z.input<typeof pulse.methods.changeset.input>) => {
      const row = db()
        .prepare('SELECT id,kind,legacy_kind,summary,origin,created_at FROM changesets WHERE id=?')
        .get(id);
      if (!row) throw new ModuleError('unknown_changeset');
      const ops = operationPage(id, 'ops', opsCursor),
        rejected = operationPage(id, 'rejected', rejectedCursor);
      return {
        ...summary(row),
        ops: (ops.rows as Op[]).map(operationView),
        rejected: (rejected.rows as Rejection[]).map(rejectionView),
        nextOps: ops.next,
        nextRejected: rejected.next,
      };
    },
    revert: async ({ id }: { id: string }) => {
      const row = db().prepare('SELECT sleep_id FROM changesets WHERE id=?').get(id);
      if (!row) throw new ModuleError('unknown_changeset');
      let result: { changesetId: string; skipped: readonly Rejection[] };
      if (row.sleep_id !== null) {
        const reverted = await sleep().revert(String(row.sleep_id));
        const receipt = await log().commit({
          origin: 'owner',
          kind: 'revert_night',
          summary: `Reverted sleep ${row.sleep_id}`,
          ops: [],
          rejected: reverted.skipped,
        });
        result = { changesetId: receipt.changesetId, skipped: reverted.skipped };
      } else result = await log().revert(id);
      const skipped = operationPage(result.changesetId, 'rejected');
      return {
        changesetId: result.changesetId,
        skipped: (skipped.rows as Rejection[]).map(rejectionView),
        nextSkipped: skipped.next,
      };
    },
    sleep: async () => {
      const result = sleep().trigger();
      void drain().catch(error =>
        console.error('pulse manual sleep failed', error instanceof Error ? error.name : 'Error'),
      );
      return result;
    },
    explore: async ({ conversationId }: z.input<typeof pulse.methods.explore.input>) => {
      const result = exploration().resume(conversationId);
      void drain().catch(error =>
        console.error('pulse manual explore failed', error instanceof Error ? error.name : 'Error'),
      );
      return result;
    },
    status: async ({ cursor }: z.input<typeof pulse.methods.status.input>) => {
      const position = mindPosition(cursor, ['events']);
      if (
        position !== null &&
        (!Array.isArray(position) ||
          position.length !== 2 ||
          !Number.isSafeInteger(position[0]) ||
          typeof position[1] !== 'string')
      )
        throw new ModuleError('invalid_cursor');
      const [at, id] = (position ?? [Number.MAX_SAFE_INTEGER, '\uffff']) as [number, string];
      const rows = db()
        .prepare(
          "SELECT id,kind,detail,at FROM events WHERE (at,id)<(?,?) AND kind IN ('tamper','escape','mind_backoff','mind_recovered','compaction_degraded','forget_unreachable') ORDER BY at DESC,id DESC LIMIT 101",
        )
        .all(at, id);
      const asleep = !!db().prepare("SELECT 1 FROM sleeps WHERE state='sleeping' LIMIT 1").get(),
        exploring = exploration().isRunning();
      const last = db()
        .prepare("SELECT ended_at FROM sleeps WHERE state='completed' ORDER BY ended_at DESC LIMIT 1")
        .get();
      return {
        state: asleep ? ('sleeping' as const) : exploring ? ('exploring' as const) : ('awake' as const),
        lastSleepAt: last ? new Date(Number(last.ended_at)).toISOString() : null,
        events: rows
          .slice(0, 100)
          .map(row => ({
            id: String(row.id),
            kind: row.kind as
              | 'tamper'
              | 'escape'
              | 'mind_backoff'
              | 'mind_recovered'
              | 'compaction_degraded'
              | 'forget_unreachable',
            detail: visibilityDetail(String(row.detail)),
            at: new Date(Number(row.at)).toISOString(),
          })),
        nextEvents:
          rows.length > 100 ? mindCursor(['events'], [Number(rows[99]!.at), String(rows[99]!.id)]) : null,
      };
    },
    explorations: async ({ cursor }: z.input<typeof pulse.methods.explorations.input>) => {
      const position = mindPosition(cursor, ['explorations']);
      if (
        position !== null &&
        (!Array.isArray(position) ||
          position.length !== 2 ||
          !Number.isSafeInteger(position[0]) ||
          typeof position[1] !== 'string')
      )
        throw new ModuleError('invalid_cursor');
      const conversations = ctx.use('conversations');
      const activeConversation = exploration().activeConversationId();
      // Newest first; ties keep a fixed order by id so the cursor can stand between them.
      const rows = (await conversations.workspaces())
        .filter(entry => entry.origin === 'pulse')
        .map(entry => ({ ...entry, at: Date.parse(entry.createdAt) }))
        .sort(
          (a, b) =>
            b.at - a.at ||
            (a.conversationId < b.conversationId ? 1 : a.conversationId > b.conversationId ? -1 : 0),
        );
      const [at, id] = (position ?? [Number.MAX_SAFE_INTEGER, '\uffff']) as [number, string];
      const after = rows.filter(row => row.at < at || (row.at === at && row.conversationId < id)),
        page = after.slice(0, 100);
      return {
        explorations: page.map(row => {
          const live =
            conversations.isWorking(row.conversationId) || activeConversation === row.conversationId;
          const curiosity = db()
            .prepare('SELECT status FROM curiosities WHERE exploration=? ORDER BY updated_at DESC LIMIT 1')
            .get(row.conversationId);
          const status = live
            ? ('live' as const)
            : curiosity && ['open', 'exploring'].includes(String(curiosity.status))
              ? ('incomplete' as const)
              : ('done' as const);
          return { conversationId: row.conversationId, title: row.title, at: row.createdAt, live, status };
        }),
        next:
          after.length > 100 ? mindCursor(['explorations'], [page[99]!.at, page[99]!.conversationId]) : null,
      };
    },
    settings: async ({ budget: requested }: z.input<typeof pulse.methods.settings.input>) => {
      if (requested) {
        const before = db().prepare('SELECT * FROM exploration_settings WHERE id=1').get();
        const result = await log().commit({
          origin: 'owner',
          kind: 'exploration_budget',
          summary: 'Updated exploration budget',
          ops: [
            {
              module: 'pulse',
              op: 'exploration_settings',
              id: '[1]',
              before: (before ?? null) as MindValue,
              after: {
                id: 1,
                per_run_tokens: requested.perRunTokens,
                daily_tokens: requested.dailyTokens,
                updated_at: ctx.now(),
              },
            },
          ],
        });
        if (result.rejected.length) throw new ModuleError('mind_change_rejected');
      }
      return { budget: budget() };
    },
    reminders: async ({ includeClosed }: z.input<typeof pulse.methods.reminders.input>) => {
      return { reminders: reminders ? reminders().list(includeClosed ?? false) : [] };
    },
    reminderCreate: async (input: z.input<typeof pulse.methods.reminderCreate.input>) => {
      if (!reminders) throw new ModuleError('reminders_unavailable');
      const dueAt = Date.parse(input.dueAt);
      if (!Number.isFinite(dueAt)) throw new ModuleError('invalid_due_at');
      return reminders().create({
        title: input.title,
        body: input.body,
        dueAt,
        conversationId: input.conversationId ?? null,
        respectQuietHours: input.respectQuietHours ?? false,
      });
    },
    reminderCancel: async ({ id }: z.input<typeof pulse.methods.reminderCancel.input>) => {
      return { cancelled: reminders ? reminders().cancel(id) : false };
    },
    reminderDismiss: async ({ id }: z.input<typeof pulse.methods.reminderDismiss.input>) => {
      return { dismissed: reminders ? reminders().dismiss(id) : false };
    },
    quietHours: async ({ settings }: z.input<typeof pulse.methods.quietHours.input>) => {
      if (!reminders) throw new ModuleError('reminders_unavailable');
      return settings ? reminders().setQuietHours(settings) : reminders().getQuietHours();
    },
  };
}
