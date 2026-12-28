import type { Automation, BriefingNoiseCounters } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import {
  compareWatermark,
  type MemoryFactCandidate,
  type RoutineDeactivationCandidate,
  routineDeactivationState,
  type RoutineRunCandidate,
  sha256Hex,
  type TaskCandidate,
  type WorkstreamCandidate,
} from './briefing-helpers.js';
import { resolveEffectiveDeliveryPolicy } from './policy.js';
import type {
  BriefingCursorRecord,
  DigestItemRecord,
  ProactivityPreferences,
} from './schema.js';
import type { ProactivityStore } from './store.js';

export function collectBriefingSources(input: {
  s: ProactivityStore;
  ctx: ModuleContext;
  cursor: BriefingCursorRecord;
  prefs: ProactivityPreferences;
  nowMs: number;
  noiseCounters: BriefingNoiseCounters;
}) {
  const { s, ctx, cursor, prefs, nowMs, noiseCounters } = input;
    const allAutos: Automation[] = ctx.has('automations')
      ? ctx.use('automations').list({ includeDisabled: true })
      : [];
    const autoById = new Map(allAutos.map(a => [a.id, a]));

    const routineEffectivePolicy = (a: Automation | undefined, automationId: string | null, topic: string | null) =>
      resolveEffectiveDeliveryPolicy(s, {
        automationId,
        topic: a ? a.topic : topic,
        baseDelivery: a?.delivery ?? 'immediate',
        channelOverride: a?.deliveryChannel ?? 'default',
        sourceKind: 'routine',
        prefs,
        nowMs,
      });

    const isDigestMuted = (item: DigestItemRecord): boolean => {
      if (item.sourceKind === 'routine' || item.automationId) {
        const auto = item.automationId ? autoById.get(item.automationId) : undefined;
        const pol = routineEffectivePolicy(auto, item.automationId, item.topic);
        return pol.mode === 'muted';
      }
      if (item.topic) {
        const pol = resolveEffectiveDeliveryPolicy(s, {
          topic: item.topic,
          baseDelivery: 'immediate',
          sourceKind: item.sourceKind,
          prefs,
          nowMs,
        });
        return pol.mode === 'muted';
      }
      return false;
    };

    const tasksTopicMuted =
      resolveEffectiveDeliveryPolicy(s, {
        topic: 'tasks',
        baseDelivery: 'immediate',
        sourceKind: 'task',
        prefs,
        nowMs,
      }).mode === 'muted';

    // 1. Digest items (from proactivity.sqlite), filtering out currently muted items (H1).
    const allPendingDigests = s.listPendingDigestItems(500);
    const nonMutedDigests = allPendingDigests.filter(item => !isDigestMuted(item));

    // 2. Background tasks (strictly via TaskApi) — deterministic ASC composite-cursor pagination (H7, M2).
    const taskCandidates: TaskCandidate[] = [];
    const taskSilentHashes: Record<string, string> = {};
    let taskLeadingMs = cursor.taskWatermarkMs;
    let taskLeadingId = cursor.taskWatermarkId;
    let taskTrailingWatermark: { ms: number; id: string } | null = null;
    if (ctx.has('task')) {
      const taskApi = ctx.use('task');
      // 2a. Active tasks (`queued` / `running`): only report if status changed vs previous snapshot.
      const activeTasks = taskApi.listTasksForBriefing({ onlyActive: true, limit: 200 });
      for (const t of activeTasks) {
        const ts = t.endedAt ?? t.startedAt ?? t.createdAt;
        const statusHash = sha256Hex([t.status, t.resultSummary ?? null, t.error ?? null]);
        const prevHash = cursor.snapshotHashes.tasks[t.id];
        if (!tasksTopicMuted && prevHash !== undefined && prevHash !== statusHash) {
          if (taskCandidates.length < 50) {
            taskCandidates.push({
              entry: {
                taskId: t.id,
                description: t.description.slice(0, 500),
                status: t.status,
                summary: t.resultSummary ? t.resultSummary.slice(0, 1_000) : null,
                error: t.error ? t.error.slice(0, 1_000) : null,
                updatedAt: new Date(ts).toISOString(),
              },
              isTerminal: false,
              ts,
              id: t.id,
              statusHash,
            });
          }
        } else {
          noiseCounters.activeTasksUnchanged += 1;
          if (prevHash === undefined || prevHash === statusHash) {
            taskSilentHashes[t.id] = statusHash;
          }
        }
      }

      // 2b. Terminal tasks paginated strictly ASC from (taskWatermarkMs, taskWatermarkId).
      let pageSinceMs = cursor.taskWatermarkMs;
      let pageAfterId = cursor.taskWatermarkId;
      let reachedEnd = false;
      for (let page = 0; page < 20 && taskCandidates.length < 50; page++) {
        const batch = taskApi.listTasksForBriefing({
          sinceMs: pageSinceMs,
          afterId: pageAfterId,
          includeActive: false,
          order: 'asc',
          limit: 100,
        });
        if (batch.length === 0) {
          reachedEnd = true;
          break;
        }
        let stoppedEarly = false;
        for (const t of batch) {
          const ts = t.endedAt ?? t.startedAt ?? t.createdAt;
          const statusHash = sha256Hex([t.status, t.resultSummary ?? null, t.error ?? null]);
          const prevHash = cursor.snapshotHashes.tasks[t.id];
          pageSinceMs = ts;
          pageAfterId = t.id;

          const alreadyHandled = s.wasTaskHandled(t.id);
          if (tasksTopicMuted || alreadyHandled || prevHash === statusHash) {
            if (taskCandidates.length === 0) {
              taskLeadingMs = ts;
              taskLeadingId = t.id;
              taskSilentHashes[t.id] = statusHash;
            }
            continue;
          }

          if (taskCandidates.length < 50) {
            taskCandidates.push({
              entry: {
                taskId: t.id,
                description: t.description.slice(0, 500),
                status: t.status,
                summary: t.resultSummary ? t.resultSummary.slice(0, 1_000) : null,
                error: t.error ? t.error.slice(0, 1_000) : null,
                updatedAt: new Date(ts).toISOString(),
              },
              isTerminal: true,
              ts,
              id: t.id,
              statusHash,
            });
          } else {
            stoppedEarly = true;
            break;
          }
        }
        if (stoppedEarly || batch.length < 100) {
          if (!stoppedEarly) reachedEnd = true;
          break;
        }
      }
      if (reachedEnd && compareWatermark(pageSinceMs, pageAfterId, taskLeadingMs, taskLeadingId) > 0) {
        taskTrailingWatermark = { ms: pageSinceMs, id: pageAfterId };
      }
    }

    // 3. Routines & event decisions (strictly via AutomationsApi) — deterministic ASC pagination (H1, H7, M4, M6).
    const routineRunCandidates: RoutineRunCandidate[] = [];
    const routineDeactCandidates: RoutineDeactivationCandidate[] = [];
    const routineSilentStates: Record<string, string> = {};
    let runLeadingMs = cursor.routineRunWatermarkMs;
    let runLeadingId = cursor.routineRunWatermarkId;
    let runTrailingWatermark: { ms: number; id: string } | null = null;
    let decisionWmMs = cursor.routineDecisionWatermarkMs;
    let decisionWmId = cursor.routineDecisionWatermarkId;

    if (ctx.has('automations')) {
      const autoApi = ctx.use('automations');

      let pageSinceMs = cursor.routineRunWatermarkMs;
      let pageAfterId = cursor.routineRunWatermarkId;
      let reachedEnd = false;
      for (let page = 0; page < 50 && routineRunCandidates.length < 50; page++) {
        const batch = autoApi.runs({
          sinceMs: pageSinceMs,
          afterId: pageAfterId,
          excludeRunning: true,
          order: 'asc',
          limit: 200,
        });
        if (batch.length === 0) {
          reachedEnd = true;
          break;
        }
        let stoppedEarly = false;
        for (const r of batch) {
          const tsRaw = r.finishedAt ?? r.startedAt;
          const ts = Date.parse(tsRaw);
          if (!Number.isFinite(ts)) continue;
          pageSinceMs = ts;
          pageAfterId = r.id;

          if (r.status === 'silent') {
            noiseCounters.silentRoutineRuns += 1;
            if (routineRunCandidates.length === 0) {
              runLeadingMs = ts;
              runLeadingId = r.id;
            }
            continue;
          }
          if (r.status === 'skipped') {
            noiseCounters.skippedRoutineRuns += 1;
            if (routineRunCandidates.length === 0) {
              runLeadingMs = ts;
              runLeadingId = r.id;
            }
            continue;
          }
          if (r.status !== 'succeeded' && r.status !== 'failed') {
            continue;
          }

          const auto = autoById.get(r.automationId);
          const pol = routineEffectivePolicy(auto, r.automationId, auto?.topic ?? null);
          // Exclude runs already handled by gate (delivered, buffered_digest, suppressed_muted, pending)
          // or present in digest_items (any status: pending, included, expired, dropped),
          // OR whose routine is currently muted (H1 + M4).
          if (s.wasRoutineRunHandled(r.automationId, r.id) || pol.mode === 'muted') {
            if (routineRunCandidates.length === 0) {
              runLeadingMs = ts;
              runLeadingId = r.id;
            }
            continue;
          }

          if (routineRunCandidates.length < 50) {
            routineRunCandidates.push({
              entry: {
                runId: r.id,
                automationId: r.automationId,
                automationName: (auto?.name ?? r.automationId).slice(0, 200),
                status: r.status,
                summary: r.summary ? r.summary.slice(0, 1_000) : null,
                error:
                  r.status === 'failed'
                    ? (r.error ? r.error.slice(0, 1_000) : (r.reason?.slice(0, 1_000) ?? null))
                    : null,
                finishedAt: new Date(ts).toISOString(),
              },
              ts,
              id: r.id,
              channel: pol.channel,
              target: auto?.deliveryTarget ?? null,
            });
          } else {
            stoppedEarly = true;
            break;
          }
        }
        if (stoppedEarly || batch.length < 200) {
          if (!stoppedEarly) reachedEnd = true;
          break;
        }
      }
      if (reachedEnd && compareWatermark(pageSinceMs, pageAfterId, runLeadingMs, runLeadingId) > 0) {
        runTrailingWatermark = { ms: pageSinceMs, id: pageAfterId };
      }

      // Paginate event decisions ASC to track dropped noise cleanly.
      for (let page = 0; page < 20; page++) {
        const decisions = autoApi.eventDecisions({
          sinceMs: decisionWmMs,
          afterId: decisionWmId,
          order: 'asc',
          limit: 200,
        });
        if (decisions.length === 0) break;
        for (const d of decisions) {
          const ts = Date.parse(d.decidedAt);
          if (Number.isFinite(ts) && compareWatermark(ts, d.id, decisionWmMs, decisionWmId) > 0) {
            decisionWmMs = ts;
            decisionWmId = d.id;
          }
          if (d.decision === 'dropped') {
            noiseCounters.droppedEventDecisions += 1;
          }
        }
        if (decisions.length < 200) break;
      }

      // Bounded routine deactivations (H1 + H7 + M6: track disabledAt, persist reactivations even on silent checks).
      const sortedAutos = [...allAutos].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
      for (const a of sortedAutos) {
        const curState = routineDeactivationState(a);
        const prevState = cursor.snapshotHashes.routines[a.id] ?? '';
        if (curState === '') {
          // Enabled or cleared bounded deactivation -> always persist cleared state even on silent briefing (M6).
          routineSilentStates[a.id] = '';
          continue;
        }
        if (prevState === curState) continue;

        const pol = routineEffectivePolicy(a, a.id, a.topic ?? null);
        if (pol.mode === 'muted') {
          // Hard mute suppresses deactivation reporting too (H1).
          routineSilentStates[a.id] = curState;
          continue;
        }
        if (routineDeactCandidates.length < 50) {
          routineDeactCandidates.push({
            entry: {
              automationId: a.id,
              automationName: a.name.slice(0, 200),
              disabledReason: a.disabledReason!,
              disabledAt: a.disabledAt ?? null,
            },
            state: curState,
            channel: pol.channel,
            target: a.deliveryTarget ?? null,
          });
        }
      }
    }

    // 4. Typed memory workstreams & recent facts (strictly via MemoryApi) — deterministic ASC pagination (H7).
    const workstreamCandidates: WorkstreamCandidate[] = [];
    const workstreamSilentHashes: Record<string, string> = {};
    let wsLeadingMs = cursor.memoryRecordWatermarkMs;
    let wsLeadingPath = cursor.memoryRecordWatermarkPath;
    let wsTrailingWatermark: { ms: number; path: string } | null = null;

    const memoryFactCandidates: MemoryFactCandidate[] = [];
    const factLeadingMs = cursor.memoryFactWatermarkMs;
    const factLeadingId = cursor.memoryFactWatermarkId;
    let factTrailingWatermark: { ms: number; id: string } | null = null;

    if (ctx.has('memory')) {
      const memApi = ctx.use('memory');

      let wsPageMs = cursor.memoryRecordWatermarkMs;
      let wsPagePath = cursor.memoryRecordWatermarkPath;
      let wsReachedEnd = false;
      for (let page = 0; page < 20 && workstreamCandidates.length < 50; page++) {
        const batch = memApi.listRecords({
          type: 'workstream',
          updatedAfterMs: wsPageMs,
          afterPath: wsPagePath,
          order: 'asc',
          limit: 50,
        });
        if (batch.length === 0) {
          wsReachedEnd = true;
          break;
        }
        let stoppedEarly = false;
        for (const w of batch) {
          const ts = Date.parse(w.updatedAt);
          if (!Number.isFinite(ts)) continue;
          wsPageMs = ts;
          wsPagePath = w.path;
          const wsHash = sha256Hex([w.lifecycleStatus, w.goal ?? null, w.summary ?? null]);
          if (cursor.snapshotHashes.workstreams[w.path] === wsHash) {
            if (workstreamCandidates.length === 0) {
              wsLeadingMs = ts;
              wsLeadingPath = w.path;
              workstreamSilentHashes[w.path] = wsHash;
            }
            continue;
          }
          if (workstreamCandidates.length < 50) {
            workstreamCandidates.push({
              entry: {
                path: w.path,
                name: w.name.slice(0, 200),
                lifecycleStatus: w.lifecycleStatus,
                goal: w.goal ? w.goal.slice(0, 500) : null,
                summary: w.summary ? w.summary.slice(0, 500) : null,
                updatedAt: w.updatedAt,
              },
              ts,
              path: w.path,
              wsHash,
            });
          } else {
            stoppedEarly = true;
            break;
          }
        }
        if (stoppedEarly || batch.length < 50) {
          if (!stoppedEarly) wsReachedEnd = true;
          break;
        }
      }
      if (wsReachedEnd && compareWatermark(wsPageMs, wsPagePath, wsLeadingMs, wsLeadingPath) > 0) {
        wsTrailingWatermark = { ms: wsPageMs, path: wsPagePath };
      }

      const recentFacts = memApi.listRecentFacts({
        types: ['workstream', 'world', 'user_profile', 'behavior'],
        statuses: ['active', 'superseded', 'forgotten'],
        updatedAfterMs: cursor.memoryFactWatermarkMs,
        afterId: cursor.memoryFactWatermarkId,
        order: 'asc',
        limit: 50,
      });
      for (const f of recentFacts) {
        const ts = Date.parse(f.updatedAt);
        if (!Number.isFinite(ts)) continue;
        memoryFactCandidates.push({
          entry: {
            id: f.id,
            recordPath: f.recordPath,
            type: f.type,
            status: f.status,
            fact: f.fact.slice(0, 1_000),
            date: f.date,
            updatedAt: f.updatedAt,
          },
          ts,
          id: f.id,
        });
      }
      if (recentFacts.length < 50 && memoryFactCandidates.length > 0) {
        const last = memoryFactCandidates[memoryFactCandidates.length - 1]!;
        factTrailingWatermark = { ms: last.ts, id: last.id };
      }
    }


  return {
    nonMutedDigests,
    taskCandidates,
    taskSilentHashes,
    taskLeadingMs,
    taskLeadingId,
    taskTrailingWatermark,
    routineRunCandidates,
    routineDeactCandidates,
    routineSilentStates,
    runLeadingMs,
    runLeadingId,
    runTrailingWatermark,
    decisionWmMs,
    decisionWmId,
    workstreamCandidates,
    workstreamSilentHashes,
    wsLeadingMs,
    wsLeadingPath,
    wsTrailingWatermark,
    memoryFactCandidates,
    factLeadingMs,
    factLeadingId,
    factTrailingWatermark,
  };
}
