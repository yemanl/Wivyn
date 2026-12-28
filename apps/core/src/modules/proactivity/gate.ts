import { randomUUID } from 'node:crypto';
import type { AutomationDelivery, DeliveryChannel, Notice } from '@wivyn/protocol';
import {
  guardMemoryTextFields,
  hasRowSecrets,
  redactAllSecretSpans,
  sanitizeRowSecrets,
} from '../../runtime/mind-secrets.js';
import type { ModuleContext } from '../../runtime/module.js';
import {
  type DigestSourceKind,
  MAX_BODY_PREVIEW_CHARS,
  MAX_SUMMARY_CHARS,
  MAX_TITLE_CHARS,
  normalizeTopicSlug,
  type ProactiveCandidate,
  type ProactiveLedgerEntry,
  type ProactiveSubmitResult,
  type ProactivityDecision,
} from './schema.js';
import type { ProactivityStore } from './store.js';
import { isInQuietHours, quietWindowStartMs } from './time.js';

/**
 * Sanitizes outbound text line-by-line so Tier A secrets and Tier B PII are redacted
 * before persisting `body_preview`, `digest_items`, `briefings`, or dispatching to Telegram.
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

function expandChannel(channel: DeliveryChannel): Array<'desktop' | 'telegram'> {
  if (channel === 'both') return ['desktop', 'telegram'];
  return [channel];
}

function formatDefaultTelegramText(
  candidate: ProactiveCandidate,
  safeTitle: string,
  safeBody: string,
): string {
  if (candidate.telegramText) {
    return sanitizeOutreachText(candidate.telegramText);
  }
  if (!safeBody || safeBody === safeTitle) return safeTitle;
  return `${safeTitle}\n${safeBody}`;
}

export function createProactivityGate(
  store: () => ProactivityStore,
  ctx: ModuleContext,
  emitDispatched: (entry: ProactiveLedgerEntry) => void,
) {
  const inFlight = new Set<Promise<void>>();

  function trackDelivery(promise: Promise<void>): Promise<void> {
    inFlight.add(promise);
    void promise.finally(() => {
      inFlight.delete(promise);
    });
    return promise;
  }

  async function flushDeliveries(): Promise<void> {
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
    }
  }

  function isTelegramAvailable(targetChatId: string | null): boolean {
    if (!ctx.has('channels')) return false;
    const status = ctx.use('channels').status();
    if (!status.enabled || !status.tokenConfigured || status.allowedChatIds.length === 0) {
      return false;
    }
    if (targetChatId) {
      return status.allowedChatIds.includes(targetChatId);
    }
    return true;
  }

  function isDesktopAvailable(sourceKind: ProactiveCandidate['sourceKind']): boolean {
    if (sourceKind === 'reminder' || sourceKind === 'presence' || sourceKind === 'briefing') {
      return true;
    }
    return ctx.has('notifications');
  }

  function canSurfacePresence(composedAtMs: number): boolean {
    const s = store();
    const nowMs = ctx.now();
    const prefs = s.getPreferences();
    const topicOverride = s.getActiveOverride('topic', 'presence', nowMs);
    if (topicOverride && (topicOverride.mode === 'muted' || topicOverride.mode === 'digest')) {
      return false;
    }
    if (isInQuietHours(nowMs, prefs.quietHours)) {
      return false;
    }
    const dedupKey = `presence:${composedAtMs}`;
    const latest = s.findLatestLedgerByDedupKey(dedupKey);
    if (latest) {
      if (latest.decision !== 'delivered') return false;
      return latest.channelsDelivered.includes('desktop');
    }
    return true;
  }

  function submit(candidate: ProactiveCandidate): ProactiveSubmitResult {
    const s = store();
    const nowMs = ctx.now();

    // 1. Secret / PII guard before persistence or external dispatch.
    const safeTitle = sanitizeOutreachText(candidate.title.trim()).slice(0, MAX_TITLE_CHARS) || '(notice)';
    const safeBody = sanitizeOutreachText(candidate.body.trim());
    const bodyPreview = safeBody ? safeBody.slice(0, MAX_BODY_PREVIEW_CHARS) : null;
    let topic: string | null = null;
    if (candidate.topic) {
      try {
        topic = normalizeTopicSlug(candidate.topic);
      } catch {
        topic = null;
      }
    }
    const targetChatId = candidate.deliveryTarget?.trim() || null;

    type CommitPlan = {
      decision: ProactivityDecision;
      reason: string;
      ledgerEntry: ProactiveLedgerEntry;
      approvedChannels: DeliveryChannel[];
      dispatchDesktopNotice: Notice | null;
      dispatchTelegramText: string | null;
      shouldEmitDispatched: boolean;
    };

    const plan = s.inTransaction((): CommitPlan => {
      const prefs = s.getPreferences();

      // 2. Durable deduplication across restarts.
      const existing = s.findTerminalLedgerByDedupKey(candidate.dedupKey);
      if (existing) {
        const dupEntry = s.insertLedgerRow({
          dedupKey: candidate.dedupKey,
          sourceKind: candidate.sourceKind,
          sourceId: candidate.sourceId,
          topic,
          urgency: candidate.urgency,
          decision: 'suppressed_dedup',
          reason: 'duplicate_dedup_key',
          channelsAttempted: [],
          channelsDelivered: [],
          countsTowardBudget: false,
          conversationId: candidate.conversationId ?? null,
          requestId: candidate.requestId ?? null,
          title: safeTitle,
          bodyPreview,
          createdAt: nowMs,
        });
        return {
          decision: 'suppressed_dedup',
          reason: 'duplicate_dedup_key',
          ledgerEntry: dupEntry,
          approvedChannels: [],
          dispatchDesktopNotice: null,
          dispatchTelegramText: null,
          shouldEmitDispatched: false,
        };
      }

      // 3. Override & delivery-mode resolution (Section 2.2 precedence).
      const routineOverride = candidate.automationId
        ? s.getActiveOverride('routine', candidate.automationId, nowMs)
        : undefined;
      const topicOverride = topic ? s.getActiveOverride('topic', topic, nowMs) : undefined;
      const baseDelivery: AutomationDelivery = candidate.delivery ?? 'immediate';

      let effectiveMode: AutomationDelivery;
      let modeReason: string;
      if (routineOverride) {
        effectiveMode = routineOverride.mode === 'allow' ? 'immediate' : routineOverride.mode;
        modeReason = 'routine_override';
      } else if (topicOverride) {
        if (topicOverride.mode === 'muted') {
          effectiveMode = 'muted';
          modeReason = 'topic_override';
        } else if (topicOverride.mode === 'digest') {
          if (baseDelivery === 'muted') {
            effectiveMode = 'muted';
            modeReason = 'delivery_muted';
          } else {
            effectiveMode = 'digest';
            modeReason = 'topic_override';
          }
        } else {
          effectiveMode = baseDelivery;
          modeReason =
            baseDelivery === 'muted'
              ? 'delivery_muted'
              : baseDelivery === 'digest'
                ? 'delivery_digest'
                : 'immediate';
        }
      } else {
        effectiveMode = baseDelivery;
        modeReason =
          baseDelivery === 'muted'
            ? 'delivery_muted'
            : baseDelivery === 'digest'
              ? 'delivery_digest'
              : 'immediate';
      }

      if (effectiveMode === 'immediate' && candidate.urgency === 'digest') {
        effectiveMode = 'digest';
        modeReason = 'urgency_digest';
      }

      if (effectiveMode === 'muted') {
        const entry = s.insertLedgerRow({
          dedupKey: candidate.dedupKey,
          sourceKind: candidate.sourceKind,
          sourceId: candidate.sourceId,
          topic,
          urgency: candidate.urgency,
          decision: 'suppressed_muted',
          reason: modeReason,
          channelsAttempted: [],
          channelsDelivered: [],
          countsTowardBudget: false,
          conversationId: candidate.conversationId ?? null,
          requestId: candidate.requestId ?? null,
          title: safeTitle,
          bodyPreview,
          createdAt: nowMs,
        });
        return {
          decision: 'suppressed_muted',
          reason: modeReason,
          ledgerEntry: entry,
          approvedChannels: [],
          dispatchDesktopNotice: null,
          dispatchTelegramText: null,
          shouldEmitDispatched: false,
        };
      }

      if (effectiveMode === 'digest') {
        if (candidate.sourceKind !== 'briefing') {
          s.insertDigestItem({
            dedupKey: candidate.dedupKey,
            sourceKind: candidate.sourceKind as DigestSourceKind,
            sourceId: candidate.sourceId,
            topic,
            title: safeTitle,
            summary: (safeBody || safeTitle).slice(0, MAX_SUMMARY_CHARS),
            conversationId: candidate.conversationId ?? null,
            requestId: candidate.requestId ?? null,
            reason: modeReason,
            createdAt: nowMs,
          });
        }
        const entry = s.insertLedgerRow({
          dedupKey: candidate.dedupKey,
          sourceKind: candidate.sourceKind,
          sourceId: candidate.sourceId,
          topic,
          urgency: candidate.urgency,
          decision: 'buffered_digest',
          reason: modeReason,
          channelsAttempted: [],
          channelsDelivered: [],
          countsTowardBudget: false,
          conversationId: candidate.conversationId ?? null,
          requestId: candidate.requestId ?? null,
          title: safeTitle,
          bodyPreview,
          createdAt: nowMs,
        });
        return {
          decision: 'buffered_digest',
          reason: modeReason,
          ledgerEntry: entry,
          approvedChannels: [],
          dispatchDesktopNotice: null,
          dispatchTelegramText: null,
          shouldEmitDispatched: false,
        };
      }

      // 4 & 5. Urgency branch: `urgent` pierces quiet hours and budgets; `normal` checks both.
      if (candidate.urgency === 'normal') {
        if (isInQuietHours(nowMs, prefs.quietHours)) {
          if (candidate.deferInsteadOfDigestOnQuiet) {
            const winStart = quietWindowStartMs(nowMs, prefs.quietHours);
            const existingDeferred = s.findRecentDeferredQuietLedger(candidate.dedupKey, winStart);
            const entry =
              existingDeferred ??
              s.insertLedgerRow({
                dedupKey: candidate.dedupKey,
                sourceKind: candidate.sourceKind,
                sourceId: candidate.sourceId,
                topic,
                urgency: candidate.urgency,
                decision: 'deferred_quiet',
                reason: 'quiet_hours',
                channelsAttempted: [],
                channelsDelivered: [],
                countsTowardBudget: false,
                conversationId: candidate.conversationId ?? null,
                requestId: candidate.requestId ?? null,
                title: safeTitle,
                bodyPreview,
                createdAt: nowMs,
              });
            return {
              decision: 'deferred_quiet',
              reason: 'quiet_hours',
              ledgerEntry: entry,
              approvedChannels: [],
              dispatchDesktopNotice: null,
              dispatchTelegramText: null,
              shouldEmitDispatched: false,
            };
          }

          if (candidate.sourceKind !== 'briefing') {
            s.insertDigestItem({
              dedupKey: candidate.dedupKey,
              sourceKind: candidate.sourceKind as DigestSourceKind,
              sourceId: candidate.sourceId,
              topic,
              title: safeTitle,
              summary: (safeBody || safeTitle).slice(0, MAX_SUMMARY_CHARS),
              conversationId: candidate.conversationId ?? null,
              requestId: candidate.requestId ?? null,
              reason: 'quiet_hours',
              createdAt: nowMs,
            });
          }
          const entry = s.insertLedgerRow({
            dedupKey: candidate.dedupKey,
            sourceKind: candidate.sourceKind,
            sourceId: candidate.sourceId,
            topic,
            urgency: candidate.urgency,
            decision: 'buffered_digest',
            reason: 'quiet_hours',
            channelsAttempted: [],
            channelsDelivered: [],
            countsTowardBudget: false,
            conversationId: candidate.conversationId ?? null,
            requestId: candidate.requestId ?? null,
            title: safeTitle,
            bodyPreview,
            createdAt: nowMs,
          });
          return {
            decision: 'buffered_digest',
            reason: 'quiet_hours',
            ledgerEntry: entry,
            approvedChannels: [],
            dispatchDesktopNotice: null,
            dispatchTelegramText: null,
            shouldEmitDispatched: false,
          };
        }

        // Frequency budgets (skipped for slot-bounded briefings).
        if (candidate.sourceKind !== 'briefing') {
          const usage = s.countBudgetUsage(nowMs, prefs.quietHours.timezone);
          if (usage.hourUsed >= prefs.maxPerHour || usage.dayUsed >= prefs.maxPerDay) {
            s.insertDigestItem({
              dedupKey: candidate.dedupKey,
              sourceKind: candidate.sourceKind as DigestSourceKind,
              sourceId: candidate.sourceId,
              topic,
              title: safeTitle,
              summary: (safeBody || safeTitle).slice(0, MAX_SUMMARY_CHARS),
              conversationId: candidate.conversationId ?? null,
              requestId: candidate.requestId ?? null,
              reason: 'budget_exhausted',
              createdAt: nowMs,
            });
            const entry = s.insertLedgerRow({
              dedupKey: candidate.dedupKey,
              sourceKind: candidate.sourceKind,
              sourceId: candidate.sourceId,
              topic,
              urgency: candidate.urgency,
              decision: 'buffered_digest',
              reason: 'budget_exhausted',
              channelsAttempted: [],
              channelsDelivered: [],
              countsTowardBudget: false,
              conversationId: candidate.conversationId ?? null,
              requestId: candidate.requestId ?? null,
              title: safeTitle,
              bodyPreview,
              createdAt: nowMs,
            });
            return {
              decision: 'buffered_digest',
              reason: 'budget_exhausted',
              ledgerEntry: entry,
              approvedChannels: [],
              dispatchDesktopNotice: null,
              dispatchTelegramText: null,
              shouldEmitDispatched: false,
            };
          }
        }
      }

      // 6. Channel resolution and availability check.
      const resolvedChannel: DeliveryChannel =
        routineOverride?.deliveryChannel ??
        topicOverride?.deliveryChannel ??
        (candidate.channelOverride && candidate.channelOverride !== 'default'
          ? candidate.channelOverride
          : null) ??
        (candidate.sourceKind === 'briefing' && prefs.briefings.delivery !== 'default'
          ? prefs.briefings.delivery
          : prefs.defaultDelivery);

      const requested = expandChannel(resolvedChannel);
      const approvedChannels: Array<'desktop' | 'telegram'> = [];
      for (const ch of requested) {
        if (ch === 'desktop' && isDesktopAvailable(candidate.sourceKind)) {
          approvedChannels.push('desktop');
        } else if (ch === 'telegram' && isTelegramAvailable(targetChatId)) {
          approvedChannels.push('telegram');
        }
      }

      if (approvedChannels.length === 0) {
        const entry = s.insertLedgerRow({
          dedupKey: candidate.dedupKey,
          sourceKind: candidate.sourceKind,
          sourceId: candidate.sourceId,
          topic,
          urgency: candidate.urgency,
          decision: 'suppressed_no_channel',
          reason: 'no_available_channel',
          channelsAttempted: [],
          channelsDelivered: [],
          countsTowardBudget: false,
          conversationId: candidate.conversationId ?? null,
          requestId: candidate.requestId ?? null,
          title: safeTitle,
          bodyPreview,
          createdAt: nowMs,
        });
        return {
          decision: 'suppressed_no_channel',
          reason: 'no_available_channel',
          ledgerEntry: entry,
          approvedChannels: [],
          dispatchDesktopNotice: null,
          dispatchTelegramText: null,
          shouldEmitDispatched: false,
        };
      }

      const countsTowardBudget = candidate.urgency === 'normal' && candidate.sourceKind !== 'briefing';
      const desktopApproved = approvedChannels.includes('desktop');
      const telegramApproved = approvedChannels.includes('telegram');
      const ledgerId = randomUUID();

      const entry = s.insertLedgerRow({
        id: ledgerId,
        dedupKey: candidate.dedupKey,
        sourceKind: candidate.sourceKind,
        sourceId: candidate.sourceId,
        topic,
        urgency: candidate.urgency,
        decision: 'delivered',
        reason: candidate.urgency === 'urgent' ? 'urgent_pierce' : 'approved',
        channelsAttempted: approvedChannels,
        channelsDelivered: desktopApproved ? ['desktop'] : [],
        countsTowardBudget,
        conversationId: candidate.conversationId ?? null,
        requestId: candidate.requestId ?? null,
        title: safeTitle,
        bodyPreview,
        createdAt: nowMs,
      });

      let dispatchDesktopNotice: Notice | null = null;
      if (
        desktopApproved &&
        candidate.sourceKind !== 'reminder' &&
        candidate.sourceKind !== 'presence' &&
        ctx.has('notifications')
      ) {
        const noticeKind: Notice['kind'] =
          candidate.noticeKind ?? (candidate.sourceKind === 'briefing' ? 'briefing' : 'proactive');
        dispatchDesktopNotice = {
          eventId: candidate.noticeEventId ?? `${candidate.sourceKind}:${candidate.sourceId}`,
          kind: noticeKind,
          ...(candidate.conversationId
            ? { conversationId: candidate.conversationId as Notice['conversationId'] }
            : {}),
          ...(candidate.requestId ? { requestId: candidate.requestId } : {}),
          ...(candidate.durationMs !== undefined ? { durationMs: candidate.durationMs } : {}),
          title: safeTitle,
          ...(safeBody ? { body: safeBody.slice(0, 4_000) } : {}),
          urgency: candidate.urgency,
          ledgerId,
        };
      }

      const dispatchTelegramText = telegramApproved
        ? formatDefaultTelegramText(candidate, safeTitle, safeBody)
        : null;

      return {
        decision: 'delivered',
        reason: entry.reason,
        ledgerEntry: entry,
        approvedChannels,
        dispatchDesktopNotice,
        dispatchTelegramText,
        shouldEmitDispatched: !telegramApproved,
      };
    });

    // Synchronous desktop dispatch for routine/task/briefing/system.
    if (plan.dispatchDesktopNotice && ctx.has('notifications')) {
      ctx.use('notifications').post(plan.dispatchDesktopNotice);
    }

    if (plan.shouldEmitDispatched) {
      emitDispatched(plan.ledgerEntry);
    }

    // Asynchronous Telegram dispatch (tracked for flushDeliveries & clean shutdown).
    let delivery: Promise<void> = Promise.resolve();
    if (plan.dispatchTelegramText !== null && ctx.has('channels')) {
      const textToSend = plan.dispatchTelegramText;
      const desktopDelivered = plan.approvedChannels.includes('desktop');
      const ledgerId = plan.ledgerEntry.id;

      delivery = trackDelivery(
        (async () => {
          try {
            const res = await ctx.use('channels').sendToOwner(textToSend, {
              chatId: targetChatId,
            });
            const delivered: DeliveryChannel[] = desktopDelivered ? ['desktop'] : [];
            if (res.sentCount > 0) {
              delivered.push('telegram');
              const updated = s.updateLedgerDelivery(ledgerId, { channelsDelivered: delivered });
              if (updated) emitDispatched(updated);
            } else if (!desktopDelivered) {
              const updated = s.updateLedgerDelivery(ledgerId, {
                channelsDelivered: [],
                decision: 'failed',
                reason: 'telegram_delivery_empty',
                countsTowardBudget: false,
              });
              if (updated) emitDispatched(updated);
            } else {
              const updated = s.getLedgerEntry(ledgerId);
              if (updated) emitDispatched(updated);
            }
          } catch {
            if (!desktopDelivered) {
              const updated = s.updateLedgerDelivery(ledgerId, {
                channelsDelivered: [],
                decision: 'failed',
                reason: 'telegram_delivery_failed',
                countsTowardBudget: false,
              });
              if (updated) emitDispatched(updated);
            } else {
              const updated = s.getLedgerEntry(ledgerId);
              if (updated) emitDispatched(updated);
            }
          }
        })(),
      );
    }

    return {
      decision: plan.decision,
      reason: plan.reason,
      ledgerId: plan.ledgerEntry.id,
      approvedChannels: plan.approvedChannels,
      delivery,
    };
  }

  return {
    submit,
    canSurfacePresence,
    flushDeliveries,
  };
}

export type ProactivityGate = ReturnType<typeof createProactivityGate>;
