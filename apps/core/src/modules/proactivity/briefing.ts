import { createHash, randomUUID } from 'node:crypto';
import type {
  Briefing,
  BriefingDigestEntry,
  BriefingKind,
  BriefingMemoryFactChange,
  BriefingRoutineDeactivation,
  BriefingRoutineRunChange,
  BriefingSections,
  BriefingTaskChange,
  BriefingWorkstreamChange,
} from '@wivyn/protocol';
import { canonical } from '../../runtime/mind-store.js';
import type { ModuleContext } from '../../runtime/module.js';
import { type ProactivityGate, sanitizeOutreachObject, sanitizeOutreachText } from './gate.js';
import {
  BRIEFING_CATCHUP_WINDOW_MS,
  type BriefingCursorRecord,
  type BriefingSnapshotHashes,
  DIGEST_MAX_ITEMS_PER_BRIEFING,
  MAX_BRIEFING_RENDERED_CHARS,
} from './schema.js';
import type { ProactivityStore } from './store.js';
import { isInQuietHours, localDateKeyInTimeZone, slotScheduledMsInTimeZone } from './time.js';

function sha256Hex(value: unknown): string {
  return createHash('sha256').update(canonical(value)).digest('hex');
}

function isBoundedDeactivationReason(reason: string | null | undefined): boolean {
  if (!reason) return false;
  return reason === 'expired' || reason === 'max_runs_reached' || reason.startsWith('until_');
}

function briefingTitle(kind: BriefingKind): string {
  if (kind === 'morning') return 'Morning Briefing';
  if (kind === 'evening') return 'Evening Briefing';
  return 'Briefing';
}

function renderBriefingText(kind: BriefingKind, sections: BriefingSections): string {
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

  const sanitized = sanitizeOutreachText(lines.join('\n'));
  if (sanitized.length <= MAX_BRIEFING_RENDERED_CHARS) return sanitized;
  return `${sanitized.slice(0, MAX_BRIEFING_RENDERED_CHARS - 16)}\n… (truncated)`;
}

