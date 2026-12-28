import type { Automation, BriefingNoiseCounters } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import { type Change, routineDeactivationState, sha256Hex } from './briefing-helpers.js';
import { digestRoute, taskRoute } from './policy.js';
import type { Route } from './schema.js';
import type { ProactivityStore } from './store.js';

function routineRoute(a: Automation): Route {
  return {
    sourceKind: 'routine',
    automationId: a.id,
    delivery: a.delivery,
    topic: a.topic,
    channelOverride: a.deliveryChannel,
    deliveryTarget: a.deliveryTarget,
  };
}

/** Page keys are local to one synchronous snapshot. Durable acknowledgments use identity
 * and content version, so later writes can sort before any page boundary. */
export function* collectBriefingSources(
  s: ProactivityStore,
  ctx: ModuleContext,
  count: (route: Route, name: keyof BriefingNoiseCounters) => void,
): Generator<Change> {
  for (let offset = 0; ; offset += 500) {
    const items = s.listPendingDigestItems(500, offset);
    for (const d of items) {
      const { id, sourceKind, sourceId, topic, title, summary, reason, createdAt } = d;
      yield {
        key: `digest:${id}`,
        version: id,
        section: 'digestItems',
        route: digestRoute(d),
        entry: { id, sourceKind, sourceId, topic, title, summary, reason, createdAt },
      };
    }
    if (items.length < 500) break;
  }

  if (ctx.has('task')) {
    for (const active of [true, false]) {
      let sinceMs = 0;
      let afterId = '';
      for (;;) {
        const batch = ctx.use('task').listTasksForBriefing({
          onlyActive: active,
          includeActive: false,
          sinceMs,
          afterId,
          order: 'asc',
          limit: 200,
        });
        for (const t of batch) {
          sinceMs = t.endedAt ?? t.startedAt ?? t.createdAt;
          afterId = t.id;
          const route = taskRoute(ctx, t.outreachOrigin);
          if (!route || (!active && s.wasTaskHandled(t.id))) continue;
          const key = `${active ? 'active' : 'terminal'}:${t.id}`;
          const version = sha256Hex([t.status, t.resultSummary, t.error]);
          const previous = s.version(key);
          if (active && (previous === undefined || previous === version)) {
            if (previous === undefined) s.saveVersion(key, version);
            count(route, 'activeTasksUnchanged');
            continue;
          }
          if (previous === version) continue;
          yield {
            key,
            version,
            route,
            section: 'taskChanges',
            entry: {
              taskId: t.id,
              description: t.description.slice(0, 500),
              status: t.status,
              summary: t.resultSummary,
              error: t.error,
              updatedAt: new Date(sinceMs).toISOString(),
            },
          };
        }
        if (batch.length < 200) break;
      }
    }
  }

  if (ctx.has('automations')) {
    const api = ctx.use('automations');
    let sequence = Number(s.version('runPrefix') ?? 0);
    let prefix = true;
    for (;;) {
      const page = api.completedAfter(sequence);
      for (const item of page) {
        sequence = item.sequence;
        const r = item.run;
        if ((r.status === 'silent' || r.status === 'skipped') && !s.version(`noise:${r.id}`)) {
          const auto = api.get(r.automationId);
          if (auto)
            count(routineRoute(auto), r.status === 'silent' ? 'silentRoutineRuns' : 'skippedRoutineRuns');
          if (!prefix) s.saveVersion(`noise:${r.id}`, 'seen');
        }
        const key = `run:${r.id}`;
        if (
          (r.status !== 'failed' && r.status !== 'succeeded') ||
          s.wasRoutineRunHandled(r.automationId, r.id) ||
          s.version(key) === r.id
        ) {
          if (prefix) s.saveVersion('runPrefix', String(sequence));
          continue;
        }
        const auto = api.get(r.automationId);
        if (!auto) continue;
        prefix = false;
        yield {
          key,
          version: r.id,
          route: routineRoute(auto),
          section: 'routineRuns',
          entry: {
            runId: r.id,
            automationId: auto.id,
            automationName: auto.name.slice(0, 200),
            status: r.status,
            summary: r.summary ?? null,
            error: r.error ?? r.reason ?? null,
            finishedAt: r.finishedAt ?? r.startedAt,
          },
        };
      }
      if (page.length < 200) break;
    }
    for (let offset = 0; ; offset += 200) {
      const page = api.list({ includeDisabled: true, offset });
      for (const a of page) {
        const key = `deactivation:${a.id}`;
        const version = routineDeactivationState(a);
        if ((s.version(key) ?? '') === version) continue;
        if (!version) {
          s.saveVersion(key, '');
          continue;
        }
        yield {
          key,
          version,
          route: routineRoute(a),
          section: 'routineDeactivations',
          entry: {
            automationId: a.id,
            automationName: a.name.slice(0, 200),
            disabledAt: a.disabledAt ?? null,
            disabledReason: a.disabledReason!,
          },
        };
      }
      if (page.length < 200) break;
    }
    const sinceMs = Number(s.version('decisionTime') ?? 0);
    let afterId = '';
    let time = sinceMs;
    for (;;) {
      const batch = api.eventDecisions({ sinceMs: time, afterId, order: 'asc', limit: 200 });
      for (const d of batch) {
        afterId = d.id;
        time = Date.parse(d.decidedAt);
        const key = `decision:${d.id}`;
        if (d.decision === 'dropped' && !s.version(key)) {
          const auto = api.get(d.automationId);
          if (auto) count(routineRoute(auto), 'droppedEventDecisions');
          s.saveVersion(key, 'seen');
        }
      }
      if (batch.length < 200) break;
    }
    if (time > sinceMs) s.saveVersion('decisionTime', String(time));
  }

  if (!ctx.has('memory')) return;
  const memory = ctx.use('memory');
  let updatedAfterMs = 0;
  let afterPath = '';
  for (;;) {
    const page = memory.listRecords({
      type: 'workstream',
      updatedAfterMs,
      afterPath,
      order: 'asc',
      limit: 200,
    });
    for (const w of page) {
      updatedAfterMs = Date.parse(w.updatedAt);
      afterPath = w.path;
      const key = `workstream:${w.path}`;
      const version = sha256Hex([w.lifecycleStatus, w.goal, w.summary, w.name]);
      if (s.version(key) === version) continue;
      yield {
        key,
        version,
        section: 'workstreams',
        entry: {
          path: w.path,
          name: w.name.slice(0, 200),
          lifecycleStatus: w.lifecycleStatus,
          goal: w.goal ?? null,
          summary: w.summary ?? null,
          updatedAt: w.updatedAt,
        },
      };
    }
    if (page.length < 200) break;
  }
  updatedAfterMs = 0;
  let afterId = '';
  for (;;) {
    const page = memory.listRecentFacts({
      types: ['workstream', 'world', 'user_profile', 'behavior'],
      statuses: ['active', 'superseded', 'forgotten'],
      updatedAfterMs,
      afterId,
      order: 'asc',
      limit: 200,
    });
    for (const f of page) {
      updatedAfterMs = Date.parse(f.updatedAt);
      afterId = f.id;
      const key = `fact:${f.id}`;
      const version = sha256Hex([f.updatedAt, f.status, f.fact, f.recordPath, f.type, f.date]);
      if (s.version(key) === version) continue;
      yield {
        key,
        version,
        section: 'memoryFacts',
        entry: {
          id: f.id,
          recordPath: f.recordPath,
          type: f.type,
          status: f.status,
          fact: f.fact,
          date: f.date,
          updatedAt: f.updatedAt,
        },
      };
    }
    if (page.length < 200) break;
  }
}
