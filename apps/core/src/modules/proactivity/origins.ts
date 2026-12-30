import type { Automation } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import {
  compositeTaskRoute,
  expandChannel,
  flattenConstraints,
  reportRoutes,
  resolveEffectiveDeliveryPolicy,
  taskRoute,
} from './policy.js';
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
  const constraints = route.constraints ? flattenConstraints(route.constraints) : undefined;
  return {
    ...route,
    ...(constraints ? { constraints } : {}),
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
    if (origin.owner && !task) return;
    let parents: Route[] = [];
    if (origin.runId) parents = s.routes('run:' + origin.runId);
    else if (origin.taskTurn && ctx.has('task')) {
      const row = ctx.use('task').getTask(origin.taskTurn.ownerConversationId, origin.taskTurn.agentId);
      const route = row && taskRoute(s, ctx, row, origin.taskTurn.turnNumber);
      if (route) parents = [route];
    } else if (origin.turn && ctx.has('task')) {
      const { conversationId, requestId } = origin.turn;
      parents = reportRoutes(s, ctx, conversationId, requestId,
        [...(origin.taskId ? [origin.taskId] : []), ...(origin.contributors ?? [])]);
      // A standalone historical memory source may predate the task ledger.
      if (!task && !parents.length && origin.taskId && !origin.contributors?.length &&
          !ctx.use('task').getTask(conversationId, origin.taskId))
        parents = s.routes('task:' + origin.taskId);
    } else if (origin.taskId) parents = s.routes('task:' + origin.taskId);
    const parent = compositeTaskRoute(parents);
    if (!parent && !origin.owner) return unknown;
    if (parent && parents.some(route => route.automationId !== parent.automationId)) {
      return { ...unknown, constraints: flattenConstraints(parents) };
    }
    const sourceKind = task ? 'task' : parents.every(r => r.sourceKind === 'routine') ? 'routine' : 'task';
    const auto =
      parent?.automationId && ctx.has('automations')
        ? ctx.use('automations').get(parent.automationId)
        : undefined;
    if (parent?.automationId && !auto) return unknown;
    return snapshot(s, ctx, {
      ...(auto ? routineRoute(auto) : { topic: 'tasks' }),
      sourceKind,
      constraints: parents,
    });
  }
  return {
    captureRoutine(key: string, automation: Automation, internal = false, parentRunId?: string) {
      const s = store();
      const route = snapshot(s, ctx, routineRoute(automation));
      if (parentRunId) route.constraints = flattenConstraints(s.routes('run:' + parentRunId));
      if (internal) route.storedMode = 'muted';
      s.addRoute(key, route);
    },
    captureTasks(ids: string[], origin: Origin) {
      const s = store();
      return s.inTransaction(() => {
        const captured: Route[] = [];
        for (const id of ids) {
          const key = 'task:' + id;
          const stored = s.routes(key);
          if (stored.length) captured.push(...stored);
          else {
            const route = inherit(origin, true)!;
            s.addRoute(key, route);
            captured.push(route);
          }
        }
        const route = compositeTaskRoute(captured);
        if (route?.automationId) return `routine:${route.automationId}` as const;
        return origin.owner || route?.sourceKind === 'task' ? 'owner' : 'unknown';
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
