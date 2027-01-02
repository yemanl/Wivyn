import { taskReportKey } from '../../runtime/task-report.js';
import type { SubagentRecord } from '../task/ledger.js';
import type { ModuleContext } from '../../runtime/module.js';
import type { DigestItemRecord, ProactiveCandidate, Route, ProactiveLedgerEntry } from './schema.js';
import type { AutomationDelivery, AutomationDeliveryChannel, DeliveryChannel } from '@wivyn/protocol';
import {
  guardMemoryTextFields,
  hasRowSecrets,
  redactAllSecretSpans,
  sanitizeRowSecrets,
} from '../../runtime/mind-secrets.js';
import { normalizeTopicSlug, type ProactivityPreferences, type ProactivitySourceKind } from './schema.js';
import type { ProactivityStore } from './store.js';

/**
 * Sanitizes outbound text line-by-line so Tier A secrets and Tier B PII are redacted
 * before persisting `body_preview`, `digest_items`, `briefings`, or dispatching externally.
 */
export function sanitizeOutreachText(raw: string): string {
  if (!raw) return '';
  const lines = raw.split(/\r?\n/);
  const cleanedLines = lines.map(line => {
    if (!line.trim()) return line;
    const guarded = guardMemoryTextFields({ prose: { text: line } });
    if (guarded.blocked) {
      return redactAllSecretSpans(line);
    }
    const afterGuard = guarded.prose.text ?? line;
    return hasRowSecrets(afterGuard) ? redactAllSecretSpans(afterGuard) : afterGuard;
  });
  const joined = cleanedLines.join('\n');
  return hasRowSecrets(joined) ? redactAllSecretSpans(joined) : joined;
}

export function sanitizeOutreachObject<T>(value: T): T {
  return sanitizeRowSecrets(value);
}

export function expandChannel(channel: DeliveryChannel): Array<'desktop' | 'telegram'> {
  if (channel === 'both') return ['desktop', 'telegram'];
  return [channel];
}

export function resolveEffectiveDeliveryPolicy(
  s: ProactivityStore,
  input: {
    automationId?: string | null | undefined;
    topic?: string | null | undefined;
    baseDelivery?: AutomationDelivery | undefined;
    channelOverride?: AutomationDeliveryChannel | undefined;
    sourceKind: ProactivitySourceKind;
    prefs: ProactivityPreferences;
    nowMs: number;
  },
): {
  mode: AutomationDelivery;
  modeReason: string;
  channel: DeliveryChannel;
} {
  let normalizedTopic: string | null = null;
  if (input.topic) {
    try {
      normalizedTopic = normalizeTopicSlug(input.topic);
    } catch {
      normalizedTopic = null;
    }
  }
  const routineOverride = input.automationId
    ? s.getActiveOverride('routine', input.automationId, input.nowMs)
    : undefined;
  const topicOverride = normalizedTopic
    ? s.getActiveOverride('topic', normalizedTopic, input.nowMs)
    : undefined;
  const baseDelivery: AutomationDelivery = input.baseDelivery ?? 'immediate';

  let mode: AutomationDelivery;
  let modeReason: string;
  if (routineOverride) {
    mode = routineOverride.mode === 'allow' ? 'immediate' : routineOverride.mode;
    modeReason = 'routine_override';
  } else if (topicOverride) {
    if (topicOverride.mode === 'muted') {
      mode = 'muted';
      modeReason = 'topic_override';
    } else if (topicOverride.mode === 'digest') {
      if (baseDelivery === 'muted') {
        mode = 'muted';
        modeReason = 'delivery_muted';
      } else {
        mode = 'digest';
        modeReason = 'topic_override';
      }
    } else {
      mode = baseDelivery;
      modeReason =
        baseDelivery === 'muted'
          ? 'delivery_muted'
          : baseDelivery === 'digest'
            ? 'delivery_digest'
            : 'immediate';
    }
  } else {
    mode = baseDelivery;
    modeReason =
      baseDelivery === 'muted'
        ? 'delivery_muted'
        : baseDelivery === 'digest'
          ? 'delivery_digest'
          : 'immediate';
  }

  const channel: DeliveryChannel =
    routineOverride?.deliveryChannel ??
    topicOverride?.deliveryChannel ??
    (input.channelOverride && input.channelOverride !== 'default' ? input.channelOverride : null) ??
    (input.sourceKind === 'briefing' && input.prefs.briefings.delivery !== 'default'
      ? input.prefs.briefings.delivery
      : input.prefs.defaultDelivery);

  return { mode, modeReason, channel };
}

