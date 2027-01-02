import { randomUUID } from 'node:crypto';
import type { Reminder, ReminderStatus } from '@wivyn/protocol';
import type { DatabaseSync } from 'node:sqlite';
import { defineTool, Type, type ModuleContext, type ModuleTool } from '../../runtime/module.js';

export const REMINDERS_SCHEMA = `
CREATE TABLE IF NOT EXISTS reminders(
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  body TEXT NOT NULL,
  due_at INTEGER NOT NULL,
  conversation_id TEXT,
  status TEXT NOT NULL CHECK(status IN ('pending','fired','dismissed','cancelled')),
  respect_quiet_hours INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  fired_at INTEGER,
  tool_key TEXT
);
CREATE INDEX IF NOT EXISTS reminders_due ON reminders(status, due_at);
CREATE UNIQUE INDEX IF NOT EXISTS reminders_tool_key ON reminders(tool_key) WHERE tool_key IS NOT NULL;
`;

type ReminderRow = {
  id: string;
  title: string;
  body: string;
  due_at: number;
  conversation_id: string | null;
  status: string;
  respect_quiet_hours: number;
  created_at: number;
  fired_at: number | null;
};

function toReminder(row: ReminderRow): Reminder {
  return {
    id: String(row.id),
    title: String(row.title),
    body: String(row.body),
    dueAt: new Date(Number(row.due_at)).toISOString(),
    conversationId:
      row.conversation_id === null ? null : (String(row.conversation_id) as Reminder['conversationId']),
    status: row.status as ReminderStatus,
    respectQuietHours: Number(row.respect_quiet_hours) !== 0,
    createdAt: new Date(Number(row.created_at)).toISOString(),
    firedAt: row.fired_at === null ? null : new Date(Number(row.fired_at)).toISOString(),
  };
}

