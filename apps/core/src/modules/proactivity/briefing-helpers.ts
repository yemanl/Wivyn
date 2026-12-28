import { createHash } from 'node:crypto';
import type {
  Automation,
  BriefingDigestEntry,
  BriefingKind,
  BriefingMemoryFactChange,
  BriefingNoiseCounters,
  BriefingRoutineDeactivation,
  BriefingRoutineRunChange,
  BriefingSections,
  BriefingTaskChange,
  BriefingWorkstreamChange,
  DeliveryChannel,
} from '@wivyn/protocol';
import { canonical } from '../../runtime/mind-store.js';
import {
  expandChannel,
  sanitizeOutreachText,
} from './policy.js';
import {
  type BriefingCursorRecord,
  type BriefingSnapshotHashes,
  DIGEST_MAX_ITEMS_PER_BRIEFING,
  MAX_BRIEFING_RENDERED_CHARS,
} from './schema.js';

export function sha256Hex(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

export function isBoundedDeactivationReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  return reason === 'expired' || reason === 'max_runs_reached' || reason.startsWith('until_');
}

export function routineDeactivationState(a: Automation): string {
  if (a.enabled || !isBoundedDeactivationReason(a.disabledReason)) return '';
  return `${a.disabledReason}|${a.disabledAt ?? ''}`;
}

export function briefingTitle(kind: BriefingKind): string {
  if (kind === 'morning') return 'Morning Briefing';
  if (kind === 'evening') return 'Evening Briefing';
  return 'Briefing';
}

export function compareWatermark(aMs: number, aId: string, bMs: number, bId: string): number {
  if (aMs !== bMs) return aMs - bMs;
  if (aId < bId) return -1;
  if (aId > bId) return 1;
  return 0;
}

export function renderBriefingTextUncapped(kind: BriefingKind, sections: BriefingSections): string {
  const lines: string[] = [`# ${briefingTitle(kind)}`];

  if (sections.digestItems.length > 0) {
    lines.push('', '## Digest');
    const grouped = new Map<string, BriefingDigestEntry[]>();
    for (const item of sections.digestItems) {
      const group = item.topic ?? item.sourceKind;
      const list = grouped.get(group) ?? [];
      list.push(item);
      grouped.set(group, list);
    }
    for (const [group, items] of grouped) {
      lines.push(`### ${group}`);
      for (const item of items) {
        const snippet = item.summary && item.summary !== item.title ? `: ${item.summary}` : '';
        lines.push(`- ${item.title}${snippet}`.slice(0, 320));
      }
    }
  }

  if (sections.taskChanges.length > 0) {
    lines.push('', '## Background Tasks');
    for (const task of sections.taskChanges) {
      const detail = task.error ? ` — error: ${task.error}` : task.summary ? ` — ${task.summary}` : '';
      lines.push(`- [${task.status}] ${task.description}${detail}`.slice(0, 320));
    }
  }

  if (sections.routineRuns.length > 0 || sections.routineDeactivations.length > 0) {
    lines.push('', '## Routines');
    for (const run of sections.routineRuns) {
      const detail = run.error ? ` — error: ${run.error}` : run.summary ? ` — ${run.summary}` : '';
      lines.push(`- [${run.status}] ${run.automationName}${detail}`.slice(0, 320));
    }
    for (const deact of sections.routineDeactivations) {
      lines.push(`- [deactivated: ${deact.disabledReason}] ${deact.automationName}`.slice(0, 320));
    }
  }

  if (sections.workstreams.length > 0 || sections.memoryFacts.length > 0) {
    lines.push('', '## Memory & Workstreams');
    for (const ws of sections.workstreams) {
      const summary = ws.summary ?? ws.goal ?? '';
      const suffix = summary ? ` — ${summary}` : '';
      lines.push(`- [${ws.lifecycleStatus}] ${ws.name}${suffix}`.slice(0, 320));
    }
    for (const fact of sections.memoryFacts) {
      lines.push(`- (${fact.type}/${fact.status}) ${fact.fact}`.slice(0, 320));
    }
  }

  if (lines.length === 1) {
    lines.push('', 'No new changes since the last briefing.');
  }

  return sanitizeOutreachText(lines.join('\n'));
}