export type Recipient = 'desktop' | `telegram:${string}`;

/** Intersect the stored audience with live policy. A changed target never expands old content. */
export function routeAllows(
  s: ProactivityStore,
  ctx: ModuleContext,
  route: Route,
  recipient: Recipient,
  immediate: boolean,
): boolean {
  if (route.storedMode === 'muted' || (immediate && route.storedMode === 'digest')) return false;
  if (route.constraints?.some(r => !routeAllows(s, ctx, r, recipient, immediate))) return false;
  const nowMs = ctx.now();
  const prefs = s.getPreferences();
  const channel = recipient === 'desktop' ? 'desktop' : 'telegram';
  const accepts = (delivery: DeliveryChannel, target?: string | null) =>
    expandChannel(delivery).includes(channel) &&
    (channel === 'desktop' || !target || recipient === `telegram:${target}`);
  if (route.storedChannel && !accepts(route.storedChannel, route.deliveryTarget)) return false;
  const policy = resolveEffectiveDeliveryPolicy(s, { ...route, baseDelivery: route.delivery, nowMs, prefs });
  if (
    policy.mode === 'muted' ||
    (immediate && policy.mode !== 'immediate') ||
    !accepts(policy.channel, route.deliveryTarget)
  )
    return false;
  if (route.sourceKind === 'task') {
    const tasks = s.getActiveOverride('topic', 'tasks', nowMs);
    if (
      tasks?.mode === 'muted' ||
      (immediate && tasks?.mode === 'digest') ||
      (tasks?.deliveryChannel && !accepts(tasks.deliveryChannel))
    )
      return false;
  }
  if (!route.automationId) return route.sourceKind !== 'routine';
  const auto = ctx.has('automations') ? ctx.use('automations').get(route.automationId) : undefined;
  if (!auto) return false;
  if (
    route.topic &&
    route.topic !== auto.topic &&
    s.getActiveOverride('topic', route.topic, nowMs)?.mode === 'muted'
  )
    return false;
  const current = resolveEffectiveDeliveryPolicy(s, {
    automationId: auto.id,
    topic: auto.topic,
    baseDelivery: auto.delivery,
    channelOverride: auto.deliveryChannel,
    sourceKind: route.sourceKind,
    prefs,
    nowMs,
  });
  return (
    current.mode !== 'muted' &&
    (!immediate || current.mode === 'immediate') &&
    accepts(current.channel, auto.deliveryTarget)
  );
}

export function compositeTaskRoute(routes: readonly Route[]): Route | undefined {
  if (!routes.length) return;
  const constraints = flattenConstraints(routes);
  const ids = new Set(constraints.flatMap(r => (r.automationId ? [r.automationId] : [])));
  if (ids.size > 1) return;
  const automationId = ids.values().next().value;
  // The composite supplies identity only. Each contributor retains its own audience.
  return { sourceKind: 'task', automationId, channelOverride: 'both', constraints };
}

export function taskRoute(
  s: ProactivityStore,
  ctx: ModuleContext,
  task: SubagentRecord,
  turnNumber = task.turnCount ?? 1,
): Route | undefined {
  const api = ctx.use('task');
  const agentId = task.id;
  const keys = api.taskRouteKeys({ agentId, turnNumber });
  if (!keys) return;
  const routes: Route[] = [];
  for (const key of keys) {
    const stored = s.routes('task:' + key);
    if (key === agentId) {
      if (task.outreachOrigin === 'unknown') return;
      if (task.outreachOrigin === 'owner' && !stored.length) stored.push({ sourceKind: 'task', topic: 'tasks' });
      if (task.outreachOrigin.startsWith('routine:') &&
          stored.some(r => !r.automationId || task.outreachOrigin !== 'routine:' + r.automationId)) return;
    }
    if (!stored.length) return;
    routes.push(...stored);
  }
  return compositeTaskRoute(routes);
}

export function reportRoutes(
  s: ProactivityStore, ctx: ModuleContext, conversationId: string, requestId: string,
  expected: readonly string[],
): Route[] {
  const turns = ctx.use('task').taskContributorsForReport(conversationId, requestId);
  if (expected.some(id => !turns.some(t => t.agentId === id))) return [];
  const routes: Route[] = [];
  for (const turn of turns) {
    const task = ctx.use('task').getTask(conversationId, turn.agentId);
    const route = task && taskRoute(s, ctx, task, turn.turnNumber);
    if (!route) return [];
    routes.push(route);
  }
  return routes;
}