export function mindReminders(database: () => DatabaseSync, ctx: ModuleContext) {
  function list(includeClosed = false): Reminder[] {
    const sql = includeClosed
      ? `SELECT id, title, body, due_at, conversation_id, status, respect_quiet_hours, created_at, fired_at
         FROM reminders
         ORDER BY CASE status WHEN 'fired' THEN 0 WHEN 'pending' THEN 1 ELSE 2 END, due_at ASC, created_at DESC
         LIMIT 200`
      : `SELECT id, title, body, due_at, conversation_id, status, respect_quiet_hours, created_at, fired_at
         FROM reminders
         WHERE status IN ('pending', 'fired')
         ORDER BY CASE status WHEN 'fired' THEN 0 ELSE 1 END, due_at ASC, created_at DESC
         LIMIT 200`;
    return (database().prepare(sql).all() as ReminderRow[]).map(toReminder);
  }

  function create(input: {
    title: string;
    body?: string | undefined;
    dueAt: number;
    conversationId?: string | null | undefined;
    respectQuietHours?: boolean | undefined;
    toolKey?: string | undefined;
  }): Reminder {
    const db = database();
    if (input.toolKey) {
      const existing = db
        .prepare(
          'SELECT id, title, body, due_at, conversation_id, status, respect_quiet_hours, created_at, fired_at FROM reminders WHERE tool_key=?',
        )
        .get(input.toolKey) as ReminderRow | undefined;
      if (existing) return toReminder(existing);
    }
    const id = randomUUID();
    const now = ctx.now();
    const title = input.title.trim().slice(0, 200);
    const body = (input.body ?? '').trim().slice(0, 1000);
    const dueAt = Math.round(input.dueAt);
    const conversationId = input.conversationId ?? null;
    const respectQuietHours = input.respectQuietHours ? 1 : 0;
    db.prepare(
      `INSERT INTO reminders(id, title, body, due_at, conversation_id, status, respect_quiet_hours, created_at, fired_at, tool_key)
       VALUES(?, ?, ?, ?, ?, 'pending', ?, ?, NULL, ?)`,
    ).run(id, title, body, dueAt, conversationId, respectQuietHours, now, input.toolKey ?? null);
    ctx.emit('changed', {});
    return toReminder({
      id,
      title,
      body,
      due_at: dueAt,
      conversation_id: conversationId,
      status: 'pending',
      respect_quiet_hours: respectQuietHours,
      created_at: now,
      fired_at: null,
    });
  }

  function cancel(id: string): boolean {
    const result = database()
      .prepare("UPDATE reminders SET status='cancelled' WHERE id=? AND status='pending'")
      .run(id);
    if (Number(result.changes) > 0) {
      ctx.emit('changed', {});
      return true;
    }
    return false;
  }

  function dismiss(id: string): boolean {
    const result = database()
      .prepare("UPDATE reminders SET status='dismissed' WHERE id=? AND status='fired'")
      .run(id);
    if (Number(result.changes) > 0) {
      ctx.emit('changed', {});
      return true;
    }
    return false;
  }

  function scan(): number {
    const db = database();
    const now = ctx.now();
    const due = db
      .prepare(
        `SELECT id, title, body, due_at, conversation_id, status, respect_quiet_hours, created_at, fired_at
         FROM reminders
         WHERE status='pending' AND due_at<=?
         ORDER BY due_at ASC`,
      )
      .all(now) as ReminderRow[];
    if (due.length === 0) return 0;
    let firedCount = 0;
    for (const row of due) {
      const respectQuiet = Number(row.respect_quiet_hours) !== 0;
      let shouldEmitDesktop = true;
      let emitTitle = String(row.title);
      let emitBody = String(row.body);
      let ledgerId: string | null = null;
      if (ctx.has('proactivity')) {
        const result = ctx.use('proactivity').submit({
          dedupKey: `reminder:${row.id}`,
          sourceKind: 'reminder',
          sourceId: String(row.id),
          topic: 'reminders',
          urgency: respectQuiet ? 'normal' : 'urgent',
          deferInsteadOfDigestOnQuiet: respectQuiet,
          title: String(row.title),
          body: String(row.body),
          conversationId: row.conversation_id === null ? null : String(row.conversation_id),
        });
        if (result.decision === 'deferred_quiet') continue;
        emitTitle = result.sanitizedTitle;
        emitBody = result.sanitizedBody;
        ledgerId = result.ledgerId;
        shouldEmitDesktop =
          (result.decision === 'pending' || result.decision === 'delivered') &&
          result.approvedChannels.includes('desktop');
      }
      const updated = db
        .prepare("UPDATE reminders SET status='fired', fired_at=? WHERE id=? AND status='pending'")
        .run(now, row.id);
      if (Number(updated.changes) === 0) continue;
      firedCount += 1;
      if (shouldEmitDesktop) {
        const reminder = toReminder({
          ...row,
          title: emitTitle,
          body: emitBody,
          status: 'fired',
          fired_at: now,
        });
        try {
          ctx.emit('reminder', reminder);
          if (ledgerId && ctx.has('proactivity')) {
            ctx.use('proactivity').confirmDesktopDelivery(ledgerId, true);
          }
        } catch (error) {
          if (ledgerId && ctx.has('proactivity')) {
            ctx.use('proactivity').confirmDesktopDelivery(ledgerId, false);
          }
          throw error;
        }
      }
    }
    if (firedCount > 0) ctx.emit('changed', {});
    return firedCount;
  }

  return {
    replay(id: string, allowed: () => boolean): 'delivered' | 'obsolete' | 'retry' {
      const row = database().prepare('SELECT * FROM reminders WHERE id=?').get(id) as ReminderRow | undefined;
      if (!row || row.status === 'dismissed' || row.status === 'cancelled') return 'obsolete';
      if (row.status !== 'fired' || !allowed()) return 'retry';
      const gate = ctx.use('proactivity');
      ctx.emit('reminder', toReminder({...row, title: gate.sanitizeText(row.title), body: gate.sanitizeText(row.body)}));
      return 'delivered';
    },
    list,
    create,
    cancel,
    dismiss,
    scan,
  };
}

