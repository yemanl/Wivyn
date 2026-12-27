import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { Message } from '@earendil-works/pi-ai';
import { ModuleError } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import type { MindValue, Op } from '../../runtime/mind.js';
import { canonical } from '../../runtime/mind-store.js';
import type { ForgetTarget } from '../memory/types.js';
import type { MindLog } from './log.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import { escapeXml } from '../../runtime/xml.js';
export const FORGET_SCHEMA = `CREATE TABLE context_edits(
 id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, request_id TEXT NOT NULL,
 entry_id INTEGER, messages TEXT NOT NULL, state TEXT NOT NULL CHECK(state IN ('pending','applied','unreachable')), created_at INTEGER NOT NULL
);`;
export const forgetTables = {
  context_edits: {
    digest: false as const,
    keys: ['id'],
    columns: ['id', 'conversation_id', 'request_id', 'entry_id', 'messages', 'state', 'created_at'],
  },
  injections: {
    digest: false as const,
    keys: ['conversation_id', 'request_id'],
    columns: [
      'conversation_id',
      'request_id',
      'node_ids',
      'tokens',
      'mood',
      'created_at',
      'epoch',
      'mood_written',
      'content',
      'window_versions',
    ],
  },
};
export function removeNodes(content: string, ids: ReadonlySet<string>): string {
  return content.replace(/<(m|tip) id="([^"]*)"[^>]*>[\s\S]*?<\/\1>/g, (match, _tag, id: string) =>
    [...ids].some(node => escapeXml(node) === id) ? '' : match,
  );
}
export function mindForgetting(db: DatabaseSync, ctx: ModuleContext, log: MindLog) {
  function event(id: string, conversationId: string, requestId: string) {
    db.prepare('INSERT OR IGNORE INTO events VALUES (?,?,?,?)').run(
      id,
      'forget_unreachable',
      canonical({ conversationId, requestId, reason: 'outside_active_context' }),
      ctx.now(),
    );
  }
  async function recover(options?: { wait?: boolean }) {
    if (!ctx.has('conversations')) return;
    const pending = db.prepare("SELECT * FROM context_edits WHERE state='pending' ORDER BY rowid").all();
    if (pending.length === 0) return;
    if (options?.wait) {
      if (!(await ctx.use('conversations').waitForPreResume())) return;
    } else if (!(await ctx.use('conversations').ensurePreResume())) {
      throw new ModuleError('runtime_unavailable');
    }
    for (const row of pending) {
      const native = await ctx.use('conversations').resolve(String(row.conversation_id));
      const view = await native.context(context);
      if (!view.entries.some(entry => entry.id === row.entry_id)) {
        db.prepare("UPDATE context_edits SET state='unreachable' WHERE id=?").run(String(row.id));
        event(String(row.id), String(row.conversation_id), String(row.request_id));
        continue;
      }
      const submission = await native.submit(
        {
          type: 'write',
          entry: {
            kind: 'wivyn.forget',
            edits: [
              {
                target: Number(row.entry_id) as never,
                action: 'replace',
                messages: JSON.parse(String(row.messages)) as Message[],
              },
            ],
          },
        },
        context,
      );
      await submission.wait(context);
      const after = await native.context(context);
      const active = after.entries.some(entry => entry.id === row.entry_id);
      db.prepare('UPDATE context_edits SET state=? WHERE id=?').run(
        active ? 'applied' : 'unreachable',
        String(row.id),
      );
      if (!active) event(String(row.id), String(row.conversation_id), String(row.request_id));
    }
  }
  async function forgetUnlocked(
    target: ForgetTarget,
    extra: readonly Op[] = [],
    origin: 'owner' | 'rewind' = 'owner',
  ) {
    if (ctx.has('conversations') && !(await ctx.use('conversations').ensurePreResume())) {
      throw new ModuleError('runtime_unavailable');
    }
    await recover();
    const memory = ctx.use('memory');
    for (;;) {
      const initial = memory.forgetting(target, ctx.now());
      const ids = new Set(initial.nodeIds);
      const edits: Op[] = [];
      for (const row of db.prepare('SELECT * FROM injections ORDER BY rowid').all()) {
        const nodes = JSON.parse(String(row.node_ids)) as string[];
        if (!nodes.some(id => ids.has(id))) continue;
        const conversationId = String(row.conversation_id),
          requestId = String(row.request_id);
        const native = await ctx.use('conversations').resolve(conversationId);
        const entryId = await ctx.use('conversations').requestEntry(conversationId, requestId);
        const entry = (await native.context(context)).entries.find(entry => entry.id === entryId);
        const content = removeNodes(String(row.content), ids);
        const messages = (entry?.model ?? []).map(message =>
          message.role === 'user' && Array.isArray(message.content)
            ? {
                ...message,
                content: message.content.map((block, index) =>
                  index > 0 && block.type === 'text' && block.text.startsWith('<inner>')
                    ? { ...block, text: content }
                    : block,
                ),
              }
            : message,
        );
        edits.push({
          module: 'pulse',
          op: 'context_edits',
          id: JSON.stringify([randomUUID()]),
          before: null,
          after: null,
        });
        const op = edits.at(-1)!;
        op.after = {
          id: JSON.parse(op.id)[0],
          conversation_id: conversationId,
          request_id: requestId,
          entry_id: entryId ?? null,
          messages: JSON.stringify(messages),
          state: entry ? 'pending' : 'unreachable',
          created_at: ctx.now(),
        };
        edits.push({
          module: 'pulse',
          op: 'injections',
          id: JSON.stringify([conversationId, requestId]),
          before: row as MindValue,
          after: {
            ...row,
            node_ids: JSON.stringify(nodes.filter(id => !ids.has(id))),
            content,
            tokens: estimateTokens(content),
          } as MindValue,
        });
      }
      const prepared = memory.forgetting(target, ctx.now());
      // Planning reads contexts asynchronously; new evidence siblings must join both deletion and context plans.
      if (prepared.nodeIds.length !== ids.size || prepared.nodeIds.some(id => !ids.has(id))) continue;
      const result = await log.commit({
        origin,
        kind: 'forget',
        summary: 'Forgot memory behind evidence barriers',
        ops: [
          ...extra,
          ...prepared.ops,
          ...(ctx.has('self')
            ? ctx.use('self').forgetEpisodes(
                prepared.nodeIds,
                memory.episodeBasis(
                  ctx
                    .use('self')
                    .reviewState()
                    .basisIds.filter(id => !prepared.nodeIds.includes(id)),
                ),
                ctx.now(),
              )
            : []),
          ...edits,
        ],
      });
      for (const op of edits.filter(op => op.op === 'context_edits')) {
        const row = op.after as Record<string, MindValue>;
        if (row.state === 'unreachable')
          event(String(row.id), String(row.conversation_id), String(row.request_id));
      }
      await recover();
      return { ...result, nodeIds: prepared.nodeIds };
    }
  }
  const forget = (target: ForgetTarget) =>
    ctx.use('conversations').withMutationLock(() => forgetUnlocked(target));
  return { forget, forgetUnlocked, recover };
}
