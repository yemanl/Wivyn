import type { AutomationDelivery, AutomationDeliveryChannel, DeliveryChannel } from '@wivyn/protocol';
import {
  guardMemoryTextFields,
  hasRowSecrets,
  redactAllSecretSpans,
  sanitizeRowSecrets,
} from '../../runtime/mind-secrets.js';
import {
  normalizeTopicSlug,
  type ProactivityPreferences,
  type ProactivitySourceKind,
} from './schema.js';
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
