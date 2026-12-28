import { guardMemoryTextFields, safeRejectionDiagnostic } from '../../runtime/mind-secrets.js';
import { modelInput } from './model-input.js';
import { estimateTokens } from '../../runtime/mind-tokens.js';
import { z } from 'zod';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { MindValue, Op, Rejection } from '../../runtime/mind.js';
import type { SleepPhase } from './sleep.js';
import type { MindLog } from './log.js';
import { promptConstants } from './prompts.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
import { dropCuriosities } from './curiosities.js';
export const PRESENCE_INPUT_TOKEN_LIMIT = 8000;
export const PRESENCE_SCHEMA = `CREATE TABLE presence(id INTEGER PRIMARY KEY CHECK(id=1),text TEXT,source TEXT,composed_at INTEGER NOT NULL,shown_at INTEGER);
CREATE TABLE curiosities(id TEXT PRIMARY KEY,question TEXT NOT NULL,origin_conversation TEXT,origin_request TEXT,intensity REAL NOT NULL,status TEXT NOT NULL CHECK(status IN ('open','exploring','answered','dropped')),exploration TEXT,created_at INTEGER NOT NULL,updated_at INTEGER NOT NULL);`;
export const presenceTables = {
  presence: { keys: ['id'], columns: ['id', 'text', 'source', 'composed_at', 'shown_at'] },
  curiosities: {
    keys: ['id'],
    columns: [
      'id',
      'question',
      'origin_conversation',
      'origin_request',
      'intensity',
      'status',
      'exploration',
      'created_at',
      'updated_at',
    ],
  },
};
const outputSchema = z.strictObject({
  concerns: z.array(z.strictObject({ id: z.string(), status: z.enum(['resolved', 'dormant']) })).max(32),
  curiosity: z.string().nullable(),
  presence: z
    .strictObject({
      text: z
        .string()
        .trim()
        .min(1)
        .max(400)
        .refine(text => !/[\r\n]/.test(text)),
      source: z.strictObject({ kind: z.enum(['concern', 'insight', 'curiosity']), id: z.string() }),
    })
    .nullable(),
});
export function wakingPresence(db: () => DatabaseSync, ctx: ModuleContext, log: () => MindLog) {
  const current = () => db().prepare('SELECT * FROM presence WHERE id=1').get();
  const read = () => {
    const row = current();
    return {
      text: row && row.shown_at === null ? (row.text as string | null) : null,
      composedAt: row ? Number(row.composed_at) : null,
    };
  };
  const phase: SleepPhase = {
    phase: 4,
    async plan({ now, signal }) {
      const concerns = ctx.has('emotion')
        ? ctx
            .use('emotion')
            .concerns()
            .filter(row => row.status === 'open' || row.status === 'surfaced')
            .slice(0, 32)
        : [];
      const curiosities = db()
        .prepare(
          "SELECT id,question,intensity FROM curiosities WHERE status='open' ORDER BY intensity DESC,created_at,id LIMIT 16",
        )
        .all();
      const insights: { id: string; content: string }[] = [];
      const serialize = () => modelInput({ concerns, curiosities, insights }, now);
      while (estimateTokens(promptConstants.waking! + serialize()) + 1000 > PRESENCE_INPUT_TOKEN_LIMIT) {
        if (curiosities.length) curiosities.pop();
        else if (concerns.length) concerns.pop();
        else if (insights.length) insights.pop();
        else throw new Error('presence_prompt_exceeds_budget');
      }
      const ops: Op[] = [],
        rejected: Rejection[] = [];
      const reject = (value: unknown, reason: string) =>
        rejected.push({
          op: {
            module: 'pulse',
            op: 'presence',
            id: 'output',
            before: null,
            after: safeRejectionDiagnostic(value),
          },
          reason,
        });
      let text: string | null = null,
        source: string | null = null,
        selected: string | null = null;
      if (concerns.length || curiosities.length || insights.length) {
        const reply = await completeMind(ctx, {
          slot: 'mind',
          system: promptConstants.waking!,
          input: serialize(),
          timeoutMs: MIND_TIMEOUT_MS,
          signal,
        });
        signal.throwIfAborted();
        if (typeof reply !== 'string')
          return {
            ops: [
              ...dropCuriosities(db(), ctx.now(), null),
              {
                module: 'pulse',
                op: 'presence',
                id: '[1]',
                before: (current() ?? null) as MindValue,
                after: { id: 1, text: null, source: null, composed_at: ctx.now(), shown_at: null },
              },
            ],
            rejected: [reply],
            data: { curiosity: null },
          };
        let raw: unknown;
        try {
          raw = JSON.parse(reply);
        } catch {
          raw = null;
        }
        const parsed = outputSchema.safeParse(raw);
        if (!parsed.success) reject(raw, 'invalid_waking_output');
        else {
          const changed = new Set<string>();
          for (const change of parsed.data.concerns) {
            if (changed.has(change.id) || !concerns.some(row => row.id === change.id)) {
              reject(change, 'unknown_or_duplicate_concern');
              continue;
            }
            try {
              ops.push(ctx.use('emotion').concern(change, ctx.now()));
              changed.add(change.id);
            } catch {
              reject(change, 'invalid_current_concern');
            }
          }
          if (parsed.data.curiosity !== null) {
            if (
              curiosities.some(row => row.id === parsed.data.curiosity) &&
              db()
                .prepare("SELECT 1 FROM curiosities WHERE id=? AND status='open'")
                .get(parsed.data.curiosity)
            )
              selected = parsed.data.curiosity;
            else reject(parsed.data.curiosity, 'unknown_curiosity');
          }
          const proposal = parsed.data.presence;
          if (proposal) {
            const ref = proposal.source;
            const worthy =
              ref.kind === 'insight' ? false
                : ref.kind === 'curiosity'
                  ? selected === ref.id &&
                    !!db()
                      .prepare("SELECT 1 FROM curiosities WHERE id=? AND status='open' AND intensity>=0.6")
                      .get(ref.id)
                  : ctx.has('emotion') &&
                    ctx
                      .use('emotion')
                      .concerns()
                      .some(
                        row =>
                          row.id === ref.id &&
                          ['open', 'surfaced'].includes(row.status) &&
                          (row.intensity >= 0.6 || (row.horizonAt !== null && row.horizonAt <= ctx.now())) &&
                          !changed.has(ref.id),
                      );
            if (worthy) {
              const guarded = guardMemoryTextFields({ prose: { text: proposal.text } });
              if (guarded.blocked) {
                reject(proposal, 'secret_or_pii_blocked');
              } else {
                text = guarded.prose.text ?? proposal.text;
                source = JSON.stringify(ref);
              }
            } else reject(proposal, 'presence_requires_worthy_source');
          }
        }
      }
      ops.push(...dropCuriosities(db(), ctx.now(), selected));
      ops.push({
        module: 'pulse',
        op: 'presence',
        id: '[1]',
        before: (current() ?? null) as MindValue,
        after: { id: 1, text, source, composed_at: ctx.now(), shown_at: null },
      });
      return { ops, rejected, data: { curiosity: selected } };
    },
  };
  return {
    phase,
    read,
    notify() {
      const value = read();
      if (value.text === null || value.composedAt === null) {
        ctx.emit('presence', {
          text: null,
          composedAt: value.composedAt === null ? null : new Date(value.composedAt).toISOString(),
        });
        return;
      }
      let emitText = value.text;
      let ledgerId: string | null = null;
      if (ctx.has('proactivity')) {
        const result = ctx.use('proactivity').submit({
          dedupKey: `presence:${value.composedAt}`,
          sourceKind: 'presence',
          sourceId: String(value.composedAt),
          topic: 'presence',
          urgency: 'normal',
          title: 'Wivyn',
          body: value.text,
        });
        if (
          (result.decision !== 'pending' && result.decision !== 'delivered') ||
          !result.approvedChannels.includes('desktop')
        ) {
          return;
        }
        emitText = result.sanitizedBody;
        ledgerId = result.ledgerId;
      }
      try {
        ctx.emit('presence', {
          text: emitText,
          composedAt: new Date(value.composedAt).toISOString(),
        });
        if (ledgerId && ctx.has('proactivity')) {
          ctx.use('proactivity').confirmDesktopDelivery(ledgerId, true);
        }
      } catch (error) {
        if (ledgerId && ctx.has('proactivity')) {
          ctx.use('proactivity').confirmDesktopDelivery(ledgerId, false);
        }
        throw error;
      }
    },
    async markShown(composedAt: number) {
      const row = current();
      if (!row || row.composed_at !== composedAt || row.shown_at !== null || !row.text) return;
      await log().commit({
        origin: 'owner',
        kind: 'view_presence',
        summary: 'Viewed waking presence',
        ops: [
          {
            module: 'pulse',
            op: 'presence',
            id: '[1]',
            before: row as MindValue,
            after: { ...row, shown_at: ctx.now() } as MindValue,
          },
        ],
      });
    },
  };
}
