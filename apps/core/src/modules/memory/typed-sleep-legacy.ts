import type { MemoryStore } from './store.js';
import type { TypedConsolidationLegacyNode, TypedLegacyReviewCursor } from './typed-sleep.js';

export function selectLegacyConsolidationBatch(
  store: MemoryStore,
  since: number,
  _now: number,
  options?: {
    recentlyProcessedLegacyIds?: readonly string[] | undefined;
    legacyCursor?: TypedLegacyReviewCursor | null | undefined;
  },
): {
  legacyNodes: TypedConsolidationLegacyNode[];
  nextLegacyCursor: TypedLegacyReviewCursor | null;
} {
  const recentLegacyIds = new Set(options?.recentlyProcessedLegacyIds ?? []);
  const recentLegacyJson = JSON.stringify([...recentLegacyIds]);
  const legacyCursor = options?.legacyCursor ?? null;

  type LegacyRow = {
    id: string;
    kind: string;
    title: string;
    content: string;
    source: string;
    confidence: number;
    created_at: number;
    has_owner_ev: number;
  };
  const baseEligibleWhere = `
       WHERE n.kind IN ('concept','belief')
         AND n.status = 'active'
         AND n.rewound = 0
         AND n.confidence >= 0.7
         AND EXISTS (SELECT 1 FROM evidence e WHERE e.node_id = n.id)
         AND NOT EXISTS (SELECT 1 FROM memory_facts f WHERE f.legacy_ref = 'node:' || n.id)
         AND NOT EXISTS (SELECT 1 FROM memory_legacy_refs r WHERE r.legacy_ref = 'node:' || n.id)`;

  const selectedLegacyRows: LegacyRow[] = [];
  const seenLegacyIds = new Set<string>();
  const BATCH_LIMIT = 12;

  let nextLegacyCursor: TypedLegacyReviewCursor | null = legacyCursor ? { ...legacyCursor } : null;

  if (!legacyCursor) {
    // Start a fresh full sweep bounded by the current max created_at of eligible nodes.
    const maxRow = store.db
      .prepare(`SELECT MAX(n.created_at) AS max_at FROM nodes n ${baseEligibleWhere}`)
      .get() as { max_at: number | null } | undefined;
    const sweepMax = typeof maxRow?.max_at === 'number' ? maxRow.max_at : _now;
    const sweepRows = store.db
      .prepare(
        `SELECT n.id, n.kind, n.title, n.content, n.source, n.confidence, n.created_at,
                EXISTS(SELECT 1 FROM evidence e WHERE e.node_id = n.id AND e.role = 'owner') AS has_owner_ev
         FROM nodes n
         ${baseEligibleWhere}
           AND n.created_at <= ?
           ${recentLegacyIds.size > 0 ? 'AND n.id NOT IN (SELECT value FROM json_each(?))' : ''}
         ORDER BY n.confidence DESC, n.created_at DESC, n.id ASC
         LIMIT ?`,
      )
      .all(...(recentLegacyIds.size > 0 ? [sweepMax, recentLegacyJson, BATCH_LIMIT] : [sweepMax, BATCH_LIMIT])) as LegacyRow[];
    for (const r of sweepRows) {
      selectedLegacyRows.push(r);
      seenLegacyIds.add(r.id);
    }
    if (sweepRows.length === BATCH_LIMIT) {
      const last = sweepRows.at(-1)!;
      nextLegacyCursor = {
        confidence: last.confidence,
        createdAt: Number(last.created_at),
        id: last.id,
        sweepMaxCreatedAt: sweepMax,
        arrivalWatermark: sweepMax,
        arrivalCursor: null,
      };
    } else {
      nextLegacyCursor = null;
    }
  } else {
    const sweepWatermark =
      typeof legacyCursor.sweepMaxCreatedAt === 'number'
        ? legacyCursor.sweepMaxCreatedAt
        : since > 0
          ? since
          : _now;
    let arrivalWatermark =
      typeof legacyCursor.arrivalWatermark === 'number' ? legacyCursor.arrivalWatermark : sweepWatermark;
    let arrivalCursor = legacyCursor.arrivalCursor ?? null;

    // 1. Keyset-cursor traversal over post-watermark arrivals (created_at > arrivalWatermark) so arbitrarily
    // large arrival bursts (>256 nodes) traverse 100% completely without rolling-window starvation (#21).
    let arrivalDone = false;
    if (arrivalCursor) {
      const freshRows = store.db
        .prepare(
          `SELECT n.id, n.kind, n.title, n.content, n.source, n.confidence, n.created_at,
                  EXISTS(SELECT 1 FROM evidence e WHERE e.node_id = n.id AND e.role = 'owner') AS has_owner_ev
           FROM nodes n
           ${baseEligibleWhere}
             AND n.created_at > ?
             AND n.created_at <= ?
             AND (
               n.confidence < ?
               OR (n.confidence = ? AND n.created_at < ?)
               OR (n.confidence = ? AND n.created_at = ? AND n.id > ?)
             )
           ORDER BY n.confidence DESC, n.created_at DESC, n.id ASC
           LIMIT ?`,
        )
        .all(
          arrivalWatermark,
          arrivalCursor.maxCreatedAt,
          arrivalCursor.confidence,
          arrivalCursor.confidence,
          arrivalCursor.createdAt,
          arrivalCursor.confidence,
          arrivalCursor.createdAt,
          arrivalCursor.id,
          BATCH_LIMIT,
        ) as LegacyRow[];
      for (const r of freshRows) {
        selectedLegacyRows.push(r);
        seenLegacyIds.add(r.id);
      }
      if (freshRows.length === BATCH_LIMIT) {
        const last = freshRows.at(-1)!;
        arrivalCursor = {
          confidence: last.confidence,
          createdAt: Number(last.created_at),
          id: last.id,
          maxCreatedAt: arrivalCursor.maxCreatedAt,
        };
      } else {
        // Exhausted (arrivalWatermark, arrivalCursor.maxCreatedAt]; advance watermark cleanly!
        arrivalWatermark = arrivalCursor.maxCreatedAt;
        arrivalCursor = null;
        arrivalDone = true;
      }
    }

    if (!arrivalCursor && selectedLegacyRows.length < BATCH_LIMIT) {
      const maxFreshRow = store.db
        .prepare(
          `SELECT MAX(n.created_at) AS max_at FROM nodes n ${baseEligibleWhere} AND n.created_at > ?`,
        )
        .get(arrivalWatermark) as { max_at: number | null } | undefined;
      if (typeof maxFreshRow?.max_at === 'number') {
        const cap = BATCH_LIMIT - selectedLegacyRows.length;
        const freshRows = store.db
          .prepare(
            `SELECT n.id, n.kind, n.title, n.content, n.source, n.confidence, n.created_at,
                    EXISTS(SELECT 1 FROM evidence e WHERE e.node_id = n.id AND e.role = 'owner') AS has_owner_ev
             FROM nodes n
             ${baseEligibleWhere}
               AND n.created_at > ?
               AND n.created_at <= ?
             ORDER BY n.confidence DESC, n.created_at DESC, n.id ASC
             LIMIT ?`,
          )
          .all(arrivalWatermark, maxFreshRow.max_at, cap) as LegacyRow[];
        for (const r of freshRows) {
          if (!seenLegacyIds.has(r.id)) {
            selectedLegacyRows.push(r);
            seenLegacyIds.add(r.id);
          }
        }
        if (freshRows.length === cap) {
          const last = freshRows.at(-1)!;
          arrivalCursor = {
            confidence: last.confidence,
            createdAt: Number(last.created_at),
            id: last.id,
            maxCreatedAt: maxFreshRow.max_at,
          };
        } else {
          arrivalWatermark = maxFreshRow.max_at;
          arrivalCursor = null;
          arrivalDone = true;
        }
      }
    }

    // 2. Continue main keyset-cursor sweep over created_at <= sweepWatermark for any remaining slots.
    const remaining = BATCH_LIMIT - selectedLegacyRows.length;
    let mainCursorConfidence = legacyCursor.confidence;
    let mainCursorCreatedAt = legacyCursor.createdAt;
    let mainCursorId = legacyCursor.id;
    let mainExhausted = false;

    if (remaining > 0) {
      const sweepRows = store.db
        .prepare(
          `SELECT n.id, n.kind, n.title, n.content, n.source, n.confidence, n.created_at,
                  EXISTS(SELECT 1 FROM evidence e WHERE e.node_id = n.id AND e.role = 'owner') AS has_owner_ev
           FROM nodes n
           ${baseEligibleWhere}
             AND n.created_at <= ?
             AND (
               n.confidence < ?
               OR (n.confidence = ? AND n.created_at < ?)
               OR (n.confidence = ? AND n.created_at = ? AND n.id > ?)
             )
           ORDER BY n.confidence DESC, n.created_at DESC, n.id ASC
           LIMIT ?`,
        )
        .all(
          sweepWatermark,
          legacyCursor.confidence,
          legacyCursor.confidence,
          legacyCursor.createdAt,
          legacyCursor.confidence,
          legacyCursor.createdAt,
          legacyCursor.id,
          remaining,
        ) as LegacyRow[];
      for (const r of sweepRows) {
        if (!seenLegacyIds.has(r.id)) {
          selectedLegacyRows.push(r);
          seenLegacyIds.add(r.id);
        }
      }
      if (sweepRows.length === remaining) {
        const last = sweepRows.at(-1)!;
        mainCursorConfidence = last.confidence;
        mainCursorCreatedAt = Number(last.created_at);
        mainCursorId = last.id;
      } else {
        mainExhausted = true;
      }
    }

    if (mainExhausted && !arrivalCursor) {
      // Both main sweep and arrival sweep finished cleanly; wrap around for the next cycle.
      nextLegacyCursor = null;
    } else {
      nextLegacyCursor = {
        confidence: mainCursorConfidence,
        createdAt: mainCursorCreatedAt,
        id: mainCursorId,
        sweepMaxCreatedAt: sweepWatermark,
        arrivalWatermark,
        arrivalCursor,
      };
    }
    void arrivalDone;
  }

  const legacyNodes: TypedConsolidationLegacyNode[] = selectedLegacyRows.map(n => ({
    id: n.id,
    kind: n.kind,
    title: n.title,
    content: n.content,
    source: n.source,
    confidence: n.confidence,
    createdAt: Number(n.created_at),
    hasOwnerEvidence: Boolean(n.has_owner_ev),
  }));


  return { legacyNodes, nextLegacyCursor };
}
