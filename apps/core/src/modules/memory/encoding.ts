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
import { memoryOp, type MemoryStore } from './store.js';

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
            after: JSON.stringify(raw),
          },
          reason,
        },
      ],
    });
    const parsed = MemoryProposalSchema.safeParse(raw);
    if (!parsed.success) return refusal('invalid_memory_proposal');
    const proposal = parsed.data;
    const spans: { conversationId: string; requestId: string }[] = [];
    const evidence: Record<string, MindValue>[] = [];
    const positions: number[] = [];
    const id = randomUUID();
    for (const quote of proposal.evidence) {
      let checked: ReturnType<typeof exactQuote>;
      try {
        checked = exactQuote(quote, context.turns);
      } catch (error) {
        return refusal(error instanceof Error ? error.message : 'invalid_evidence');
      }
      const { turn, start } = checked;
      positions.push(turn.entry);
      spans.push({ conversationId: context.conversationId, requestId: quote.requestId });
      evidence.push({
        node_id: id,
        conversation_id: context.conversationId,
        request_id: quote.requestId,
        role: quote.role,
        quote: quote.text,
        start,
        end: start + quote.text.length,
      });
    }
    if (blocked(spans)) return refusal('forgotten_evidence');
    return prepare(proposal, context, evidence, positions, id, 0);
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
            after: JSON.stringify(proposal),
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
    if (proposal.op === 'supersede')
      ops.push(
        memoryOp(
          'nodes',
          {
            ...before,
            status: 'superseded',
            superseded_by: id,
            valid_until: context.now,
            expired_at: context.now,
          } as MindValue,
          before as MindValue,
        ),
      );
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
            after: JSON.stringify(raw),
          },
          reason,
        },
      ],
    });
    const parsed = ReflectionProposalSchema.safeParse(raw);
    if (!parsed.success) return refuse('invalid_reflection');
    const proposal = parsed.data;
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
    const id = randomUUID(),
      generation = (target?.generation ?? 0) + 1;
    const evidence = rows.map(row => ({ ...row, node_id: id }) as Record<string, MindValue>);
    const positions = turns.map(turn =>
      Number(
        store.db
          .prepare('SELECT entry FROM evidence_order WHERE conversation_id=? AND request_id=?')
          .get(turn.conversationId, turn.requestId)?.entry ?? -1,
      ),
    );
    return prepare(
      { ...proposal, source: 'reflected' },
      { conversationId: '', turns: [], now, scope: null, valence: 0, arousal: 0, salience: 0 },
      evidence,
      positions,
      id,
      generation,
    );
  }
  return { propose, blocked, reflect, episodeBasis };
}