export function fitSectionsToCharBudget(
  kind: BriefingKind,
  candidate: BriefingSections,
  maxChars = MAX_BRIEFING_RENDERED_CHARS,
): { sections: BriefingSections; renderedText: string } {
  const accepted: BriefingSections = {
    digestItems: [],
    taskChanges: [],
    routineRuns: [],
    routineDeactivations: [],
    workstreams: [],
    memoryFacts: [],
    noiseCounters: candidate.noiseCounters,
  };

  let acceptedCount = 0;
  let lastRendered = renderBriefingTextUncapped(kind, accepted);

  const tryAppend = <T>(target: T[], source: readonly T[], cap: number) => {
    for (const item of source) {
      if (target.length >= cap) break;
      target.push(item);
      const trial = renderBriefingTextUncapped(kind, accepted);
      if (trial.length <= maxChars) {
        acceptedCount += 1;
        lastRendered = trial;
      } else if (acceptedCount === 0) {
        // Always make forward progress on a single oversized item.
        acceptedCount += 1;
        lastRendered = `${trial.slice(0, maxChars - 16)}\n… (truncated)`;
        break;
      } else {
        target.pop();
        break;
      }
    }
  };

  tryAppend(accepted.digestItems, candidate.digestItems, DIGEST_MAX_ITEMS_PER_BRIEFING);
  tryAppend(accepted.taskChanges, candidate.taskChanges, 50);
  tryAppend(accepted.routineRuns, candidate.routineRuns, 50);
  tryAppend(accepted.routineDeactivations, candidate.routineDeactivations, 50);
  tryAppend(accepted.workstreams, candidate.workstreams, 50);
  tryAppend(accepted.memoryFacts, candidate.memoryFacts, 50);

  return { sections: accepted, renderedText: lastRendered };
}

export type TaskCandidate = {
  entry: BriefingTaskChange;
  isTerminal: boolean;
  ts: number;
  id: string;
  statusHash: string;
};

export type RoutineRunCandidate = {
  entry: BriefingRoutineRunChange;
  ts: number;
  id: string;
  channel: DeliveryChannel;
  target: string | null;
};

export type RoutineDeactivationCandidate = {
  entry: BriefingRoutineDeactivation;
  state: string;
  channel: DeliveryChannel;
  target: string | null;
};

export type WorkstreamCandidate = {
  entry: BriefingWorkstreamChange;
  ts: number;
  path: string;
  wsHash: string;
};

export type MemoryFactCandidate = {
  entry: BriefingMemoryFactChange;
  ts: number;
  id: string;
};

export type RecipientPlan = {
  recipientKey: string; // 'desktop' | `telegram:${chatId}`
  sections: BriefingSections;
  renderedText: string;
  digestIds: string[];
  taskCount: number;
  routineRunIds: string[];
  routineDeactIds: string[];
  workstreamCount: number;
  memoryFactCount: number;
};

export type PendingBriefingPayload = {
  briefingId: string;
  kind: BriefingKind;
  slotKey: string | null;
  windowStartAt: number;
  windowEndAt: number;
  fingerprint: string;
  noiseCounters: BriefingNoiseCounters;
  baseCursor: BriefingCursorRecord;
  recipientPlans: RecipientPlan[];
  taskMeta: Array<{ isTerminal: boolean; ts: number; id: string; statusHash: string }>;
  taskLeadingWatermark: { ms: number; id: string };
  taskTrailingWatermark: { ms: number; id: string } | null;
  taskSilentHashes: Record<string, string>;
  routineRunMeta: Record<string, { ts: number; id: string }>;
  routineRunLeadingWatermark: { ms: number; id: string };
  routineRunTrailingWatermark: { ms: number; id: string } | null;
  routineRunTotalCandidates: number;
  routineDecisionWatermark: { ms: number; id: string };
  routineDeactStates: Record<string, string>;
  routineSilentStates: Record<string, string>;
  workstreamMeta: Array<{ ts: number; path: string; wsHash: string }>;
  workstreamLeadingWatermark: { ms: number; path: string };
  workstreamTrailingWatermark: { ms: number; path: string } | null;
  workstreamSilentHashes: Record<string, string>;
  memoryFactMeta: Array<{ ts: number; id: string }>;
  memoryFactLeadingWatermark: { ms: number; id: string };
  memoryFactTrailingWatermark: { ms: number; id: string } | null;
};

export function isChannelEligibleForRecipient(
  itemChannel: DeliveryChannel,
  itemTarget: string | null,
  recipient: { kind: 'desktop' } | { kind: 'telegram'; chatId: string },
): boolean {
  if (recipient.kind === 'desktop') {
    return expandChannel(itemChannel).includes('desktop');
  }
  if (!expandChannel(itemChannel).includes('telegram')) return false;
  return itemTarget === null || itemTarget === recipient.chatId;
}

