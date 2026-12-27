import type { DatabaseSync } from 'node:sqlite';
import { defineTool, Type, type ModuleContext, type ModuleTool } from '../../runtime/module.js';
import type { MindValue, Op, Rejection } from '../../runtime/mind.js';
import { guardMemoryTextFields, REDACTED_PII_MESSAGE, scanTypedWriteSecrets } from '../../runtime/mind-secrets.js';
import type { VerifiedTurnProvenance } from '../memory/typed.js';
import type { MindLog } from './log.js';
import { promptConstants } from './prompts.js';

export const TOOL_INDEX_SCHEMA = `CREATE INDEX changesets_tool_key ON changesets(summary) WHERE origin='tool';`;
export const TOOL_RECEIPTS_SCHEMA = `CREATE TABLE IF NOT EXISTS tool_receipts(summary TEXT PRIMARY KEY, result TEXT NOT NULL, created_at INTEGER NOT NULL);`;

const typedMemoryTypeSchema = Type.Unsafe<'world' | 'user_profile' | 'behavior' | 'workstream'>({
  type: 'string',
  enum: ['world', 'user_profile', 'behavior', 'workstream'],
});

const worldEntityKindSchema = Type.Unsafe<'person' | 'place' | 'organization'>({
  type: 'string',
  enum: ['person', 'place', 'organization'],
});

const workstreamLifecycleSchema = Type.Unsafe<'active' | 'paused' | 'completed' | 'archived'>({
  type: 'string',
  enum: ['active', 'paused', 'completed', 'archived'],
});

async function resolveToolProvenance(
  ctx: ModuleContext,
  conversationId: import('../../runtime/module.js').ConversationId,
  taskId: number,
): Promise<{
  provenance: VerifiedTurnProvenance;
  turn?: { conversationId: string; requestId: string };
} | null> {
  if (!ctx.has('conversations')) return null;
  const conversations = ctx.use('conversations');
  const active = await conversations.activeTurnOf(conversationId, { taskId });
  if (!active) return null;
  if (active.childConversationId) {
    return { provenance: 'delegation' };
  }
  if (!active.rootRequestId || !active.origin) return null;
  return {
    provenance: active.origin,
    turn: { conversationId: active.rootConversationId, requestId: active.rootRequestId },
  };
}

function readToolReceipt(db: DatabaseSync, summary: string): string | null {
  try {
    const row = db.prepare('SELECT result FROM tool_receipts WHERE summary=?').get(summary);
    return row ? String(row.result) : null;
  } catch {
    return null;
  }
}

function saveToolReceipt(db: DatabaseSync, summary: string, payload: string, now: number): void {
  const hasReceiptsTable = Boolean(
    db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='tool_receipts'").get(),
  );
  if (!hasReceiptsTable) return;
  // Do not suppress persistence failures when tool_receipts exists (#22).
  db.prepare('INSERT OR REPLACE INTO tool_receipts(summary, result, created_at) VALUES (?,?,?)').run(
    summary,
    payload,
    now,
  );
}

function reconstructActiveFactsBeforeSeq(
  db: DatabaseSync,
  beforeSeq: number,
  recordPath: string,
): { id: string; fact: string; normalizedFact: string; tokens: string[]; factDate: string }[] {
  const byId = new Map<string, Record<string, MindValue>>();
  const rows = db
    .prepare('SELECT ops FROM changesets WHERE seq < ? ORDER BY seq ASC')
    .all(beforeSeq) as { ops: string }[];
  for (const row of rows) {
    let ops: Op[];
    try {
      ops = JSON.parse(row.ops) as Op[];
    } catch {
      continue;
    }
    for (const op of ops) {
      if (op.module !== 'memory' || op.op !== 'memory_facts') continue;
      if (op.after === null) {
        const prev = op.before as Record<string, MindValue> | null;
        const id = typeof prev?.id === 'string' ? prev.id : undefined;
        if (id) byId.delete(id);
      } else if (typeof op.after === 'object' && !Array.isArray(op.after)) {
        const rec = op.after as Record<string, MindValue>;
        const id = typeof rec.id === 'string' ? rec.id : undefined;
        if (!id) continue;
        if (String(rec.record_path) === recordPath && String(rec.status) === 'active') {
          byId.set(id, rec);
        } else {
          byId.delete(id);
        }
      }
    }
  }
  return [...byId.values()]
    .sort((a, b) => Number(b.valid_from ?? 0) - Number(a.valid_from ?? 0) || String(a.id).localeCompare(String(b.id)))
    .map(r => {
      let tokens: string[] = [];
      try {
        const parsed = JSON.parse(String(r.tokens_json ?? '[]'));
        if (Array.isArray(parsed)) tokens = parsed.map(String);
      } catch {
        tokens = [];
      }
      return {
        id: String(r.id),
        fact: String(r.fact ?? ''),
        normalizedFact: String(r.normalized_fact ?? ''),
        tokens,
        factDate: String(r.fact_date ?? ''),
      };
    });
}

