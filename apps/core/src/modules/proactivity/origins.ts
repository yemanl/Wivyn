import type { Automation } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import { expandChannel, resolveEffectiveDeliveryPolicy } from './policy.js';
import type { Origin, Route } from './schema.js';
import type { ProactivityStore } from './store.js';

const unknown: Route = { sourceKind: 'system', storedMode: 'muted' };

export function factRoutes(
  s: ProactivityStore,
  fact: { id: string; provenanceOrigin: string; hasNonOwnerEvidence?: boolean },
) {
  const key = 'fact:' + fact.id;
  const routes = s.routes(key);
  if ((fact.provenanceOrigin === 'owner' && !fact.hasNonOwnerEvidence) || routes.length) return routes;
  s.addRoute(key, unknown);
  return [unknown];
}

export function routineRoute(a: Automation): Route {
  return {
    sourceKind: 'routine',
    automationId: a.id,
    topic: a.topic,
    delivery: a.delivery,
    channelOverride: a.deliveryChannel,
    deliveryTarget: a.deliveryTarget,
    urgent: a.urgency === 'urgent',
  };
}

// Capture effective policy, including defaults and temporary overrides. Each new
// producer adds constraints without replacing those of its ancestors.
export function snapshot(s: ProactivityStore, ctx: ModuleContext, route: Route): Route {
  const nowMs = ctx.now();
  const policy = resolveEffectiveDeliveryPolicy(s, {
    ...route,
    baseDelivery: route.delivery,
    prefs: s.getPreferences(),
    nowMs,
  });
  const tasks = route.sourceKind === 'task' ? s.getActiveOverride('topic', 'tasks', nowMs) : undefined;
  const channels = expandChannel(policy.channel).filter(
    c => !tasks?.deliveryChannel || expandChannel(tasks.deliveryChannel).includes(c),
  );
  const modes = [policy.mode, tasks?.mode];
  return {
    ...route,
    storedMode:
      !channels.length || modes.includes('muted')
        ? 'muted'
        : modes.includes('digest')
          ? 'digest'
          : 'immediate',
    storedChannel: channels.length === 2 ? 'both' : (channels[0] ?? policy.channel),
  };
}

export function origins(store: () => ProactivityStore, ctx: ModuleContext) {
  function inherit(origin: Origin, task: boolean): Route | undefined {
    const s = store();
    const parent = origin.runId
      ? s.routes('run:' + origin.runId)[0]
      : origin.taskId
        ? s.routes('task:' + origin.taskId)[0]
        : undefined;
    if (!parent && !origin.owner) return unknown;
    if (!task && !parent) return;
    const sourceKind = task ? 'task' : parent!.sourceKind;
    const auto =
      parent?.automationId && ctx.has('automations')
        ? ctx.use('automations').get(parent.automationId)
        : undefined;
    if (parent?.automationId && !auto) return unknown;
    return snapshot(s, ctx, {
      ...(auto ? routineRoute(auto) : { topic: 'tasks' }),
      sourceKind,
      constraints: parent ? [parent] : [],
    });
  }
  return {
    captureRoutine(key: string, automation: Automation, internal = false, parentRunId?: string) {
      const s = store();
      const route = snapshot(s, ctx, routineRoute(automation));
      if (parentRunId) route.constraints = s.routes('run:' + parentRunId);
      if (internal) route.storedMode = 'muted';
      s.addRoute(key, route);
    },
    captureTasks(ids: string[], origin: Origin) {
      const s = store();
      const route = inherit(origin, true)!;
      s.inTransaction(() => {
        for (const id of ids) if (!s.routes('task:' + id).length) s.addRoute('task:' + id, route);
      });
    },
    captureMemory(changes: import('../memory/types.js').BriefingKeys, origin?: Origin) {
      const route = origin && inherit(origin, false);
      const s = store();
      s.inTransaction(() => {
        // Resolve the old contribution before attaching the incoming writer.
        for (const key of changes.priorNonOwner) if (!s.routes(key).length) s.addRoute(key, unknown);
        if (route) for (const key of changes.keys) s.addRoute(key, route);
        for (const { predecessor, successor } of changes.refinements)
          for (const inherited of s.routes(predecessor)) s.addRoute(successor, inherited);
      });
    },
  };
}