export function sectionsChangeCount(s: BriefingSections): number {
  return (
    s.digestItems.length +
    s.taskChanges.length +
    s.routineRuns.length +
    s.routineDeactivations.length +
    s.workstreams.length +
    s.memoryFacts.length
  );
}

export function buildCursorFromDeliveredPlans(
  payload: PendingBriefingPayload,
  succeededPlans: readonly RecipientPlan[],
  nowMs: number,
): {
  cursor: BriefingCursorRecord;
  deliveredDigestIds: string[];
  mergedSections: BriefingSections;
  mergedRenderedText: string;
} {
  const deliveredDigestIdSet = new Set<string>();
  const digestById = new Map<string, BriefingDigestEntry>();
  const routineRunById = new Map<string, BriefingRoutineRunChange>();
  const routineDeactById = new Map<string, BriefingRoutineDeactivation>();

  let minTaskCount = Infinity;
  let minWorkstreamCount = Infinity;
  let minFactCount = Infinity;

  for (const plan of succeededPlans) {
    for (const id of plan.digestIds) deliveredDigestIdSet.add(id);
    for (const d of plan.sections.digestItems) {
      if (!digestById.has(d.id)) digestById.set(d.id, d);
    }
    for (const r of plan.sections.routineRuns) {
      if (!routineRunById.has(r.runId)) routineRunById.set(r.runId, r);
    }
    for (const d of plan.sections.routineDeactivations) {
      if (!routineDeactById.has(d.automationId)) routineDeactById.set(d.automationId, d);
    }
    if (plan.taskCount < minTaskCount) minTaskCount = plan.taskCount;
    if (plan.workstreamCount < minWorkstreamCount) minWorkstreamCount = plan.workstreamCount;
    if (plan.memoryFactCount < minFactCount) minFactCount = plan.memoryFactCount;
  }

  const deliveredTaskCount = Number.isFinite(minTaskCount) ? minTaskCount : 0;
  const deliveredWorkstreamCount = Number.isFinite(minWorkstreamCount) ? minWorkstreamCount : 0;
  const deliveredFactCount = Number.isFinite(minFactCount) ? minFactCount : 0;

  const base = payload.baseCursor;
  const nextHashes: BriefingSnapshotHashes = {
    tasks: { ...base.snapshotHashes.tasks, ...payload.taskSilentHashes },
    routines: { ...base.snapshotHashes.routines, ...payload.routineSilentStates },
    workstreams: { ...base.snapshotHashes.workstreams, ...payload.workstreamSilentHashes },
  };

  // Tasks watermark & snapshot hashes: advance ONLY through actually delivered tasks.
  let taskWmMs = payload.taskLeadingWatermark.ms;
  let taskWmId = payload.taskLeadingWatermark.id;
  for (let i = 0; i < deliveredTaskCount && i < payload.taskMeta.length; i++) {
    const meta = payload.taskMeta[i]!;
    nextHashes.tasks[meta.id] = meta.statusHash;
    if (meta.isTerminal && compareWatermark(meta.ts, meta.id, taskWmMs, taskWmId) > 0) {
      taskWmMs = meta.ts;
      taskWmId = meta.id;
    }
  }
  if (deliveredTaskCount === payload.taskMeta.length && payload.taskTrailingWatermark) {
    if (
      compareWatermark(
        payload.taskTrailingWatermark.ms,
        payload.taskTrailingWatermark.id,
        taskWmMs,
        taskWmId,
      ) > 0
    ) {
      taskWmMs = payload.taskTrailingWatermark.ms;
      taskWmId = payload.taskTrailingWatermark.id;
    }
  }

  // Routine runs watermark: advance ONLY through the delivered prefix!
  let runWmMs = payload.routineRunLeadingWatermark.ms;
  let runWmId = payload.routineRunLeadingWatermark.id;
  const allCandidateRunIds = Object.keys(payload.routineRunMeta);
  let allRunsDelivered = true;
  for (const runId of allCandidateRunIds) {
    if (!routineRunById.has(runId)) {
      allRunsDelivered = false;
      break;
    }
    const meta = payload.routineRunMeta[runId]!;
    if (compareWatermark(meta.ts, meta.id, runWmMs, runWmId) > 0) {
      runWmMs = meta.ts;
      runWmId = meta.id;
    }
  }
  if (allRunsDelivered && payload.routineRunTrailingWatermark) {
    if (
      compareWatermark(
        payload.routineRunTrailingWatermark.ms,
        payload.routineRunTrailingWatermark.id,
        runWmMs,
        runWmId,
      ) > 0
    ) {
      runWmMs = payload.routineRunTrailingWatermark.ms;
      runWmId = payload.routineRunTrailingWatermark.id;
    }
  }

  // Routine deactivations: persist ONLY deactivations actually delivered!
  for (const autoId of routineDeactById.keys()) {
    const state = payload.routineDeactStates[autoId];
    if (state !== undefined) {
      nextHashes.routines[autoId] = state;
    }
  }

  // Workstreams watermark & hashes: advance ONLY through delivered workstreams.
  let wsWmMs = payload.workstreamLeadingWatermark.ms;
  let wsWmPath = payload.workstreamLeadingWatermark.path;
  for (let i = 0; i < deliveredWorkstreamCount && i < payload.workstreamMeta.length; i++) {
    const meta = payload.workstreamMeta[i]!;
    nextHashes.workstreams[meta.path] = meta.wsHash;
    if (compareWatermark(meta.ts, meta.path, wsWmMs, wsWmPath) > 0) {
      wsWmMs = meta.ts;
      wsWmPath = meta.path;
    }
  }
  if (deliveredWorkstreamCount === payload.workstreamMeta.length && payload.workstreamTrailingWatermark) {
    if (
      compareWatermark(
        payload.workstreamTrailingWatermark.ms,
        payload.workstreamTrailingWatermark.path,
        wsWmMs,
        wsWmPath,
      ) > 0
    ) {
      wsWmMs = payload.workstreamTrailingWatermark.ms;
      wsWmPath = payload.workstreamTrailingWatermark.path;
    }
  }

  // Memory facts watermark: advance ONLY through delivered facts.
  let factWmMs = payload.memoryFactLeadingWatermark.ms;
  let factWmId = payload.memoryFactLeadingWatermark.id;
  for (let i = 0; i < deliveredFactCount && i < payload.memoryFactMeta.length; i++) {
    const meta = payload.memoryFactMeta[i]!;
    if (compareWatermark(meta.ts, meta.id, factWmMs, factWmId) > 0) {
      factWmMs = meta.ts;
      factWmId = meta.id;
    }
  }
  if (deliveredFactCount === payload.memoryFactMeta.length && payload.memoryFactTrailingWatermark) {
    if (
      compareWatermark(
        payload.memoryFactTrailingWatermark.ms,
        payload.memoryFactTrailingWatermark.id,
        factWmMs,
        factWmId,
      ) > 0
    ) {
      factWmMs = payload.memoryFactTrailingWatermark.ms;
      factWmId = payload.memoryFactTrailingWatermark.id;
    }
  }

  // Build merged sections for briefing record (bounded by protocol limits <= 50 each).
  const representativePlan = succeededPlans[0]!;
  const mergedSections: BriefingSections = {
    digestItems: [...digestById.values()].slice(0, DIGEST_MAX_ITEMS_PER_BRIEFING),
    taskChanges: representativePlan.sections.taskChanges.slice(0, deliveredTaskCount),
    routineRuns: [...routineRunById.values()].slice(0, 50),
    routineDeactivations: [...routineDeactById.values()].slice(0, 50),
    workstreams: representativePlan.sections.workstreams.slice(0, deliveredWorkstreamCount),
    memoryFacts: representativePlan.sections.memoryFacts.slice(0, deliveredFactCount),
    noiseCounters: payload.noiseCounters,
  };

  const mergedRenderedText =
    succeededPlans.length === 1
      ? representativePlan.renderedText
      : renderBriefingTextUncapped(payload.kind, mergedSections).slice(0, MAX_BRIEFING_RENDERED_CHARS);

  const cursor: BriefingCursorRecord = {
    key: 'default',
    lastBriefingId: payload.briefingId,
    lastDeliveredFingerprint: payload.fingerprint,
    lastCheckedAt: nowMs,
    lastDeliveredAt: nowMs,
    taskWatermarkMs: taskWmMs,
    taskWatermarkId: taskWmId,
    routineRunWatermarkMs: runWmMs,
    routineRunWatermarkId: runWmId,
    routineDecisionWatermarkMs: payload.routineDecisionWatermark.ms,
    routineDecisionWatermarkId: payload.routineDecisionWatermark.id,
    memoryRecordWatermarkMs: wsWmMs,
    memoryRecordWatermarkPath: wsWmPath,
    memoryFactWatermarkMs: factWmMs,
    memoryFactWatermarkId: factWmId,
    snapshotHashes: nextHashes,
    updatedAt: nowMs,
  };

  return {
    cursor,
    deliveredDigestIds: [...deliveredDigestIdSet],
    mergedSections,
    mergedRenderedText,
  };
}