function reconstructWriteReplay(
  db: DatabaseSync,
  prior: Record<string, unknown>,
  input: { fact: string; meta?: { name?: string; aliases?: readonly string[]; goal?: string; quote?: string; scope?: string } | undefined },
  normalizeTypedFact: (fact: string) => string,
  findConflictHint?: (
    recordPath: string,
    factId: string,
    fact: string,
    normalizedFact: string,
    historicalActiveFacts?: readonly {
      id: string;
      fact: string;
      normalizedFact: string;
      tokens: readonly string[];
      factDate: string;
    }[],
  ) => { existingFactId: string; existingFact: string; factDate: string } | undefined,
): Record<string, unknown> {
  const priorRejected = JSON.parse(String(prior.rejected ?? '[]')) as Rejection[];
  if (priorRejected.length > 0) {
    return {
      changesetId: prior.id,
      action: 'rejected',
      reason: priorRejected[0]!.reason,
    };
  }
  const priorOps = JSON.parse(String(prior.ops ?? '[]')) as Op[];
  const insertedFact = priorOps.find(
    op =>
      op.op === 'memory_facts' &&
      op.before === null &&
      op.after !== null &&
      (op.after as Record<string, MindValue>).status === 'active',
  );
  const supersededFact = priorOps.find(
    op =>
      op.op === 'memory_facts' &&
      op.before !== null &&
      op.after !== null &&
      (op.after as Record<string, MindValue>).status === 'superseded',
  );
  const updatedActiveFact = priorOps.find(
    op =>
      op.op === 'memory_facts' &&
      op.before !== null &&
      op.after !== null &&
      (op.after as Record<string, MindValue>).status === 'active',
  );

  const primary = (insertedFact?.after ?? updatedActiveFact?.after) as Record<string, MindValue> | undefined;
  if (!primary) {
    return {
      changesetId: prior.id,
      action: 'rejected',
      reason: 'empty_changeset',
    };
  }

  const scannedInput = scanTypedWriteSecrets({ fact: input.fact, meta: input.meta });
  const sanitizedInputFact = scannedInput.verdict === 'redact' ? scannedInput.fact : input.fact;
  let action: 'written' | 'dedup_exact' | 'dedup_near_merged' | 'dedup_near_refined';
  if (insertedFact && supersededFact) {
    action = 'dedup_near_refined';
  } else if (insertedFact) {
    action = 'written';
  } else {
    const normInput = normalizeTypedFact(sanitizedInputFact);
    action = String(primary.normalized_fact ?? '') === normInput ? 'dedup_exact' : 'dedup_near_merged';
  }
  const storedFact = String(primary.fact ?? '');
  // Determine redaction strictly from the incoming payload (never fabricate `redacted: true` just because
  // an existing canonical fact merged into already contained "saved elsewhere" #26).
  const redacted = scannedInput.verdict === 'redact';

  const conflictHint =
    action === 'written' && findConflictHint
      ? findConflictHint(
          String(primary.record_path),
          String(primary.id),
          storedFact,
          String(primary.normalized_fact ?? normalizeTypedFact(storedFact)),
          typeof prior.seq === 'number'
            ? reconstructActiveFactsBeforeSeq(db, prior.seq, String(primary.record_path))
            : undefined,
        )
      : undefined;

  return {
    changesetId: prior.id,
    action,
    recordPath: String(primary.record_path),
    factId: String(primary.id),
    ...(supersededFact?.after
      ? { supersededFactId: String((supersededFact.after as Record<string, MindValue>).id) }
      : {}),
    ...(conflictHint ? { conflictHint } : {}),
    ...(redacted ? { redacted: true, message: REDACTED_PII_MESSAGE } : {}),
  };
}

