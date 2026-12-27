import { randomUUID } from 'node:crypto';
import type { z } from 'zod';
import { independentEpisodes, reflectionPositions } from '../../runtime/mind-episodes.js';
import type { EpisodeBasis } from '../../runtime/mind-episodes.js';
import { exactQuote } from '../../runtime/mind-evidence.js';
import {
  MemoryProposalSchema,
  ReflectionProposalSchema,
  type MemoryProposal,
} from '../../runtime/mind-schemas.js';
import type { MemoryEncodingContext, MindValue, Op, Rejection } from '../../runtime/mind.js';
import { guardMemoryTextFields,
  sanitizeRowSecrets, safeRejectionDiagnostic } from './secrets.js';
import { memoryOp, memoryTables, type MemoryStore } from './store.js';
import type { TypedBatchState } from './typed.js';
import { planLegacyNodeSupersessionSync } from './typed-migrate.js';

export { MemoryProposalSchema, ReflectionProposalSchema, type MemoryProposal };
export const evidencePosition = (conversationId: string, requestId: string) =>
  JSON.stringify([conversationId, requestId]);
export function memoryEncoding(store: MemoryStore) {
  function blocked(turns: readonly { conversationId: string; requestId: string }[]): boolean {
    return store.db
      .prepare("SELECT spans FROM tombstones WHERE scope<>'reflection'")
      .all()
      .some(row => {
        const spans = JSON.parse(String(row.spans)) as [string, string][];
        return turns.some(turn =>
          spans.some(
            ([conversationId, requestId]) =>
              conversationId === turn.conversationId && requestId === turn.requestId,
          ),
        );
      });
  }
  function propose(
    raw: unknown,
    context: MemoryEncodingContext,
    typedBatchState?: TypedBatchState,
  ): { ops: readonly Op[]; rejected: readonly Rejection[] } {
    const refusal = (reason: string) => ({
      ops: [],
      rejected: [
        {
          op: {
            module: 'memory' as const,
            op: 'proposal',
            id: 'proposal',
            before: null,
            after: safeRejectionDiagnostic(raw),
          },
          reason,
        },
      ],
    });
    const parsed = MemoryProposalSchema.safeParse(raw);
    if (!parsed.success) return refusal('invalid_memory_proposal');
    const proposal = parsed.data;
    const guarded = guardMemoryTextFields({
      prose: {
        title: proposal.title,
        content: proposal.content,
        whenToRecall: proposal.whenToRecall,
      },
      strict: [...(proposal.triggers ?? []), context.scope],
      evidenceQuotes: proposal.evidence.map(e => e.text),
    });
    if (guarded.blocked) return refusal('secret_or_pii_blocked');
    const spans: { conversationId: string; requestId: string }[] = [];
    const evidence: Record<string, MindValue>[] = [];
    const positions: number[] = [];
    const id = randomUUID();
    for (const [index, quote] of proposal.evidence.entries()) {
      let checked: ReturnType<typeof exactQuote>;
      try {
        checked = exactQuote(quote, context.turns);
      } catch (error) {
        return refusal(error instanceof Error ? error.message : 'invalid_evidence');
      }
      const { turn, start } = checked;
      positions.push(turn.entry);
      spans.push({ conversationId: context.conversationId, requestId: quote.requestId });
      const storedQuote = guarded.evidenceQuotes[index] ?? quote.text;
      evidence.push({
        node_id: id,
        conversation_id: context.conversationId,
        request_id: quote.requestId,
        role: quote.role,
        quote: storedQuote,
        start,
        end: start + storedQuote.length,
      });
    }
    if (proposal.kind === 'procedure' && proposal.source === 'told' && !evidence.some(ev => ev.role === 'owner')) {
      return refusal('provenance_owner_required');
    }
    if (blocked(spans)) return refusal('forgotten_evidence');
    const sanitizedProposal = {
      ...proposal,
      title: guarded.prose.title ?? proposal.title,
      content: guarded.prose.content ?? proposal.content,
      whenToRecall: guarded.prose.whenToRecall ?? proposal.whenToRecall,
    };
    return prepare(sanitizedProposal, context, evidence, positions, id, 0, typedBatchState);
  }
  function prepare(
    proposal: Omit<z.output<typeof MemoryProposalSchema>, 'source' | 'evidence'> & {
      source: 'told' | 'observed' | 'inferred' | 'reflected';
    },
    context: MemoryEncodingContext,
    evidence: Record<string, MindValue>[],
    positions: number[],
    id: string,
    generation: number,
    typedBatchState?: TypedBatchState,
  ) {
    const refusal = (reason: string) => ({
      ops: [] as readonly Op[],
      rejected: [
        {
          op: {
            module: 'memory' as const,
            op: 'proposal',
            id: 'proposal',
            before: null,
            after: safeRejectionDiagnostic(proposal),
          },
          reason,
        },
      ],
    });
    const before = proposal.target
      ? store.db.prepare('SELECT * FROM nodes WHERE id=?').get(proposal.target)
      : undefined;
    if (proposal.op === 'supersede') {
      if (!before || before.status !== 'active' || before.kind === 'episode')
        return refusal('invalid_supersession_target');
      if (
        ['inferred', 'reflected'].includes(proposal.source) &&
        ['told', 'observed'].includes(String(before.source))
      )
        return refusal('inference_cannot_replace_evidence');
      const prior = store.db
        .prepare('SELECT conversation_id,request_id FROM evidence WHERE node_id=?')
        .all(proposal.target!);
      const old = prior.map(
        row =>
          store.db
            .prepare('SELECT entry FROM evidence_order WHERE conversation_id=? AND request_id=?')
            .get(String(row.conversation_id), String(row.request_id))?.entry ?? -1,
      );
      if (
        !(before.source === 'reflected' && proposal.source === 'reflected') &&
        (!old.length || Math.max(...positions) <= Math.max(...(old as number[])))
      )
        return refusal('supersession_requires_later_evidence');
      // #12: Superseding a told/global procedure or any legacy node mapped to a protected typed fact
      // requires owner evidence (cannot be bypassed via `source: 'observed'` backed only by Wivyn text).
      const beforeRef = `node:${String(before.id)}`;
      const isProtectedLegacy =
        (String(before.kind) === 'procedure' && (String(before.source) === 'told' || before.scope == null)) ||
        Boolean(
          store.db
            .prepare(
              "SELECT 1 FROM memory_facts f LEFT JOIN memory_legacy_refs r ON r.fact_id=f.id WHERE (f.legacy_ref=? OR r.legacy_ref=?) AND f.type IN ('behavior','user_profile') AND f.status='active' LIMIT 1",
            )
            .get(beforeRef, beforeRef),
        );
      if (isProtectedLegacy && !evidence.some(ev => ev.role === 'owner')) {
        return refusal('provenance_owner_required');
      }
    } else if (proposal.target) return refusal('unexpected_target');
    if (proposal.links.some(link => !store.nodes([link.to]).length)) return refusal('unknown_link_target');
    const node = {
      id,
      kind: proposal.kind,
      title: proposal.title,
      content: proposal.content,
      when_to_recall: proposal.whenToRecall,
      source: proposal.source,
      confidence: [0.6, 0.75, 0.9][proposal.confidence - 1]!,
      valence: context.valence,
      arousal: context.arousal,
      salience:
        proposal.kind === 'episode'
          ? context.salience
          : proposal.kind === 'concept'
            ? context.salience * 0.3
            : context.salience * 0.6,
      scope: context.scope,
      status: 'active',
      superseded_by: null,
      rewound: 0,
      valid_from: context.now,
      valid_until: null,
      created_at: context.now,
      expired_at: null,
      access_count: 0,
      recent_access: '[]',
      generation,
    };
    const uniqueEvidence = [
      ...new Map(
        evidence.map(row => [
          JSON.stringify([row.conversation_id, row.request_id, row.role, row.start]),
          row,
        ]),
      ).values(),
    ];
    const ops: Op[] = [
      memoryOp('nodes', node),
      ...uniqueEvidence.map(row => memoryOp('evidence', row)),
      ...[...new Set(proposal.triggers)].map(term => memoryOp('triggers', { term, node_id: id })),
      ...[...new Map(proposal.links.map(link => [JSON.stringify([link.to, link.kind]), link])).values()].map(
        link =>
          memoryOp('edges', { src: id, dst: link.to, kind: link.kind, weight: 0.5, updated_at: context.now }),
      ),
    ];
    if (proposal.op === 'supersede' && before) {
      const syncResult = planLegacyNodeSupersessionSync(
        store,
        String(before.id),
        {
          id,
          kind: proposal.kind,
          source: proposal.source,
          title: proposal.title,
          content: proposal.content,
          scope: context.scope,
          confidence: node.confidence,
          created_at: context.now,
          valid_from: context.now,
          evidence: uniqueEvidence.map(row => ({
            conversation_id: String(row.conversation_id),
            request_id: String(row.request_id),
            role: (row.role === 'owner' ? 'owner' : 'wivyn') as 'owner' | 'wivyn',
            quote: String(row.quote ?? ''),
            start: Number(row.start ?? 0),
            end: Number(row.end ?? 0),
          })),
        },
        context.now,
        typedBatchState,
      );
      if (syncResult.rejectedReason) {
        return refusal(syncResult.rejectedReason);
      }
      ops.push(
        memoryOp(
          'nodes',
          sanitizeRowSecrets({
            ...before,
            status: 'superseded',
            superseded_by: id,
            valid_until: context.now,
            expired_at: context.now,
          }, memoryTables.nodes.keys) as MindValue,
          sanitizeRowSecrets(before, memoryTables.nodes.keys) as MindValue,
        ),
      );
      if (syncResult.ops.length) ops.push(...syncResult.ops);
      // Bind graph supersession, old-fact invalidation, and typed replacement into one atomic group (#5),
      // while leaving existing shared record metadata updates ungrouped so sibling proposals in the same
      // introspection batch collapse cleanly without cross-proposal group entanglement.
      const supGroup = `legacy_supersede:${id}`;
      for (let i = 0; i < ops.length; i++) {
        const op = ops[i]!;
        if ((op.op === 'memory_records' || op.op === 'memory_record_evidence') && op.before !== null) {
          const { group: _g, ...rest } = op;
          ops[i] = rest;
        } else {
          ops[i] = { ...op, group: supGroup };
        }
      }
    }
    for (const turn of context.turns.filter(t =>
      evidence.some(row => row.conversation_id === context.conversationId && row.request_id === t.requestId),
    )) {
      if (
        !store.db
          .prepare('SELECT 1 FROM evidence_order WHERE conversation_id=? AND request_id=?')
          .get(context.conversationId, turn.requestId)
      )
        ops.push(
          memoryOp('evidence_order', {
            conversation_id: context.conversationId,
            request_id: turn.requestId,
            entry: turn.entry,
          }),
        );
    }
    return { ops, rejected: [] };
  }
  function episodeBasis(ids: readonly string[]): readonly EpisodeBasis[] {
    return store
      .nodes(ids)
      .filter(node => node.kind === 'episode')
      .map(node => ({
        id: node.id,
        createdAt: node.createdAt,
        rewound: node.rewound,
        turns: store.db
          .prepare('SELECT DISTINCT conversation_id,request_id FROM evidence WHERE node_id=?')
          .all(node.id)
          .map(row => ({ conversationId: String(row.conversation_id), requestId: String(row.request_id) })),
      }));
  }
  function reflect(raw: unknown, allowed: readonly string[], now: number) {
    const refuse = (reason: string) => ({
      ops: [] as readonly Op[],
      rejected: [
        {
          op: {
            module: 'memory' as const,
            op: 'reflection',
            id: 'proposal',
            before: null,
            after: safeRejectionDiagnostic(raw),
          },
          reason,
        },
      ],
    });
    const parsed = ReflectionProposalSchema.safeParse(raw);
    if (!parsed.success) return refuse('invalid_reflection');
    const rawProposal = parsed.data;
    const guarded = guardMemoryTextFields({
      prose: {
        title: rawProposal.title,
        content: rawProposal.content,
        whenToRecall: rawProposal.whenToRecall,
      },
      strict: [...(rawProposal.triggers ?? [])],
    });
    if (guarded.blocked) return refuse('secret_or_pii_blocked');
    const proposal = {
      ...rawProposal,
      title: guarded.prose.title ?? rawProposal.title,
      content: guarded.prose.content ?? rawProposal.content,
      whenToRecall: guarded.prose.whenToRecall ?? rawProposal.whenToRecall,
    };
    if (proposal.kind === 'episode' || proposal.episodes.some(id => !allowed.includes(id)))
      return refuse('invalid_reflection_basis');
    const basis = episodeBasis([...new Set(proposal.episodes)]);
    if (independentEpisodes(basis).length < 2) return refuse('reflection_requires_independent_episodes');
    const rows = proposal.episodes.flatMap(id =>
      store.db.prepare('SELECT * FROM evidence WHERE node_id=?').all(id),
    );
    const turns = rows.map(row => ({
      conversationId: String(row.conversation_id),
      requestId: String(row.request_id),
    }));
    if (blocked(turns)) return refuse('forgotten_evidence');
    const spans = reflectionPositions(turns);
    if (
      store.db
        .prepare("SELECT spans FROM tombstones WHERE scope='reflection'")
        .all()
        .some(row => row.spans === spans)
    )
      return refuse('reverted_reflection');
    const target = proposal.target ? store.nodes([proposal.target])[0] : undefined;
    const inheritedGuard = guardMemoryTextFields({
      prose: {
        title: proposal.title,
        content: proposal.content,
        whenToRecall: proposal.whenToRecall,
      },
      strict: [...(proposal.triggers ?? []), target?.scope ?? undefined],
      evidenceQuotes: rows.map(row => String(row.quote ?? '')),
    });
    if (inheritedGuard.blocked) return refuse('secret_or_pii_blocked');
    const finalProposal = {
      ...proposal,
      title: inheritedGuard.prose.title ?? proposal.title,
      content: inheritedGuard.prose.content ?? proposal.content,
      whenToRecall: inheritedGuard.prose.whenToRecall ?? proposal.whenToRecall,
    };
    const id = randomUUID(),
      generation = (target?.generation ?? 0) + 1;
    const evidence = rows.map((row, index) => {
      const origQuote = String(row.quote ?? '');
      const scrubbedQuote = inheritedGuard.evidenceQuotes[index] ?? origQuote;
      const changed = scrubbedQuote !== origQuote;
      return {
        ...row,
        node_id: id,
        quote: scrubbedQuote,
        ...(changed ? { start: 0, end: 0 } : {}),
      } as Record<string, MindValue>;
    });
    const positions = turns.map(turn =>
      Number(
        store.db
          .prepare('SELECT entry FROM evidence_order WHERE conversation_id=? AND request_id=?')
          .get(turn.conversationId, turn.requestId)?.entry ?? -1,
      ),
    );
    return prepare(
      { ...finalProposal, source: 'reflected' },
      { conversationId: '', turns: [], now, scope: null, valence: 0, arousal: 0, salience: 0 },
      evidence,
      positions,
      id,
      generation,
    );
  }
  return { propose, blocked, reflect, episodeBasis };
}
