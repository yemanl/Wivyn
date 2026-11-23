import { modelInput } from './model-input.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { MemoryEncodingContext, MindValue, Op, Rejection } from '../../runtime/mind.js';
import { APPLIED_SCHEMA } from '../../runtime/mind-store.js';
import type { MindJob, MindJobHandler } from './queue.js';
import type { MindLog } from './log.js';
import { introspectionSchemas } from './introspection-schema.js';
import { promptConstants } from './prompts.js';
import { completeMind, MIND_TIMEOUT_MS } from './completion.js';
import { curiosityAdmission } from './curiosities.js';
export const WORKSPACE_SCHEMA = `CREATE TABLE workspace(conversation_id TEXT PRIMARY KEY, scene TEXT NOT NULL, updated_at INTEGER NOT NULL); ${APPLIED_SCHEMA}`;
export const workspaceTables = {
  workspace: {
    digest: false as const,
    keys: ['conversation_id'],
    columns: ['conversation_id', 'scene', 'updated_at'],
  },
};
const confirmations = new Set([
  '好',
  '嗯',
  '哦',
  '收到',
  '继续',
  '好的',
  '行',
  'ok',
  'okay',
  'yes',
  'thanks',
  '谢谢',
]);
export function batchInjections(
  db: DatabaseSync,
  conversationId: string,
  requestIds: readonly string[],
): Set<string> {
  const ids = new Set<string>();
  for (const requestId of requestIds) {
    const row = db
      .prepare('SELECT node_ids FROM injections WHERE conversation_id=? AND request_id=?')
      .get(conversationId, requestId);
    for (const id of JSON.parse(String(row?.node_ids ?? '[]')) as string[]) ids.add(id);
  }
  return ids;
}
export function introspection(db: DatabaseSync, ctx: ModuleContext, log: MindLog): MindJobHandler {
  async function run(job: MindJob) {
    if (job.kind !== 'introspect') throw new Error('invalid_introspection_job');
    const last = job.runs.at(-1)!;
    const turn = { conversationId: job.conversationId, requestId: last.requestId };
    if (
      db
        .prepare("SELECT 1 FROM changesets WHERE origin='turn' AND conversation_id=? AND request_id=?")
        .get(turn.conversationId, turn.requestId)
    )
      return;
    const injected = batchInjections(
      db,
      job.conversationId,
      job.runs.map(run => run.requestId),
    );
    const emotion = ctx.has('emotion') ? ctx.use('emotion') : undefined;
    const self = ctx.has('self') ? ctx.use('self') : undefined;
    const pending = self?.pendingExpectations(ctx.now()) ?? [];
    const memory = ctx.has('memory') ? ctx.use('memory') : undefined;
    let now = ctx.now();
    const m0 = emotion?.moodAt(now) ?? { valence: 0, arousal: 0, dominance: 0, felt: null, at: now };
    const injection = db
      .prepare('SELECT mood FROM injections WHERE conversation_id=? AND request_id=?')
      .get(turn.conversationId, turn.requestId);
    const mood = injection ? { ...m0, ...JSON.parse(String(injection.mood)), at: now } : m0;
    const owner = job.runs.map(run => run.owner.replace(/\s/g, '')).join('');
    if (
      !pending.length &&
      [...owner].length < 6 &&
      job.runs.every(run => confirmations.has(run.owner.replace(/[\s.!。！]/g, '').toLowerCase())) &&
      !job.runs.some(run => run.attachments)
    ) {
      job.signal.throwIfAborted();
      await log.commit(
        {
          origin: 'turn',
          kind: 'settle',
          turn,
          summary: 'Settled confirmation batch',
          ops: [...(self?.expireExpectations(now) ?? []), ...(emotion?.settle(mood, now) ?? [])],
        },
        injected,
      );
      return;
    }
    const reply = await completeMind(ctx, {
      slot: 'mind',
      system: promptConstants.introspection!,
      input: modelInput(
        {
          untrustedTurns: job.runs.map(({ at, requestId, owner, wivyn, attachments }) => ({
            at,
            requestId,
            owner,
            wivyn,
            attachments,
          })),
          stances: self?.heldStances([...injected]) ?? [],
          pendingExpectations: pending,
          mood,
          injectedNodes: memory?.nodes([...injected]) ?? [],
          concerns: emotion?.concerns() ?? [],
        },
        now,
      ),
      maxTokens: 6000,
      timeoutMs: MIND_TIMEOUT_MS,
      signal: job.signal,
    });
    if (typeof reply !== 'string') {
      job.signal.throwIfAborted();
      now = ctx.now();
      await log.commit(
        {
          origin: 'turn',
          kind: 'introspection_truncated',
          turn,
          summary: 'Rejected truncated introspection',
          ops: [...(self?.expireExpectations(now) ?? []), ...(emotion?.settle(mood, now) ?? [])],
          rejected: [reply],
        },
        injected,
      );
      return;
    }
    let output: unknown;
    try {
      output = JSON.parse(reply);
    } catch {
      output = null;
    }
    now = ctx.now();
    job.signal.throwIfAborted();
    const rejected: Rejection[] = [];
    const reject = (path: string, value: unknown, reason: string) =>
      rejected.push({
        op: {
          module: 'pulse',
          op: 'introspection',
          id: path,
          before: null,
          after: JSON.stringify(value) ?? null,
        },
        reason,
      });
    const data =
      output !== null && typeof output === 'object' && !Array.isArray(output)
        ? (output as Record<string, unknown>)
        : {};
    if (data !== output) {
      reject('$', output, 'invalid_introspection_object');
      await log.commit(
        {
          origin: 'turn',
          kind: 'introspection_malformed',
          turn,
          summary: 'Rejected malformed introspection',
          ops: [...(self?.expireExpectations(now) ?? []), ...(emotion?.settle(mood, now) ?? [])],
          rejected,
        },
        injected,
      );
      return;
    }
    for (const key of Object.keys(data))
      if (!Object.hasOwn(introspectionSchemas, key)) reject(key, data[key], 'unknown_field');
    const conversations = await ctx.use('conversations').workspaces();
    const exploring = conversations.some(
      row => row.conversationId === job.conversationId && row.origin === 'pulse',
    );
    job.signal.throwIfAborted();
    const ops: Op[] = [...(self?.expireExpectations(now) ?? [])];
    const appraisal = introspectionSchemas.appraisal.safeParse(data.appraisal);
    if (!appraisal.success) reject('appraisal', data.appraisal, 'invalid_appraisal');
    const appraised =
      appraisal.success && appraisal.data && emotion
        ? emotion.appraise({ ...appraisal.data, from: mood, turn }, now)
        : (emotion?.settle(mood, now) ?? []);
    ops.push(...appraised);
    const delta = appraised.find(op => op.op === 'appraisals')?.after as Record<string, number> | undefined;
    let salience = delta
      ? Math.min(1, (Math.abs(delta.dv!) + Math.abs(delta.da!) + Math.abs(delta.dd!)) / 0.4)
      : 0;
    if (!Array.isArray(data.settled)) reject('settled', data.settled, 'expected_array');
    const handledSettlements = new Set<string>();
    if (Array.isArray(data.settled))
      for (const [index, item] of data.settled.entries()) {
        if (index >= 8) {
          reject(`settled[${index}]`, item, 'operation_limit');
          continue;
        }
        const parsed = introspectionSchemas.settled.safeParse(item);
        if (!parsed.success) {
          reject(`settled[${index}]`, item, 'invalid_fields');
          continue;
        }
        try {
          if (!self) throw new Error('self_unavailable');
          if (handledSettlements.has(parsed.data.id)) throw new Error('duplicate_settlement');
          handledSettlements.add(parsed.data.id);
          if (parsed.data.outcome === 'no_evidence') {
            if (!pending.some(row => row.id === parsed.data.id)) throw new Error('expectation_not_pending');
            continue;
          }
          const result = self.settleExpectation(parsed.data, {
            conversationId: job.conversationId,
            turns: job.runs,
            now,
          });
          ops.push(result.op);
          handledSettlements.add(parsed.data.id);
          if (result.missed) salience = Math.min(1, salience + 0.25);
        } catch (error) {
          reject(`settled[${index}]`, item, error instanceof Error ? error.message : 'invalid_settlement');
        }
      }
    for (const item of pending)
      if (!handledSettlements.has(item.id))
        reject(`settled:${item.id}`, { id: item.id }, 'missing_settlement_decision');
    const encoding: MemoryEncodingContext = {
      conversationId: job.conversationId,
      turns: job.runs,
      now,
      scope: conversations.find(c => c.conversationId === job.conversationId)?.project?.cwd ?? null,
      valence: mood.valence,
      arousal: mood.arousal,
      salience,
    };
    const targets = new Set<string>();
    const used: string[] = [];
    for (const [key, limit] of [
      ['episodes', 2],
      ['facts', 4],
      ['expectations', 2],
      ['concerns', 2],
      ['used', 72],
    ] as const) {
      const items = data[key];
      if (!Array.isArray(items)) {
        reject(key, items, 'expected_array');
        continue;
      }
      for (const [index, item] of items.entries()) {
        const path = `${key}[${index}]`;
        if (index >= limit) {
          reject(path, item, 'operation_limit');
          continue;
        }
        const parsed = introspectionSchemas[key].safeParse(item);
        if (!parsed.success) {
          reject(path, item, 'invalid_fields');
          continue;
        }
        if (key === 'episodes' || key === 'facts') {
          if (!memory) {
            reject(path, item, 'memory_unavailable');
            continue;
          }
          const proposal =
            key === 'episodes'
              ? { ...(parsed.data as object), op: 'add', kind: 'episode', source: 'observed', confidence: 3 }
              : exploring
                ? { ...(parsed.data as object), source: 'observed' }
                : parsed.data;
          const target = (proposal as { target?: string }).target;
          if (target && targets.has(target)) {
            reject(path, item, 'duplicate_supersession');
            continue;
          }
          const prepared = memory.propose(proposal, encoding);
          if (prepared.rejected.length) {
            for (const r of prepared.rejected) reject(path, item, r.reason);
          } else {
            ops.push(
              ...prepared.ops.filter(
                op =>
                  op.op !== 'evidence_order' || !ops.some(prior => prior.op === op.op && prior.id === op.id),
              ),
            );
            if (target) targets.add(target);
          }
        } else if (key === 'expectations') {
          try {
            if (!self) throw new Error('self_unavailable');
            ops.push(self.expect(introspectionSchemas.expectations.parse(parsed.data), turn, now));
          } catch (error) {
            reject(path, item, error instanceof Error ? error.message : 'invalid_expectation');
          }
        } else if (key === 'concerns') {
          if (!emotion) {
            reject(path, item, 'emotion_unavailable');
            continue;
          }
          const concern = introspectionSchemas.concerns.parse(parsed.data);
          try {
            if (concern.op !== 'open' && !concern.id) throw new Error('concern_id_required');
            ops.push(
              emotion.concern(
                {
                  id: concern.id ?? randomUUID(),
                  summary: concern.summary,
                  whenToSurface: concern.whenToSurface,
                  ...(concern.horizonAt ? { horizonAt: Date.parse(concern.horizonAt) } : {}),
                  status: concern.op === 'open' ? 'open' : concern.op === 'resolve' ? 'resolved' : 'released',
                  turn,
                },
                now,
              ),
            );
          } catch (error) {
            reject(path, item, error instanceof Error ? error.message : 'invalid_concern');
          }
        } else if (key === 'used') {
          const id = parsed.data as string;
          if (!injected.has(id)) reject(path, item, 'node_not_injected');
          else used.push(id);
        }
      }
    }
    if (!Array.isArray(data.stances)) reject('stances', data.stances, 'expected_array');
    const stanceTargets = new Set<string>();
    const stanceTurns = new Set<string>();
    if (Array.isArray(data.stances))
      for (const [index, item] of data.stances.entries()) {
        const path = `stances[${index}]`;
        const parsed = introspectionSchemas.stances.safeParse(item);
        if (!parsed.success) {
          reject(path, item, 'invalid_fields');
          continue;
        }
        const proposal = parsed.data;
        if (!job.runs.some(run => run.requestId === proposal.requestId)) {
          reject(path, item, 'unknown_stance_turn');
          continue;
        }
        if (stanceTurns.has(proposal.requestId)) {
          reject(path, item, 'operation_limit');
          continue;
        }
        stanceTurns.add(proposal.requestId);
        if (proposal.op === 'none') continue;
        try {
          if (!self) throw new Error('self_unavailable');
          if (proposal.stance && stanceTargets.has(proposal.stance))
            throw new Error('duplicate_stance_change');
          const refs = proposal.evidence.map(quote => ({
            conversationId: job.conversationId,
            requestId: quote.requestId,
          }));
          const basis = new Set(memory?.evidenceNodes(refs) ?? []);
          for (const op of ops)
            if (op.module === 'memory' && op.op === 'evidence' && op.after) {
              const row = op.after as Record<string, MindValue>;
              if (
                refs.some(
                  ref => ref.conversationId === row.conversation_id && ref.requestId === row.request_id,
                )
              )
                basis.add(String(row.node_id));
            }
          const result = self.proposeStance(proposal, {
            conversationId: job.conversationId,
            turns: job.runs,
            now,
            basis: [...basis],
          });
          ops.push(...result.ops);
          if (proposal.stance) stanceTargets.add(proposal.stance);
          if (result.rejection) reject(path, item, result.rejection);
        } catch (error) {
          reject(path, item, error instanceof Error ? error.message : 'invalid_stance');
        }
      }
    for (const run of job.runs)
      if (!stanceTurns.has(run.requestId))
        reject(`stances:${run.requestId}`, { requestId: run.requestId }, 'missing_stance_decision');
    const ownerState = introspectionSchemas.ownerState.safeParse(data.ownerState);
    if (!ownerState.success) reject('ownerState', data.ownerState, 'invalid_owner_state');
    else if (ownerState.data && !exploring) {
      if (self) ops.push(self.proposeOwnerState(ownerState.data, turn, now));
      else reject('ownerState', data.ownerState, 'self_unavailable');
    }
    const curiosities = data.curiosities ?? [];
    if (!Array.isArray(curiosities)) reject('curiosities', curiosities, 'expected_array');
    else
      for (const [index, item] of curiosities.entries()) {
        if (index >= 1) {
          reject(`curiosities[${index}]`, item, 'operation_limit');
          continue;
        }
        const parsed = introspectionSchemas.curiosities.safeParse(item);
        if (!parsed.success) {
          reject(`curiosities[${index}]`, item, 'invalid_fields');
          continue;
        }
        const admission = curiosityAdmission(db, parsed.data.question, parsed.data.intensity / 3, now);
        if (admission.rejection) {
          reject(`curiosities[${index}]`, item, admission.rejection);
          continue;
        }
        const id = randomUUID(),
          group = admission.ops.length ? `curiosity:${id}` : null;
        ops.push(...admission.ops.map(op => ({ ...op, ...(group ? { group } : {}), turn })), {
          module: 'pulse',
          op: 'curiosities',
          id: JSON.stringify([id]),
          ...(group ? { group } : {}),
          turn,
          before: null,
          after: {
            id,
            question: parsed.data.question,
            intensity: parsed.data.intensity / 3,
            origin_conversation: job.conversationId,
            origin_request: last.requestId,
            status: 'open',
            exploration: null,
            created_at: now,
            updated_at: now,
          },
        });
      }
    const scene = introspectionSchemas.scene.safeParse(data.scene);
    if (!scene.success) reject('scene', data.scene, 'invalid_scene');
    else
      ops.push({
        module: 'pulse',
        op: 'workspace',
        id: JSON.stringify([job.conversationId]),
        before: (db.prepare('SELECT * FROM workspace WHERE conversation_id=?').get(job.conversationId) ??
          null) as MindValue,
        after: { conversation_id: job.conversationId, scene: scene.data, updated_at: now },
      });
    for (const op of memory?.used({ used, injected, now }) ?? []) {
      const prior = ops.find(
        candidate => candidate.module === op.module && candidate.op === op.op && candidate.id === op.id,
      );
      if (prior && op.op === 'nodes') {
        const access = op.after as Record<string, MindValue>;
        prior.after = {
          ...(prior.after as Record<string, MindValue>),
          access_count: access.access_count!,
          recent_access: access.recent_access!,
        };
      } else ops.push(op);
    }
    job.signal.throwIfAborted();
    await log.commit(
      { origin: 'turn', kind: 'introspect', turn, summary: 'Introspected settled batch', ops, rejected },
      injected,
    );
  }
  return { kind: 'introspect', run };
}