export function createBriefingEngine(
  store: () => ProactivityStore,
  gate: () => ProactivityGate,
  ctx: ModuleContext,
  emitBriefing: (briefing: Briefing) => void,
) {
  let serialChain = Promise.resolve();

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = serialChain.catch(() => {}).then(fn);
    serialChain = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  async function generateBriefingInternal(options?: {
    kind?: BriefingKind | undefined;
    slotKey?: string | null | undefined;
    force?: boolean | undefined;
    deliver?: boolean | undefined;
  }): Promise<Briefing> {
    const s = store();
    const nowMs = ctx.now();
    const kind: BriefingKind = options?.kind ?? 'on_demand';
    const slotKey = options?.slotKey ?? null;
    const force = Boolean(options?.force);
    const deliver = options?.deliver ?? (kind !== 'on_demand');

    // Expire stale pending digest items (> 7 days old) before assembly.
    s.expireOldDigestItems(nowMs);

    const cursor = s.getBriefingCursor('default');
    const windowStartAt = cursor.lastDeliveredAt ?? cursor.lastCheckedAt;
    const nextHashes: BriefingSnapshotHashes = {
      tasks: { ...cursor.snapshotHashes.tasks },
      routines: { ...cursor.snapshotHashes.routines },
      workstreams: { ...cursor.snapshotHashes.workstreams },
    };

    const noiseCounters = {
      silentRoutineRuns: 0,
      skippedRoutineRuns: 0,
      droppedEventDecisions: 0,
      activeTasksUnchanged: 0,
    };

    // 1. Digest items (from proactivity.sqlite).
    const pendingDigests = s.listPendingDigestItems(DIGEST_MAX_ITEMS_PER_BRIEFING);
    const digestEntries: BriefingDigestEntry[] = pendingDigests.map(item => ({
      id: item.id,
      sourceKind: item.sourceKind,
      sourceId: item.sourceId,
      topic: item.topic,
      title: item.title,
      summary: item.summary,
      reason: item.reason,
      createdAt: item.createdAt,
    }));
    const digestRoutineRunIds = new Set(
      pendingDigests.filter(d => d.sourceKind === 'routine').map(d => d.sourceId),
    );

    // 2. Background tasks (strictly via TaskApi).
    let maxTaskTs = cursor.taskWatermarkMs;
    const taskChanges: BriefingTaskChange[] = [];
    if (ctx.has('task')) {
      const tasks = ctx.use('task').listTasksForBriefing({
        sinceMs: cursor.taskWatermarkMs,
        includeActive: true,
        limit: 100,
      });
      for (const t of tasks) {
        const ts = t.endedAt ?? t.startedAt ?? t.createdAt;
        const statusHash = sha256Hex([t.status, t.resultSummary ?? null, t.error ?? null]);
        const prevHash = cursor.snapshotHashes.tasks[t.id];
        const isTerminal = t.status === 'finished' || t.status === 'failed' || t.status === 'stopped';
        if (isTerminal) {
          if (ts > maxTaskTs) maxTaskTs = ts;
          if (ts > cursor.taskWatermarkMs && prevHash !== statusHash) {
            if (taskChanges.length < 50) {
              taskChanges.push({
                taskId: t.id,
                description: t.description.slice(0, 500),
                status: t.status,
                summary: t.resultSummary ? t.resultSummary.slice(0, 1_000) : null,
                error: t.error ? t.error.slice(0, 1_000) : null,
                updatedAt: new Date(ts).toISOString(),
              });
            }
          }
        } else {
          // Active (`queued` / `running`): only count as a change if status changed vs previous snapshot.
          if (prevHash !== undefined && prevHash !== statusHash) {
            if (ts > maxTaskTs) maxTaskTs = ts;
            if (taskChanges.length < 50) {
              taskChanges.push({
                taskId: t.id,
                description: t.description.slice(0, 500),
                status: t.status,
                summary: t.resultSummary ? t.resultSummary.slice(0, 1_000) : null,
                error: t.error ? t.error.slice(0, 1_000) : null,
                updatedAt: new Date(ts).toISOString(),
              });
            }
          } else {
            noiseCounters.activeTasksUnchanged += 1;
          }
        }
        nextHashes.tasks[t.id] = statusHash;
      }
    }

    // 3. Routines & event decisions (strictly via AutomationsApi).
    let maxRunTs = cursor.routineRunWatermarkMs;
    let maxNoiseRunTs = cursor.routineRunWatermarkMs;
    let maxDecisionTs = cursor.routineDecisionWatermarkMs;
    const routineRuns: BriefingRoutineRunChange[] = [];
    const routineDeactivations: BriefingRoutineDeactivation[] = [];
    if (ctx.has('automations')) {
      const autoApi = ctx.use('automations');
      const allAutos = autoApi.list({ includeDisabled: true });
      const autoNames = new Map(allAutos.map(a => [a.id, a.name]));

      const runs = autoApi.runs({ sinceMs: cursor.routineRunWatermarkMs, limit: 200 });
      for (const r of runs) {
        const tsRaw = r.finishedAt ?? r.startedAt;
        const ts = Date.parse(tsRaw);
        if (!Number.isFinite(ts)) continue;
        if (r.status === 'running') continue;

        if (r.status === 'silent') {
          noiseCounters.silentRoutineRuns += 1;
          if (ts > maxNoiseRunTs) maxNoiseRunTs = ts;
          if (ts > maxRunTs) maxRunTs = ts;
          continue;
        }
        if (r.status === 'skipped') {
          noiseCounters.skippedRoutineRuns += 1;
          if (ts > maxNoiseRunTs) maxNoiseRunTs = ts;
          if (ts > maxRunTs) maxRunTs = ts;
          continue;
        }

        if (ts > maxRunTs) maxRunTs = ts;

        if (r.status === 'succeeded') {
          if (s.wasRoutineRunDelivered(r.automationId, r.id)) {
            if (ts > maxNoiseRunTs) maxNoiseRunTs = ts;
            continue;
          }
          if (digestRoutineRunIds.has(r.id)) {
            continue;
          }
          if (routineRuns.length < 50) {
            routineRuns.push({
              runId: r.id,
              automationId: r.automationId,
              automationName: (autoNames.get(r.automationId) ?? r.automationId).slice(0, 200),
              status: 'succeeded',
              summary: r.summary ? r.summary.slice(0, 1_000) : null,
              error: null,
              finishedAt: new Date(ts).toISOString(),
            });
          }
        } else if (r.status === 'failed') {
          if (digestRoutineRunIds.has(r.id)) {
            continue;
          }
          if (routineRuns.length < 50) {
            routineRuns.push({
              runId: r.id,
              automationId: r.automationId,
              automationName: (autoNames.get(r.automationId) ?? r.automationId).slice(0, 200),
              status: 'failed',
              summary: r.summary ? r.summary.slice(0, 1_000) : null,
              error: r.error ? r.error.slice(0, 1_000) : (r.reason?.slice(0, 1_000) ?? null),
              finishedAt: new Date(ts).toISOString(),
            });
          }
        }
      }

      const decisions = autoApi.eventDecisions({
        sinceMs: cursor.routineDecisionWatermarkMs,
        limit: 200,
      });
      for (const d of decisions) {
        const ts = Date.parse(d.decidedAt);
        if (Number.isFinite(ts) && ts > maxDecisionTs) maxDecisionTs = ts;
        if (d.decision === 'dropped') {
          noiseCounters.droppedEventDecisions += 1;
        }
      }

      for (const a of allAutos) {
        const curReason = a.disabledReason ?? '';
        const prevReason = cursor.snapshotHashes.routines[a.id];
        if (isBoundedDeactivationReason(a.disabledReason) && prevReason !== curReason) {
          if (routineDeactivations.length < 50) {
            routineDeactivations.push({
              automationId: a.id,
              automationName: a.name.slice(0, 200),
              disabledReason: a.disabledReason!,
              disabledAt: a.disabledAt ?? null,
            });
          }
        }
        nextHashes.routines[a.id] = curReason;
      }
    }

    // 4. Typed memory workstreams & recent facts (strictly via MemoryApi).
    let maxRecordTs = cursor.memoryRecordWatermarkMs;
    let maxFactTs = cursor.memoryFactWatermarkMs;
    const workstreamChanges: BriefingWorkstreamChange[] = [];
    const memoryFactChanges: BriefingMemoryFactChange[] = [];
    if (ctx.has('memory')) {
      const memApi = ctx.use('memory');
      const workstreams = memApi.listRecords({
        type: 'workstream',
        updatedAfterMs: cursor.memoryRecordWatermarkMs,
        limit: 50,
      });
      for (const w of workstreams) {
        const ts = Date.parse(w.updatedAt);
        if (Number.isFinite(ts) && ts > maxRecordTs) maxRecordTs = ts;
        const wsHash = sha256Hex([w.lifecycleStatus, w.goal ?? null, w.summary ?? null]);
        if (cursor.snapshotHashes.workstreams[w.path] !== wsHash) {
          workstreamChanges.push({
            path: w.path,
            name: w.name.slice(0, 200),
            lifecycleStatus: w.lifecycleStatus,
            goal: w.goal ? w.goal.slice(0, 500) : null,
            summary: w.summary ? w.summary.slice(0, 500) : null,
            updatedAt: w.updatedAt,
          });
        }
        nextHashes.workstreams[w.path] = wsHash;
      }

      const recentFacts = memApi.listRecentFacts({
        types: ['workstream', 'world', 'user_profile', 'behavior'],
        statuses: ['active', 'superseded', 'forgotten'],
        updatedAfterMs: cursor.memoryFactWatermarkMs,
        limit: 50,
      });
      for (const f of recentFacts) {
        const ts = Date.parse(f.updatedAt);
        if (Number.isFinite(ts) && ts > maxFactTs) maxFactTs = ts;
        memoryFactChanges.push({
          id: f.id,
          recordPath: f.recordPath,
          type: f.type,
          status: f.status,
          fact: f.fact.slice(0, 1_000),
          date: f.date,
          updatedAt: f.updatedAt,
        });
      }
    }

    const digestItemCount = digestEntries.length;
    const taskChangeCount = taskChanges.length;
    const routineChangeCount = routineRuns.length + routineDeactivations.length;
    const memoryChangeCount = workstreamChanges.length + memoryFactChanges.length;
    const totalChanges = digestItemCount + taskChangeCount + routineChangeCount + memoryChangeCount;

    const fingerprint = sha256Hex({
      digest: pendingDigests.map(d => d.dedupKey),
      tasks: taskChanges.map(t => [t.taskId, t.status, t.summary, t.error]),
      routineRuns: routineRuns.map(r => [r.runId, r.status, r.summary, r.error]),
      routineDeactivations: routineDeactivations.map(d => [d.automationId, d.disabledReason]),
      workstreams: workstreamChanges.map(w => [w.path, w.lifecycleStatus, w.goal, w.summary]),
      memoryFacts: memoryFactChanges.map(f => [f.id, f.status, f.fact]),
    });

    const briefingId = randomUUID();

    // Silence invariant: emit zero notifications / Telegram messages when nothing changed.
    if (totalChanges === 0 || (!force && fingerprint === cursor.lastDeliveredFingerprint)) {
      const silentBriefing = s.inTransaction(() => {
        const row = s.insertBriefing({
          id: briefingId,
          kind,
          slotKey,
          windowStartAt,
          windowEndAt: nowMs,
          outcome: 'silent_no_changes',
          digestItemCount: 0,
          taskChangeCount: 0,
          routineChangeCount: 0,
          memoryChangeCount: 0,
          fingerprint,
          sections: null,
          renderedText: null,
          deliveryChannels: [],
          createdAt: nowMs,
        });
        const nextCursor: BriefingCursorRecord = {
          ...cursor,
          lastCheckedAt: nowMs,
          routineRunWatermarkMs: Math.max(cursor.routineRunWatermarkMs, maxNoiseRunTs),
          routineDecisionWatermarkMs: Math.max(cursor.routineDecisionWatermarkMs, maxDecisionTs),
          snapshotHashes: {
            ...cursor.snapshotHashes,
            tasks: { ...cursor.snapshotHashes.tasks, ...nextHashes.tasks },
          },
          updatedAt: nowMs,
        };
        s.saveBriefingCursor(nextCursor);
        return row;
      });
      return silentBriefing;
    }

    const rawSections: BriefingSections = {
      digestItems: digestEntries,
      taskChanges,
      routineRuns,
      routineDeactivations,
      workstreams: workstreamChanges,
      memoryFacts: memoryFactChanges,
      noiseCounters,
    };
    const safeSections = sanitizeOutreachObject(rawSections);
    const renderedText = renderBriefingText(kind, safeSections);

    const buildAdvancedCursor = (): BriefingCursorRecord => ({
      key: 'default',
      lastBriefingId: briefingId,
      lastDeliveredFingerprint: fingerprint,
      lastCheckedAt: nowMs,
      lastDeliveredAt: nowMs,
      taskWatermarkMs: Math.max(cursor.taskWatermarkMs, maxTaskTs),
      routineRunWatermarkMs: Math.max(cursor.routineRunWatermarkMs, maxRunTs),
      routineDecisionWatermarkMs: Math.max(cursor.routineDecisionWatermarkMs, maxDecisionTs),
      memoryRecordWatermarkMs: Math.max(cursor.memoryRecordWatermarkMs, maxRecordTs),
      memoryFactWatermarkMs: Math.max(cursor.memoryFactWatermarkMs, maxFactTs),
      snapshotHashes: nextHashes,
      updatedAt: nowMs,
    });

    // Inline on-demand return without pushing desktop/Telegram pings.
    if (!deliver) {
      const briefing = s.inTransaction(() => {
        const row = s.insertBriefing({
          id: briefingId,
          kind,
          slotKey,
          windowStartAt,
          windowEndAt: nowMs,
          outcome: 'delivered',
          digestItemCount,
          taskChangeCount,
          routineChangeCount,
          memoryChangeCount,
          fingerprint,
          sections: safeSections,
          renderedText,
          deliveryChannels: [],
          createdAt: nowMs,
        });
        s.markDigestItemsIncluded(
          pendingDigests.map(d => d.id),
          briefingId,
          nowMs,
        );
        s.saveBriefingCursor(buildAdvancedCursor());
        return row;
      });
      return briefing;
    }

    // Deliver through unified proactivity gate.
    const gateResult = gate().submit({
      dedupKey: slotKey ? `briefing:${slotKey}` : `briefing:${briefingId}`,
      sourceKind: 'briefing',
      sourceId: briefingId,
      topic: 'briefings',
      urgency: 'normal',
      deferInsteadOfDigestOnQuiet: kind !== 'on_demand',
      title: briefingTitle(kind),
      body: renderedText,
      telegramText: renderedText,
      noticeKind: 'briefing',
      noticeEventId: `briefing:${briefingId}`,
    });

    if (gateResult.decision === 'deferred_quiet') {
      // Leave digest_items pending, cursors unchanged, and slot_key unconsumed for retry!
      return {
        id: briefingId,
        kind,
        slotKey: null,
        windowStartAt: new Date(windowStartAt).toISOString(),
        windowEndAt: new Date(nowMs).toISOString(),
        outcome: 'deferred',
        digestItemCount,
        taskChangeCount,
        routineChangeCount,
        memoryChangeCount,
        fingerprint,
        sections: null,
        renderedText: null,
        deliveryChannels: [],
        createdAt: new Date(nowMs).toISOString(),
      };
    }

    if (gateResult.decision !== 'delivered') {
      const outcome = gateResult.decision === 'suppressed_no_channel' ? 'failed' : 'deferred';
      return {
        id: briefingId,
        kind,
        slotKey: null,
        windowStartAt: new Date(windowStartAt).toISOString(),
        windowEndAt: new Date(nowMs).toISOString(),
        outcome,
        digestItemCount,
        taskChangeCount,
        routineChangeCount,
        memoryChangeCount,
        fingerprint,
        sections: null,
        renderedText: null,
        deliveryChannels: [],
        createdAt: new Date(nowMs).toISOString(),
      };
    }

    let briefing = s.inTransaction(() => {
      const row = s.insertBriefing({
        id: briefingId,
        kind,
        slotKey,
        windowStartAt,
        windowEndAt: nowMs,
        outcome: 'delivered',
        digestItemCount,
        taskChangeCount,
        routineChangeCount,
        memoryChangeCount,
        fingerprint,
        sections: safeSections,
        renderedText,
        deliveryChannels: gateResult.approvedChannels,
        createdAt: nowMs,
      });
      s.markDigestItemsIncluded(
        pendingDigests.map(d => d.id),
        briefingId,
        nowMs,
      );
      s.saveBriefingCursor(buildAdvancedCursor());
      return row;
    });

    await gateResult.delivery;

    const finalLedger = s.getLedgerEntry(gateResult.ledgerId);
    if (finalLedger && finalLedger.decision === 'failed') {
      s.updateBriefingDelivery(briefingId, 'failed', []);
      briefing = { ...briefing, outcome: 'failed', deliveryChannels: [] };
    } else if (finalLedger) {
      s.updateBriefingDelivery(briefingId, 'delivered', finalLedger.channelsDelivered);
      briefing = { ...briefing, deliveryChannels: finalLedger.channelsDelivered };
      emitBriefing(briefing);
    } else {
      emitBriefing(briefing);
    }

    return briefing;
  }

  function generateBriefing(options?: {
    kind?: BriefingKind | undefined;
    force?: boolean | undefined;
    deliver?: boolean | undefined;
  }): Promise<Briefing> {
    return enqueue(() => generateBriefingInternal(options));
  }

  function drainDue(): Promise<Briefing[]> {
    return enqueue(async () => {
      const s = store();
      const nowMs = ctx.now();
      const prefs = s.getPreferences();
      const tz = prefs.quietHours.timezone;
      const dateKey = localDateKeyInTimeZone(nowMs, tz);

      const slots: Array<{ kind: 'morning' | 'evening'; minute: number }> = [];
      if (prefs.briefings.morningEnabled) {
        slots.push({ kind: 'morning', minute: prefs.briefings.morningMinute });
      }
      if (prefs.briefings.eveningEnabled) {
        slots.push({ kind: 'evening', minute: prefs.briefings.eveningMinute });
      }

      const results: Briefing[] = [];
      for (const slot of slots) {
        const slotKey = `${slot.kind}:${dateKey}`;
        if (s.hasBriefingSlot(slotKey)) continue;
        const scheduledMs = slotScheduledMsInTimeZone(dateKey, slot.minute, tz);
        const elapsed = nowMs - scheduledMs;
        if (elapsed < 0 || elapsed > BRIEFING_CATCHUP_WINDOW_MS) continue;
        // Quick-check quiet hours before running assembly when scheduled slot would defer.
        if (isInQuietHours(nowMs, prefs.quietHours)) {
          const deferred = await generateBriefingInternal({
            kind: slot.kind,
            slotKey,
            force: false,
            deliver: true,
          });
          results.push(deferred);
          continue;
        }
        const briefing = await generateBriefingInternal({
          kind: slot.kind,
          slotKey,
          force: false,
          deliver: true,
        });
        results.push(briefing);
      }
      return results;
    });
  }

  return {
    generateBriefing,
    drainDue,
  };
}

export type BriefingEngine = ReturnType<typeof createBriefingEngine>;