export function reminderTools(
  reminders: () => ReturnType<typeof mindReminders>,
  ctx: ModuleContext,
): ModuleTool[] {
  const setTool: ModuleTool = {
    ...defineTool({
      name: 'reminder_set',
      description:
        'Schedule a local reminder that notifies the owner at a future time (or after a delay in minutes) and lights up Wivyn in the menu bar. Provide either dueAt (ISO-8601 timestamp with timezone) or delayMinutes.',
      replay: 'safe',
      parameters: Type.Object({
        title: Type.String({
          minLength: 1,
          maxLength: 200,
          description: 'Short reminder title shown in the notification.',
        }),
        body: Type.Optional(Type.String({ maxLength: 1000, description: 'Optional extra note or context.' })),
        dueAt: Type.Optional(
          Type.String({ description: 'ISO-8601 datetime when the reminder should fire.' }),
        ),
        delayMinutes: Type.Optional(
          Type.Number({
            exclusiveMinimum: 0,
            maximum: 525_600,
            description: 'Minutes from now until the reminder fires.',
          }),
        ),
        respectQuietHours: Type.Optional(
          Type.Boolean({
            description:
              'If true, hold the reminder during quiet hours until quiet hours end. Defaults to false for explicit owner reminders.',
          }),
        ),
        attachToConversation: Type.Optional(
          Type.Boolean({
            description:
              'Link the reminder to this conversation so clicking it jumps back here. Defaults to true.',
          }),
        ),
      }),
      async execute(input, api) {
        const conversations = ctx.use('conversations');
        const prov =
          typeof conversations.provenanceOf === 'function'
            ? await conversations.provenanceOf(api.conversationId, api.taskId)
            : undefined;
        if (!prov || prov.provenance !== 'owner' || !prov.rootRequestId || prov.childConversationId) {
          throw new Error('root_owner_turn_required');
        }
        const active = prov;
        let dueAtMs: number;
        if (input.dueAt) {
          dueAtMs = Date.parse(input.dueAt);
          if (!Number.isFinite(dueAtMs)) throw new Error('invalid_due_at');
        } else if (
          typeof input.delayMinutes === 'number' &&
          Number.isFinite(input.delayMinutes) &&
          input.delayMinutes > 0
        ) {
          dueAtMs = ctx.now() + Math.round(input.delayMinutes * 60_000);
        } else {
          throw new Error('due_at_or_delay_required');
        }
        const created = reminders().create({
          title: input.title,
          body: input.body,
          dueAt: dueAtMs,
          conversationId: input.attachToConversation === false ? null : active.rootConversationId,
          respectQuietHours: input.respectQuietHours ?? false,
          toolKey: `reminder_set:${api.taskId}:${api.callId}`,
        });
        return { output: [{ type: 'text', text: JSON.stringify(created) }] };
      },
    }),
    effect: 'none',
  };

  const listTool: ModuleTool = {
    ...defineTool({
      name: 'reminder_list',
      description: 'List active (pending and fired) reminders, or all reminders when includeClosed is true.',
      replay: 'safe',
      parameters: Type.Object({
        includeClosed: Type.Optional(Type.Boolean()),
      }),
      async execute(input) {
        const items = reminders().list(input.includeClosed ?? false);
        return { output: [{ type: 'text', text: JSON.stringify({ reminders: items }) }] };
      },
    }),
    effect: 'none',
  };

  const cancelTool: ModuleTool = {
    ...defineTool({
      name: 'reminder_cancel',
      description: 'Cancel a pending reminder by its ID.',
      replay: 'safe',
      parameters: Type.Object({
        id: Type.String({ minLength: 1, maxLength: 200 }),
      }),
      async execute(input, api) {
        const conversations = ctx.use('conversations');
        const prov =
          typeof conversations.provenanceOf === 'function'
            ? await conversations.provenanceOf(api.conversationId, api.taskId)
            : undefined;
        if (!prov || prov.provenance !== 'owner' || !prov.rootRequestId || prov.childConversationId) {
          throw new Error('root_owner_turn_required');
        }
        const cancelled = reminders().cancel(input.id);
        return { output: [{ type: 'text', text: JSON.stringify({ id: input.id, cancelled }) }] };
      },
    }),
    effect: 'none',
  };

  return [setTool, listTool, cancelTool].map(tool => ({
    ...tool,
    deferred: true as const,
  }));
}
