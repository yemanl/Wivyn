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

export function taskRoute(ctx: ModuleContext, origin: string | undefined): Route | undefined {
  if (origin === 'owner') return { sourceKind: 'task', topic: 'tasks' };
  if (!origin?.startsWith('routine:') || !ctx.has('automations')) return;
  const auto = ctx.use('automations').get(origin.slice('routine:'.length));
  if (!auto) return;
  return {
    sourceKind: 'task',
    automationId: auto.id,
    topic: auto.topic,
    delivery: auto.delivery,
    channelOverride: auto.deliveryChannel,
    deliveryTarget: auto.deliveryTarget,
  };
}

export function resolveCandidate(ctx: ModuleContext, candidate: ProactiveCandidate): ProactiveCandidate {
  if (candidate.sourceKind === 'routine' && !candidate.automationId)
    return { ...candidate, unresolvedOrigin: true };
  if (candidate.sourceKind === 'task') {
    if (!candidate.conversationId) return { ...candidate, unresolvedOrigin: true };
    const task = ctx.has('task')
      ? ctx.use('task').getTask(candidate.conversationId, candidate.sourceId)
      : undefined;
    const route = taskRoute(ctx, task?.outreachOrigin);
    if (!route) return { ...candidate, unresolvedOrigin: true };
    candidate = { ...candidate, ...route };
  }
  if (!candidate.automationId) return candidate;
  const auto = ctx.has('automations') ? ctx.use('automations').get(candidate.automationId) : undefined;
  if (!auto) return { ...candidate, unresolvedOrigin: true };
  return {
    ...candidate,
    topic: auto.topic,
    delivery: auto.delivery,
    urgency: auto.urgency ?? 'normal',
    channelOverride: auto.deliveryChannel,
    deliveryTarget: auto.deliveryTarget,
  };
}

export function digestRoute(d: DigestItemRecord): Route {
  return {
    sourceKind: d.sourceKind,
    automationId: d.automationId,
    topic: d.topic,
    storedChannel: d.deliveryChannel,
    channelOverride: d.deliveryChannel,
    deliveryTarget: d.deliveryTarget,
  };
}

export function desktopAudit(entry: ProactiveLedgerEntry): ProactiveLedgerEntry {
  if (entry.channelsDelivered.includes('desktop')) return entry;
  return { ...entry, title: entry.sourceKind, bodyPreview: null };
}
