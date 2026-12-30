import { modelInput } from './model-input.js';
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
import type { MindValue, Op, Rejection } from '../../runtime/mind.js';
import { APPLIED_SCHEMA } from '../../runtime/mind-store.js';
import type { MindJob, MindJobHandler } from './queue.js';
import type { MindLog } from './log.js';
import { exactQuote, primaryTestimony } from '../../runtime/mind-evidence.js';
import { guardMemoryTextFields, safeRejectionDiagnostic } from '../../runtime/mind-secrets.js';
import type { TypedFactProvenance, TypedVerifiedEvidence } from '../memory/typed.js';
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
      );
      return;
    }
    const activeConcerns = emotion?.concerns() ?? [];
    const suppliedConcernIds = new Set(activeConcerns.map(c => c.id));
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
          stances: self?.heldStances() ?? [],
          pendingExpectations: pending,
          mood,
          concerns: activeConcerns,
        },
        now,
      ),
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
          after: safeRejectionDiagnostic(value),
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
      );
      return;
    }
    let unknownFieldIndex = 0;
    for (const key of Object.keys(data))
      if (!Object.hasOwn(introspectionSchemas, key)) reject(`unknown_field[${unknownFieldIndex++}]`, data[key], 'unknown_field');
    const conversations = await ctx.use('conversations').workspaces();
    const exploring = conversations.some(
      row => row.conversationId === job.conversationId && row.origin === 'pulse',
    );
    job.signal.throwIfAborted();
    const ops: Op[] = [...(self?.expireExpectations(now) ?? [])];
    const appraisal = introspectionSchemas.appraisal.safeParse(data.appraisal);
    if (!appraisal.success) reject('appraisal', data.appraisal, 'invalid_appraisal');
    let safeAppraisal = appraisal.success ? appraisal.data : null;
    if (safeAppraisal) {
      const feltGuard = guardMemoryTextFields({ prose: { felt: safeAppraisal.felt } });
      if (feltGuard.blocked) {
        reject('appraisal', null, 'secret_or_pii_blocked');
        safeAppraisal = null;
      } else if (feltGuard.redacted) {
        safeAppraisal = { ...safeAppraisal, felt: feltGuard.prose.felt ?? safeAppraisal.felt };
      }
    }
    const appraised =
      safeAppraisal && emotion
        ? emotion.appraise({ ...safeAppraisal, from: mood, turn }, now)
        : (emotion?.settle(mood, now) ?? []);
    ops.push(...appraised);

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
          const settleGuard = guardMemoryTextFields({
            prose: {},
            evidenceQuotes: parsed.data.evidence.map(ev => ev.text),
          });
          if (
            settleGuard.blocked ||
            parsed.data.evidence.some((ev, idx) => (settleGuard.evidenceQuotes[idx] ?? ev.text) !== ev.text)
          ) {
            reject(`settled[${index}]`, null, 'secret_or_pii_blocked');
            continue;
          }
          const result = self.settleExpectation(parsed.data, {
            conversationId: job.conversationId,
            turns: job.runs,
            now,
          });
          ops.push(result.op);
          handledSettlements.add(parsed.data.id);
        } catch (error) {
          reject(`settled[${index}]`, item, error instanceof Error ? error.message : 'invalid_settlement');
        }
      }
    for (const item of pending)
      if (!handledSettlements.has(item.id))
        reject(`settled:${item.id}`, { id: item.id }, 'missing_settlement_decision');
    const scope = conversations.find(c => c.conversationId === job.conversationId)?.project?.cwd ?? null;
    const typedBatchState = memory?.createTypedBatchState();
    for (const [key, limit] of [
      ['expectations', 2],
      ['concerns', 2],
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
        if (key === 'expectations') {
          try {
            if (!self) throw new Error('self_unavailable');
            const exp = introspectionSchemas.expectations.parse(parsed.data);
            const expGuard = guardMemoryTextFields({ prose: { claim: exp.claim } });
            if (expGuard.blocked) {
              reject(path, null, 'secret_or_pii_blocked');
              continue;
            }
            ops.push(self.expect({ ...exp, claim: expGuard.prose.claim ?? exp.claim }, turn, now));
          } catch (error) {
            reject(path, item, error instanceof Error ? error.message : 'invalid_expectation');
          }
        } else if (key === 'concerns') {
          if (!emotion) {
            reject(path, item, 'emotion_unavailable');
            continue;
          }
          const concern = introspectionSchemas.concerns.parse(parsed.data);
          const concernGuard = guardMemoryTextFields({
            prose: { summary: concern.summary, whenToSurface: concern.whenToSurface },
            strict: concern.id ? [concern.id] : [],
          });
          if (concernGuard.blocked) {
            reject(path, null, 'secret_or_pii_blocked');
            continue;
          }
          if (concern.id !== undefined && !suppliedConcernIds.has(concern.id)) {
            reject(path, null, 'unknown_concern_id');
            continue;
          }
          try {
            if (concern.op !== 'open' && !concern.id) throw new Error('concern_id_required');
            ops.push(
              emotion.concern(
                {
                  id: concern.id ?? randomUUID(),
                  summary: concernGuard.prose.summary ?? concern.summary,
                  whenToSurface: concernGuard.prose.whenToSurface ?? concern.whenToSurface,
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
        }
      }
    }
    if (data.typedFacts !== undefined) {
      if (!Array.isArray(data.typedFacts)) {
        reject('typedFacts', null, 'expected_array');
      } else {
        const typedBatchOps: Op[] = [];
        const validRunOrigins = new Set<'owner' | 'pulse' | 'backgroundTask' | 'routine'>([
          'owner',
          'pulse',
          'backgroundTask',
          'routine',
        ]);
        const runOriginByReq = new Map(
          job.runs.map(r => [
            r.requestId,
            typeof r.origin === 'string' && validRunOrigins.has(r.origin) ? r.origin : undefined,
          ]),
        );
        const batchHasNonOwnerRun =
          exploring || job.runs.some(r => runOriginByReq.get(r.requestId) !== 'owner');
        for (const [index, item] of data.typedFacts.entries()) {
          const path = `typedFacts[${index}]`;
          if (index >= 6) {
            reject(path, null, 'operation_limit');
            continue;
          }
          const parsed = introspectionSchemas.typedFacts.safeParse(item);
          if (!parsed.success) {
            reject(path, null, 'invalid_fields');
            continue;
          }
          if (!memory) {
            reject(path, null, 'memory_unavailable');
            continue;
          }
          const proposal = parsed.data;
          let evidenceOk = true;
          let unresolvedOrigin = false;
          let hasOwnerQuote = false;
          let hasNonOwnerEvidence = false;
          const verifiedEvidence: TypedVerifiedEvidence[] = [];
          const referencedOrigins = new Set<'owner' | 'pulse' | 'backgroundTask' | 'routine'>();
          for (const ev of proposal.evidence) {
            try {
              const checked = exactQuote(ev, job.runs);
              const resolvedOrigin = exploring ? ('pulse' as const) : runOriginByReq.get(ev.requestId);
              if (!resolvedOrigin) {
                unresolvedOrigin = true;
                break;
              }
              referencedOrigins.add(resolvedOrigin);
              const isOwnerEv = ev.role === 'owner' && !exploring && resolvedOrigin === 'owner';
              if (isOwnerEv) hasOwnerQuote = true;
              else hasNonOwnerEvidence = true;
              verifiedEvidence.push({
                turn: { conversationId: job.conversationId, requestId: ev.requestId },
                provenanceOrigin: resolvedOrigin,
                role: ev.role,
                quote: ev.text,
                start: checked.start,
                end: checked.end,
              });
            } catch {
              evidenceOk = false;
              break;
            }
          }
          if (unresolvedOrigin) {
            rejected.push({
              op: { module: 'memory', op: 'introspection', id: path, before: null, after: null },
              reason: 'provenance_unresolved',
            });
            continue;
          }
          if (!evidenceOk || verifiedEvidence.length === 0) {
            reject(path, null, 'quote_not_exact');
            continue;
          }
          const isOwnerProtected = proposal.type === 'user_profile' || proposal.type === 'behavior';
          if (isOwnerProtected && (exploring || batchHasNonOwnerRun || !hasOwnerQuote || hasNonOwnerEvidence)) {
            rejected.push({
              op: { module: 'memory', op: 'introspection', id: path, before: null, after: null },
              reason: 'provenance_owner_required',
            });
            continue;
          }
          const hasNonOwnerOrigin =
            referencedOrigins.has('routine') ||
            referencedOrigins.has('backgroundTask') ||
            referencedOrigins.has('pulse');
          const provenance: TypedFactProvenance = exploring
            ? 'pulse'
            : referencedOrigins.has('routine')
              ? 'routine'
              : referencedOrigins.has('backgroundTask')
                ? 'backgroundTask'
                : referencedOrigins.has('pulse')
                  ? 'pulse'
                  : 'owner';
          const primaryEvidence = primaryTestimony(proposal.fact, verifiedEvidence)!;
          const plan = memory.planTypedWrite(
            {
              type: proposal.type,
              fact: proposal.fact,
              meta: proposal.meta,
            },
            {
              provenance,
              source: hasOwnerQuote && !hasNonOwnerOrigin ? 'told' : 'observed',
              now,
              turn: primaryEvidence.turn,
              evidenceList: verifiedEvidence,
              scope,
            },
            typedBatchState,
          );
          if (plan.action === 'blocked_secret') {
            rejected.push({
              op: { module: 'memory', op: 'introspection', id: path, before: null, after: null },
              reason: 'secret_or_pii_blocked',
            });
            continue;
          }
          if (plan.action === 'rejected') {
            rejected.push({
              op: { module: 'memory', op: 'introspection', id: path, before: null, after: null },
              reason: plan.reason,
            });
            continue;
          }
          // Refinements can retain an earlier fact ID or owner provenance. Attach
          // every contributing route before the journal makes these changes visible.
          if (ctx.has('proactivity')) {
            const keys = memory.briefingKeys(plan.ops);
            if (!hasNonOwnerOrigin) ctx.use('proactivity').captureMemory(keys);
            for (const evidence of verifiedEvidence) {
              if (evidence.provenanceOrigin === 'owner') continue;
              const {conversationId, requestId} = evidence.turn;
              const runId = evidence.provenanceOrigin === 'routine' && ctx.has('automations')
                ? ctx.use('automations').runIdForRequest(conversationId, requestId) : undefined;
              if (evidence.provenanceOrigin === 'backgroundTask' && ctx.has('task')) {
                const taskIds = ctx.use('task').taskIdsForReport(conversationId, requestId);
                if (taskIds.length > 0) {
                  for (const taskId of taskIds) {
                    ctx.use('proactivity').captureMemory(keys, {runId, taskId});
                  }
                } else {
                  ctx.use('proactivity').captureMemory(keys, {runId, taskId: undefined});
                }
              } else {
                ctx.use('proactivity').captureMemory(keys, {runId, taskId: undefined});
              }
            }
          }
          typedBatchOps.push(
            ...plan.ops.map(op => {
              if (
                op.module === 'memory' &&
                (op.op === 'memory_fact_evidence' || op.op === 'memory_record_evidence')
              ) {
                const row = (op.after ?? op.before) as Record<string, MindValue> | null;
                if (row?.conversation_id && row?.request_id) {
                  return {
                    ...op,
                    turn: {
                      conversationId: String(row.conversation_id),
                      requestId: String(row.request_id),
                    },
                  };
                }
              }
              return { ...op, turn: primaryEvidence.turn };
            }),
          );
        }
        ops.push(...typedBatchOps);
      }
    }
    // Collapse and FK-order all memory ops across BOTH legacy supersessions and typedFacts (#5).
    if (memory) {
      const memOps = ops.filter(op => op.module === 'memory');
      if (memOps.length > 1) {
        const nonMemOps = ops.filter(op => op.module !== 'memory');
        ops.length = 0;
        ops.push(...nonMemOps, ...memory.collapseAndOrderTypedOps(memOps));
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
          const basis: string[] = [];
          const stanceGuard = guardMemoryTextFields({
            prose: { topic: proposal.topic, position: proposal.position },
            evidenceQuotes: proposal.evidence.map(ev => ev.text),
          });
          if (stanceGuard.blocked) {
            reject(path, null, 'secret_or_pii_blocked');
            continue;
          }
          // Reject stance if evidence quote contained redacted PII so raw transcript PII isn't stored verbatim.
          if (proposal.evidence.some((ev, idx) => (stanceGuard.evidenceQuotes[idx] ?? ev.text) !== ev.text)) {
            reject(path, null, 'secret_or_pii_blocked');
            continue;
          }
          const safeStanceProposal = {
            ...proposal,
            topic: stanceGuard.prose.topic ?? proposal.topic,
            position: stanceGuard.prose.position ?? proposal.position,
          };
          const result = self.proposeStance(safeStanceProposal, {
            conversationId: job.conversationId,
            turns: job.runs,
            now,
            basis,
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
      const noteGuard = guardMemoryTextFields({ prose: { note: ownerState.data.note } });
      if (noteGuard.blocked) {
        reject('ownerState', null, 'secret_or_pii_blocked');
      } else if (self) {
        ops.push(
          self.proposeOwnerState(
            { ...ownerState.data, note: noteGuard.prose.note ?? ownerState.data.note },
            turn,
            now,
          ),
        );
      } else {
        reject('ownerState', data.ownerState, 'self_unavailable');
      }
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
        const curGuard = guardMemoryTextFields({ prose: { question: parsed.data.question } });
        if (curGuard.blocked) {
          reject(`curiosities[${index}]`, null, 'secret_or_pii_blocked');
          continue;
        }
        const safeQuestion = curGuard.prose.question ?? parsed.data.question;
        const admission = curiosityAdmission(db, safeQuestion, parsed.data.intensity / 3, now);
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
            question: safeQuestion,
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
    else {
      const sceneGuard = guardMemoryTextFields({ prose: { scene: scene.data } });
      if (sceneGuard.blocked) {
        reject('scene', null, 'secret_or_pii_blocked');
      } else {
        ops.push({
          module: 'pulse',
          op: 'workspace',
          id: JSON.stringify([job.conversationId]),
          before: (db.prepare('SELECT * FROM workspace WHERE conversation_id=?').get(job.conversationId) ??
            null) as MindValue,
          after: {
            conversation_id: job.conversationId,
            scene: sceneGuard.prose.scene ?? scene.data,
            updated_at: now,
          },
        });
      }
    }
    job.signal.throwIfAborted();
    await log.commit(
      { origin: 'turn', kind: 'introspect', turn, summary: 'Introspected settled batch', ops, rejected },
    );
  }
  return { kind: 'introspect', run };
}