export function resolveCandidate(
  s: ProactivityStore,
  ctx: ModuleContext,
  candidate: ProactiveCandidate,
): ProactiveCandidate {
  const unresolved = { ...candidate, unresolvedOrigin: true };
  if (candidate.sourceKind === 'routine' && !candidate.automationId) return unresolved;
  let constraints: Route[] = [];
  if (candidate.sourceKind === 'task') {
    if (!candidate.conversationId || !ctx.has('task')) return unresolved;
    const ids = [candidate.sourceId, ...(candidate.contributorTaskIds ?? [])];
    const conversationId = candidate.conversationId;
    const requestId = candidate.requestId ??
      ctx.use('task').getTask(conversationId, candidate.sourceId)?.reportRequestId;
    if (!requestId) return unresolved;
    if (!candidate.requestId) {
      candidate = { ...candidate, requestId, dedupKey: taskReportKey(conversationId, requestId) };
    }
    constraints = reportRoutes(s, ctx, conversationId, requestId, ids);
    if (!constraints.length) return { ...candidate, unresolvedOrigin: true };
    // A single proactive delivery has one automation policy and audience. Mixed
    // origins cannot inherit just the primary contributor's authority.
    const composite = compositeTaskRoute(constraints);
    if (!composite || constraints.some(route => route.automationId !== composite.automationId)) return unresolved;
    candidate = { ...candidate, automationId: composite.automationId, constraints };
  } else if (candidate.sourceKind === 'routine') {
    constraints = s.routes('run:' + candidate.sourceId);
  }
  if (!candidate.automationId) return candidate;
  const auto = ctx.has('automations') ? ctx.use('automations').get(candidate.automationId) : undefined;
  if (!auto || constraints.some(r => r.automationId !== auto.id)) return unresolved;
  return {
    ...candidate,
    constraints,
    topic: auto.topic,
    delivery: auto.delivery,
    urgency:
      auto.urgency === 'urgent' && [...allConstraints(constraints)].every(r => r.urgent)
        ? 'urgent'
        : 'normal',
    channelOverride: auto.deliveryChannel,
    deliveryTarget: auto.deliveryTarget,
  };
}

export function digestRoute(s: ProactivityStore, d: DigestItemRecord): Route {
  return {
    sourceKind: d.sourceKind,
    automationId: d.automationId,
    topic: d.topic,
    storedChannel: d.deliveryChannel,
    channelOverride: d.deliveryChannel,
    deliveryTarget: d.deliveryTarget,
    constraints: flattenConstraints(s.routes('submission:' + d.dedupKey)),
  };
}

function stripRoute(route: Route): Route {
  const leaf: Record<string, unknown> = {};
  for (const key of Object.keys(route).sort()) {
    if (key === 'constraints') continue;
    const value = (route as Record<string, unknown>)[key];
    if (value !== undefined) leaf[key] = value;
  }
  return leaf as Route;
}

export function flattenConstraints(routes: readonly Route[]): Route[] {
  const seen = new Set<string>();
  const flat: Route[] = [];
  for (const route of allConstraints(routes)) {
    const leaf = stripRoute(route);
    const key = JSON.stringify(leaf);
    if (seen.has(key)) continue;
    seen.add(key);
    flat.push(leaf);
  }
  return flat;
}

export function compactRoute(route: Route): Route {
  return route.constraints
    ? { ...stripRoute(route), constraints: flattenConstraints(route.constraints) }
    : stripRoute(route);
}

export function* allConstraints(routes: readonly Route[]): Generator<Route> {
  for (const route of routes) {
    yield route;
    if (route.constraints) yield* allConstraints(route.constraints);
  }
}

export function desktopAudit(entry: ProactiveLedgerEntry): ProactiveLedgerEntry {
  if (entry.channelsDelivered.includes('desktop')) return entry;
  return { ...entry, title: entry.sourceKind, bodyPreview: null };
}

/** Keep the durable off-desk delivery slot and its per-recipient progress across upgrades. */
export function deliveryTargets(ctx: ModuleContext, reply = false) {
  if (!ctx.has('channels')) return [];
  const channels = ctx.use('channels');
  if (channels.deliveryTargets) return channels.deliveryTargets(reply);
  const status = channels.status();
  return status.enabled && status.tokenConfigured ? status.allowedChatIds : [];
}