function reconstructForgetReplay(prior: Record<string, unknown>): Record<string, unknown> {
  const priorRejected = JSON.parse(String(prior.rejected ?? '[]')) as Rejection[];
  if (priorRejected.length > 0) {
    return {
      changesetId: prior.id,
      status: 'rejected',
      reason: priorRejected[0]!.reason,
    };
  }
  const priorOps = JSON.parse(String(prior.ops ?? '[]')) as Op[];
  const factOp = priorOps.find(
    op =>
      op.op === 'memory_facts' &&
      op.after !== null &&
      (op.after as Record<string, MindValue>).status === 'forgotten',
  );
  if (!factOp?.after) {
    return {
      changesetId: prior.id,
      status: 'rejected',
      reason: 'empty_changeset',
    };
  }
  const after = factOp.after as Record<string, MindValue>;
  return {
    changesetId: prior.id,
    status: 'forgotten',
    recordPath: String(after.record_path),
    factId: String(after.id),
    validFrom: new Date(Number(after.valid_from)).toISOString(),
    validUntil: after.valid_until !== null ? new Date(Number(after.valid_until)).toISOString() : null,
  };
}

export function memoryTools(
  database: () => DatabaseSync,
  ctx: ModuleContext,
  log: () => MindLog,
): ModuleTool[] {
  const memoryWriteTool: ModuleTool = {
    ...defineTool({
      name: 'memory_write',
      description: promptConstants.memoryWrite!,
      replay: 'safe',
      parameters: Type.Object({
        type: typedMemoryTypeSchema,
        fact: Type.String({ minLength: 1, maxLength: 1000 }),
        meta: Type.Optional(
          Type.Object({
            path: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
            kind: Type.Optional(worldEntityKindSchema),
            name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
            aliases: Type.Optional(Type.Array(Type.String({ minLength: 1, maxLength: 200 }), { maxItems: 16 })),
            goal: Type.Optional(Type.String({ maxLength: 500 })),
            lifecycleStatus: Type.Optional(workstreamLifecycleSchema),
            date: Type.Optional(Type.String({ minLength: 1, maxLength: 32 })),
            scope: Type.Optional(Type.String({ maxLength: 4096 })),
            quote: Type.Optional(Type.String({ maxLength: 4000 })),
          }),
        ),
      }),
      async execute(input, api, context) {
        if (!ctx.has('memory')) throw new Error('memory_unavailable');
        const db = database();
        const resolved = await resolveToolProvenance(ctx, api.conversationId, api.taskId);
        if (!resolved) {
          return {
            output: [{ type: 'text', text: JSON.stringify({ changesetId: null, action: 'rejected', reason: 'root_turn_required' }) }],
          };
        }
        context.abortSignal?.throwIfAborted();

        const summary = `memory_write ${api.taskId}:${api.callId}`;
        const cachedReceipt = readToolReceipt(db, summary);
        if (cachedReceipt !== null) {
          return { output: [{ type: 'text', text: cachedReceipt }] };
        }
        const prior = db
          .prepare("SELECT seq,id,ops,rejected FROM changesets WHERE origin='tool' AND summary=?")
          .get(summary);
        if (prior) {
          return {
            output: [{ type: 'text', text: JSON.stringify(reconstructWriteReplay(db, prior, input, ctx.use('memory').normalizeTypedFact, ctx.use('memory').findTypedConflictHint)) }],
          };
        }

        const conversations = ctx.use('conversations');
        const turns =
          resolved.turn && input.meta?.quote !== undefined
            ? (await conversations.evidenceTurns(resolved.turn.conversationId)).filter(
                t => t.requestId === resolved.turn!.requestId,
              )
            : undefined;
        const listed = resolved.turn ? await conversations.workspaces() : [];
        const defaultScope = resolved.turn
          ? listed.find(c => c.conversationId === resolved.turn!.conversationId)?.project?.cwd ?? null
          : null;
        context.abortSignal?.throwIfAborted();

        const plan = ctx.use('memory').planTypedWrite(input, {
          provenance: resolved.provenance,
          now: ctx.now(),
          turn: resolved.turn,
          turns,
          scope: defaultScope,
        });

        // Secret/PII rejections NEVER write raw fact/meta payloads into pulse.sqlite changesets.rejected!
        if (plan.action === 'blocked_secret') {
          const responseText = JSON.stringify({
            changesetId: null,
            action: 'blocked_secret',
            categories: plan.categories,
            message: plan.message,
          });
          saveToolReceipt(db, summary, responseText, ctx.now());
          return { output: [{ type: 'text', text: responseText }] };
        }

        if (plan.action === 'rejected') {
          const responseText = JSON.stringify({
            changesetId: null,
            action: 'rejected',
            reason: plan.reason,
            ...(plan.message ? { message: plan.message } : {}),
          });
          saveToolReceipt(db, summary, responseText, ctx.now());
          return { output: [{ type: 'text', text: responseText }] };
        }

        const buildWriteReceipt = (changesetId: string, rejected: readonly Rejection[]) =>
          rejected.length
            ? JSON.stringify({
                changesetId,
                action: 'rejected',
                reason: rejected[0]!.reason,
              })
            : JSON.stringify({
                changesetId,
                action: plan.action,
                recordPath: plan.recordPath,
                factId: plan.factId,
                ...(plan.supersededFactId ? { supersededFactId: plan.supersededFactId } : {}),
                ...(plan.conflictHint ? { conflictHint: plan.conflictHint } : {}),
                ...(plan.redacted ? { redacted: true } : {}),
                ...(plan.message ? { message: plan.message } : {}),
              });
        const ops = resolved.turn ? plan.ops.map(op => ({ ...op, turn: resolved.turn! })) : plan.ops;
        const result = await log().commit({
          origin: 'tool',
          kind: 'memory_remember',
          ...(resolved.turn ? { turn: resolved.turn } : {}),
          summary,
          ops,
          toolReceipt: { summary, build: buildWriteReceipt },
        });
        const responseText = buildWriteReceipt(result.changesetId, result.rejected);
        return { output: [{ type: 'text', text: responseText }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const memoryForgetTool: ModuleTool = {
    ...defineTool({
      name: 'memory_forget',
      description: promptConstants.memoryForget!,
      replay: 'safe',
      parameters: Type.Object({
        type: typedMemoryTypeSchema,
        fact: Type.String({ minLength: 1, maxLength: 1000 }),
        meta: Type.Optional(
          Type.Object({
            path: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
            kind: Type.Optional(worldEntityKindSchema),
            name: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
            reason: Type.Optional(Type.String({ maxLength: 200 })),
          }),
        ),
      }),
      async execute(input, api, context) {
        if (!ctx.has('memory')) throw new Error('memory_unavailable');
        const db = database();
        const resolved = await resolveToolProvenance(ctx, api.conversationId, api.taskId);
        if (!resolved) {
          return {
            output: [{ type: 'text', text: JSON.stringify({ changesetId: null, status: 'rejected', reason: 'root_turn_required' }) }],
          };
        }
        context.abortSignal?.throwIfAborted();

        const summary = `memory_forget ${api.taskId}:${api.callId}`;
        const cachedReceipt = readToolReceipt(db, summary);
        if (cachedReceipt !== null) {
          return { output: [{ type: 'text', text: cachedReceipt }] };
        }
        const prior = db
          .prepare("SELECT id,ops,rejected FROM changesets WHERE origin='tool' AND summary=?")
          .get(summary);
        if (prior) {
          return {
            output: [{ type: 'text', text: JSON.stringify(reconstructForgetReplay(prior)) }],
          };
        }

        const plan = ctx.use('memory').planTypedForget(input, {
          provenance: resolved.provenance,
          now: ctx.now(),
        });
        if (plan.status === 'not_found') {
          const responseText = JSON.stringify({ changesetId: null, status: 'not_found' });
          saveToolReceipt(db, summary, responseText, ctx.now());
          return { output: [{ type: 'text', text: responseText }] };
        }
        if (plan.status === 'ambiguous') {
          const responseText = JSON.stringify({
            changesetId: null,
            status: 'ambiguous',
            candidates: plan.candidates,
          });
          saveToolReceipt(db, summary, responseText, ctx.now());
          return { output: [{ type: 'text', text: responseText }] };
        }
        if (plan.status === 'rejected') {
          const responseText = JSON.stringify({
            changesetId: null,
            status: 'rejected',
            reason: plan.reason,
          });
          saveToolReceipt(db, summary, responseText, ctx.now());
          return { output: [{ type: 'text', text: responseText }] };
        }

        const buildForgetReceipt = (changesetId: string, rejected: readonly Rejection[]) =>
          rejected.length
            ? JSON.stringify({
                changesetId,
                status: 'rejected',
                reason: rejected[0]!.reason,
              })
            : JSON.stringify({
                changesetId,
                status: 'forgotten',
                recordPath: plan.recordPath,
                factId: plan.factId,
                validFrom: new Date(plan.validFrom).toISOString(),
                validUntil: new Date(plan.validUntil).toISOString(),
              });
        const ops = resolved.turn ? plan.ops.map(op => ({ ...op, turn: resolved.turn! })) : plan.ops;
        const result = await log().commit({
          origin: 'tool',
          kind: 'memory_revise',
          ...(resolved.turn ? { turn: resolved.turn } : {}),
          summary,
          ops,
          toolReceipt: { summary, build: buildForgetReceipt },
        });
        const responseText = buildForgetReceipt(result.changesetId, result.rejected);
        return { output: [{ type: 'text', text: responseText }] };
      },
    }),
    effect: 'none',
    mutatesState: true,
  };

  const legacyTools: ModuleTool[] = (['remember', 'revise'] as const).map(kind => ({
    ...defineTool({
      name: `memory_${kind}`,
      description: promptConstants[kind]!,
      replay: 'safe',
      parameters: Type.Object({
        title: Type.String({ minLength: 1, maxLength: 4000 }),
        content: Type.String({ minLength: 1, maxLength: 4000 }),
        whenToRecall: Type.String({ minLength: 1, maxLength: 4000 }),
        quote: Type.String({
          minLength: 1,
          maxLength: 4000,
          description: 'An exact quote from the current owner request supporting this memory.',
        }),
        kind: Type.Optional(
          Type.Union([Type.Literal('concept'), Type.Literal('belief'), Type.Literal('procedure')]),
        ),
        target: Type.Optional(
          Type.String({
            minLength: 1,
            maxLength: 200,
            description: 'The node ID to replace; required for memory_revise.',
          }),
        ),
      }),
      async execute(input, api, context) {
        const db = database();
        if (!ctx.has('memory')) throw new Error('memory_unavailable');
        if (!ctx.has('conversations')) throw new Error('root_owner_turn_required');
        const conversations = ctx.use('conversations');
        const active = await conversations.activeTurnOf(api.conversationId, { taskId: api.taskId });
        if (!active?.rootRequestId || active.childConversationId || active.origin !== 'owner') {
          throw new Error('root_owner_turn_required');
        }
        const listed = await conversations.workspaces();
        const scope = listed.find(c => c.conversationId === active.rootConversationId)?.project?.cwd ?? null;
        const secretCheck = guardMemoryTextFields({
          prose: {
            title: input.title,
            content: input.content,
            whenToRecall: input.whenToRecall,
          },
          strict: [scope],
          evidenceQuotes: [input.quote],
        });
        if (secretCheck.blocked) {
          return {
            output: [
              {
                type: 'text',
                text: JSON.stringify({
                  changesetId: null,
                  action: 'blocked_secret',
                  categories: secretCheck.categories,
                  message: secretCheck.message,
                  rejected: [],
                  nodes: [],
                }),
              },
            ],
          };
        }
        const turn = { conversationId: active.rootConversationId, requestId: active.rootRequestId };
        const turns = await conversations.evidenceTurns(turn.conversationId);
        context.abortSignal?.throwIfAborted();
        const summary = `memory_${kind} ${api.taskId}:${api.callId}`;
        const prior = db
          .prepare("SELECT id,ops,rejected FROM changesets WHERE origin='tool' AND summary=?")
          .get(summary);
        if (prior)
          return {
            output: [
              {
                type: 'text',
                text: JSON.stringify({
                  changesetId: prior.id,
                  rejected: JSON.parse(String(prior.rejected)),
                  nodes: JSON.parse(String(prior.ops))
                    .filter((op: { op: string; before: unknown }) => op.op === 'nodes' && op.before === null)
                    .map((op: { after: { id: string } }) => op.after.id),
                }),
              },
            ],
          };
        const now = ctx.now();
        const { quote, ...fields } = input;
        // memory.propose verifies exactQuote against raw turn text, then persists Tier B redacted fields/quotes.
        const prepared = ctx
          .use('memory')
          .propose(
            {
              op: kind === 'revise' ? 'supersede' : 'add',
              ...fields,
              kind: input.kind ?? 'concept',
              source: 'told',
              confidence: 3,
              evidence: [{ requestId: turn.requestId, role: 'owner', text: quote }],
            },
            {
              conversationId: turn.conversationId,
              turns: turns.filter(t => t.requestId === turn.requestId),
              now,
              scope,
              valence: 0,
              arousal: 0,
              salience: 0,
            },
          );
        const rejected = [...prepared.rejected];
        if (kind === 'revise' && !input.target)
          rejected.push({
            op: { module: 'memory', op: 'proposal', id: 'target', before: null, after: null },
            reason: 'revision_target_required',
          });
        const result = await log().commit({
          origin: 'tool',
          kind: `memory_${kind}`,
          turn,
          summary,
          ops: rejected.length ? [] : prepared.ops,
          rejected,
        });
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                ...result,
                ...(secretCheck.redacted ? { redacted: true, message: secretCheck.message } : {}),
                nodes: result.rejected.length
                  ? []
                  : prepared.ops
                      .filter(op => op.op === 'nodes' && op.before === null)
                      .map(op => (op.after as { id: string }).id),
              }),
            },
          ],
        };
      },
    }),
    effect: 'none',
    mutatesState: true,
  }));

  return [memoryWriteTool, memoryForgetTool, ...legacyTools];
}
