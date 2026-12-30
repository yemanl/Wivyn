import { taskReportKey } from '../../runtime/task-report.js';
import { taskTurnId } from './task-reports.js';
import { randomUUID } from 'node:crypto';
import type { DeliveryChannel, Notice } from '@wivyn/protocol';
import type { PendingBriefingPayload } from './briefing-helpers.js';
import { createDeliveryQueue } from './delivery.js';
import { snapshot } from './origins.js';
import { allConstraints, resolveCandidate, routeAllows } from './policy.js';
import type { ModuleContext } from '../../runtime/module.js';
import {
  expandChannel,
  resolveEffectiveDeliveryPolicy,
  sanitizeOutreachObject,
  sanitizeOutreachText,
} from './policy.js';
import {
  type DigestSourceKind,
  MAX_BODY_PREVIEW_CHARS,
  MAX_TITLE_CHARS,
  normalizeTopicSlug,
  type ProactiveCandidate,
  type ProactiveDeliveryOutcome,
  type ProactiveLedgerEntry,
  type ProactiveSubmitResult,
  type ProactivityDecision,
  type TelegramDispatchPayload,
} from './schema.js';
import type { ProactivityStore } from './store.js';
import { isInQuietHours, quietWindowStartMs } from './time.js';

export { expandChannel, resolveEffectiveDeliveryPolicy, sanitizeOutreachObject, sanitizeOutreachText };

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
  const {
    confirmDesktopDelivery,
    dispatchTelegramPending,
    recoverPendingDispatches,
    flushDeliveries,
    allowed,
  } = createDeliveryQueue(store, ctx, emitDispatched);

  function resolveTelegramTargetChats(
    targetChatId: string | null,
    perChatKeys?: readonly string[],
  ): string[] {
    if (!ctx.has('channels')) return [];
    const status = ctx.use('channels').status();
    if (!status.enabled || !status.tokenConfigured || status.allowedChatIds.length === 0) {
      return [];
    }
    if (perChatKeys) {
      return perChatKeys.filter(
        id => (!targetChatId || id === targetChatId) && status.allowedChatIds.includes(id),
      );
    }
    if (targetChatId) {
      return status.allowedChatIds.includes(targetChatId) ? [targetChatId] : [];
    }
    return [...status.allowedChatIds];
  }

  function isDesktopAvailable(sourceKind: ProactiveCandidate['sourceKind']): boolean {
    if (sourceKind === 'reminder' || sourceKind === 'presence' || sourceKind === 'briefing') {
      return true;
    }
    return ctx.has('notifications');
  }

  function canSurfacePresence(composedAtMs: number, text: string): boolean {
    const s = store();
    const nowMs = ctx.now();
    const prefs = s.getPreferences();
    const policy = resolveEffectiveDeliveryPolicy(s, {
      topic: 'presence',
      baseDelivery: 'immediate',
      sourceKind: 'presence',
      prefs,
      nowMs,
    });
    if (policy.mode !== 'immediate' || policy.channel === 'telegram') {
      return false;
    }
    if (isInQuietHours(nowMs, prefs.quietHours)) {
      return false;
    }
    const dedupKey = `presence:${composedAtMs}`;
    if (s.hasMutedLedgerByDedupKey(dedupKey)) {
      return false;
    }
    const authoritative = s.findTerminalOrPendingLedgerByDedupKey(dedupKey);
    if (authoritative) {
      if (authoritative.decision === 'buffered_digest') return false;
      if (authoritative.decision === 'delivered') {
        return authoritative.channelsDelivered.includes('desktop');
      }
      if (authoritative.decision === 'pending') {
        if (!authoritative.channelsAttempted.includes('desktop')) return false;
        const dispatch = s.getDispatch(authoritative.id);
        if (dispatch?.desktopPending && !allowed(dispatch, 'desktop')) return false;
        confirmDesktopDelivery(authoritative.id, true);
        return true;
      }
      return false;
    }
    const reservation = submit({
      dedupKey,
      sourceKind: 'presence',
      sourceId: String(composedAtMs),
      topic: 'presence',
      title: 'Wivyn',
      body: text,
      urgency: 'normal',
      restrictToChannels: ['desktop'],
    });
    if (reservation.decision !== 'pending') return false;
    confirmDesktopDelivery(reservation.ledgerId, true);
    return true;
  }

  function submit(input: ProactiveCandidate, briefing?: PendingBriefingPayload): ProactiveSubmitResult {
    const candidate = resolveCandidate(store(), ctx, input);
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
    const constraints = [...allConstraints(candidate.constraints ?? [])];
    const targetChatId =
      candidate.deliveryTarget?.trim() || constraints.find(r => r.deliveryTarget)?.deliveryTarget || null;

    type CommitPlan = {
      decision: ProactivityDecision;
      reason: string;
      ledgerEntry: ProactiveLedgerEntry;
      approvedChannels: DeliveryChannel[];
      dispatchDesktopNotice: Notice | null;
      hasTelegramPending: boolean;
      telegramTargetChats: string[];
    };

    const plan = s.inTransaction((): CommitPlan => {
      const prefs = s.getPreferences();

      // 2. Durable deduplication & crash-pending resume across restarts.
      const existing = s.findTerminalOrPendingLedgerByDedupKey(candidate.dedupKey);
      const turns: string[] = [];
      if (candidate.sourceKind === 'task' && candidate.conversationId && ctx.has('task')) {
        const tasks = ctx.use('task');
        const { conversationId, requestId } = candidate;
        if (requestId && candidate.dedupKey === taskReportKey(conversationId, requestId)) {
          turns.push(...tasks.taskContributorsForReport(conversationId, requestId).map(taskTurnId));
        }
      }
      const claimed = turns.length > 0 && turns.every(turn => s.taskClaimed(turn) || s.wasTaskHandled(turn));
      if (existing || claimed) {
        if (existing?.decision === 'pending') {
          const existingDispatch = s.getDispatch(existing.id);
          if (
            existingDispatch &&
            (candidate.sourceKind === 'reminder' || candidate.sourceKind === 'presence') &&
            existingDispatch.desktopPending &&
            !existingDispatch.desktopDelivered
          ) {
            if (!allowed(existingDispatch, 'desktop')) {
              return {
                decision: 'deferred_quiet',
                reason: 'delivery_deferred',
                ledgerEntry: existing,
                approvedChannels: [],
                dispatchDesktopNotice: null,
                hasTelegramPending: false,
                telegramTargetChats: [],
              };
            }
            return {
              decision: 'pending',
              reason: existing.reason,
              ledgerEntry: existing,
              approvedChannels: existing.channelsAttempted,
              dispatchDesktopNotice: null,
              hasTelegramPending: existingDispatch.telegramPendingChats.length > 0,
              telegramTargetChats: existingDispatch.telegramPendingChats,
            };
          }
        }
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
          hasTelegramPending: false,
          telegramTargetChats: [],
        };
      }

      if (turns.length) s.recordTaskReport(candidate.dedupKey, turns);

      // 3. Override, delivery-mode, and effective channel resolution (Section 2.2 precedence).
      const policy = resolveEffectiveDeliveryPolicy(s, {
        automationId: candidate.automationId ?? null,
        topic,
        baseDelivery: candidate.delivery ?? 'immediate',
        channelOverride: candidate.channelOverride,
        sourceKind: candidate.sourceKind,
        prefs,
        nowMs,
      });
      let effectiveMode = policy.mode;
      let modeReason = policy.modeReason;
      const resolvedChannel = policy.channel;
      const tasks =
        candidate.sourceKind === 'task' ? s.getActiveOverride('topic', 'tasks', nowMs) : undefined;
      if (candidate.unresolvedOrigin || tasks?.mode === 'muted') {
        effectiveMode = 'muted';
        modeReason = candidate.unresolvedOrigin ? 'unresolved_origin' : 'topic_override';
      } else if (tasks?.mode === 'digest' && effectiveMode === 'immediate') {
        effectiveMode = 'digest';
        modeReason = 'topic_override';
      }

      if (effectiveMode === 'immediate' && candidate.urgency === 'digest') {
        effectiveMode = 'digest';
        modeReason = 'urgency_digest';
      }

      const original = snapshot(s, ctx, {
        sourceKind: candidate.sourceKind,
        automationId: candidate.automationId,
        topic,
        delivery: candidate.delivery,
        channelOverride: candidate.channelOverride,
        deliveryTarget: targetChatId,
        constraints: candidate.constraints ?? [],
      });
      const inherited = constraints.map(route => ({
        route,
        live: resolveEffectiveDeliveryPolicy(s, { ...route, baseDelivery: route.delivery, prefs, nowMs }),
      }));
      for (const { route, live } of inherited) {
        if (route.storedMode === 'muted' || live.mode === 'muted') effectiveMode = 'muted';
        if (effectiveMode === 'immediate' && (route.storedMode === 'digest' || live.mode === 'digest'))
          effectiveMode = 'digest';
      }
      if (effectiveMode !== policy.mode && modeReason === 'immediate') modeReason = 'inherited_policy';
      if (effectiveMode === 'digest' && candidate.sourceKind === 'briefing') {
        effectiveMode = 'muted';
        modeReason = 'briefing_digest_deferred';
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
          hasTelegramPending: false,
          telegramTargetChats: [],
        };
      }

      // Check channel restriction early for restricted callers (e.g. telegram_send from a desktop-only routine).
      const requestedChannels = expandChannel(resolvedChannel).filter(
        ch =>
          (candidate.constraints ?? []).every(route =>
            routeAllows(
              s,
              ctx,
              route,
              ch === 'desktop' ? ch : `telegram:${targetChatId ?? ''}`,
              effectiveMode === 'immediate',
            ),
          ) &&
          (!tasks?.deliveryChannel || expandChannel(tasks.deliveryChannel).includes(ch)) &&
          (!candidate.restrictToChannels || candidate.restrictToChannels.includes(ch)),
      );
      if (requestedChannels.length === 0) {
        const entry = s.insertLedgerRow({
          dedupKey: candidate.dedupKey,
          sourceKind: candidate.sourceKind,
          sourceId: candidate.sourceId,
          topic,
          urgency: candidate.urgency,
          decision: 'suppressed_no_channel',
          reason: 'channel_restricted',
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
          reason: 'channel_restricted',
          ledgerEntry: entry,
          approvedChannels: [],
          dispatchDesktopNotice: null,
          hasTelegramPending: false,
          telegramTargetChats: [],
        };
      }

      if (candidate.sourceKind === 'routine' || candidate.sourceKind === 'task')
        s.addRoute('submission:' + candidate.dedupKey, original);
      const effectiveDigestChannel: DeliveryChannel =
        requestedChannels.length === 2 ? 'both' : requestedChannels[0]!;

      if (effectiveMode === 'digest') {
        if (candidate.sourceKind !== 'briefing') {
          s.insertDigestItem({
            dedupKey: candidate.dedupKey,
            sourceKind: candidate.sourceKind as DigestSourceKind,
            sourceId: candidate.sourceId,
            automationId: candidate.automationId ?? null,
            topic,
            title: safeTitle,
            summary: safeBody || safeTitle,
            conversationId: candidate.conversationId ?? null,
            requestId: candidate.requestId ?? null,
            deliveryChannel: effectiveDigestChannel,
            deliveryTarget: targetChatId,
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
          hasTelegramPending: false,
          telegramTargetChats: [],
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
              hasTelegramPending: false,
              telegramTargetChats: [],
            };
          }

          if (candidate.sourceKind !== 'briefing') {
            s.insertDigestItem({
              dedupKey: candidate.dedupKey,
              sourceKind: candidate.sourceKind as DigestSourceKind,
              sourceId: candidate.sourceId,
              automationId: candidate.automationId ?? null,
              topic,
              title: safeTitle,
              summary: safeBody || safeTitle,
              conversationId: candidate.conversationId ?? null,
              requestId: candidate.requestId ?? null,
              deliveryChannel: effectiveDigestChannel,
              deliveryTarget: targetChatId,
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
            hasTelegramPending: false,
            telegramTargetChats: [],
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
              automationId: candidate.automationId ?? null,
              topic,
              title: safeTitle,
              summary: safeBody || safeTitle,
              conversationId: candidate.conversationId ?? null,
              requestId: candidate.requestId ?? null,
              deliveryChannel: effectiveDigestChannel,
              deliveryTarget: targetChatId,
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
              hasTelegramPending: false,
              telegramTargetChats: [],
            };
          }
        }
      }

      // 6. Channel availability & durable pending outbox commit.
      const perChatSanitized: Record<string, string> | undefined = candidate.telegramPerChatTexts
        ? Object.fromEntries(
            Object.entries(candidate.telegramPerChatTexts).map(([cid, text]) => [
              cid,
              sanitizeOutreachText(text),
            ]),
          )
        : undefined;

      const approvedChannels: Array<'desktop' | 'telegram'> = [];
      let telegramTargetChats: string[] = [];
      for (const ch of requestedChannels) {
        if (ch === 'desktop' && isDesktopAvailable(candidate.sourceKind)) {
          approvedChannels.push('desktop');
        } else if (ch === 'telegram') {
          telegramTargetChats = resolveTelegramTargetChats(
            targetChatId,
            perChatSanitized ? Object.keys(perChatSanitized) : undefined,
          );
          if (telegramTargetChats.length > 0) {
            approvedChannels.push('telegram');
          }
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
          hasTelegramPending: false,
          telegramTargetChats: [],
        };
      }

      const countsTowardBudget = candidate.urgency === 'normal' && candidate.sourceKind !== 'briefing';
      const desktopApproved = approvedChannels.includes('desktop');
      const telegramApproved = approvedChannels.includes('telegram');
      const ledgerId = randomUUID();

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

      const telegramPayload: TelegramDispatchPayload | null = telegramApproved
        ? perChatSanitized
          ? { perChat: perChatSanitized }
          : { defaultText: formatDefaultTelegramText(candidate, safeTitle, safeBody) }
        : null;

      // Record durable 'pending' state BEFORE dispatching any channel!
      const entry = s.insertLedgerRow({
        id: ledgerId,
        dedupKey: candidate.dedupKey,
        sourceKind: candidate.sourceKind,
        sourceId: candidate.sourceId,
        topic,
        urgency: candidate.urgency,
        decision: 'pending',
        reason: candidate.urgency === 'urgent' ? 'urgent_pierce' : 'approved',
        channelsAttempted: approvedChannels,
        channelsDelivered: [],
        countsTowardBudget: false,
        conversationId: candidate.conversationId ?? null,
        requestId: candidate.requestId ?? null,
        title: safeTitle,
        bodyPreview,
        createdAt: nowMs,
      });

      s.insertDispatch({
        ledgerId,
        dedupKey: candidate.dedupKey,
        sourceKind: candidate.sourceKind,
        sourceId: candidate.sourceId,
        route: original,
        desktopPending: desktopApproved,
        desktopDelivered: false,
        desktopPayload: dispatchDesktopNotice,
        telegramPendingChats: telegramTargetChats,
        telegramDeliveredChats: [],
        telegramPayload,
        countsTowardBudget,
        createdAt: nowMs,
      });

      if (briefing)
        s.savePendingBriefingCommit({
          briefingId: briefing.briefingId,
          ledgerId,
          payloadJson: JSON.stringify(briefing),
          createdAt: nowMs,
        });
      return {
        decision: 'pending',
        reason: entry.reason,
        ledgerEntry: entry,
        approvedChannels,
        dispatchDesktopNotice,
        hasTelegramPending: telegramTargetChats.length > 0,
        telegramTargetChats,
      };
    });

    // Synchronous desktop dispatch for routine/task/briefing/system, transitioning DB ONLY after emit succeeds.
    let currentDecision = plan.decision;
    let currentReason = plan.reason;
    if (plan.decision === 'pending' && plan.dispatchDesktopNotice && ctx.has('notifications')) {
      let desktopOk = false;
      try {
        ctx.use('notifications').post(plan.dispatchDesktopNotice);
        desktopOk = true;
      } catch {
        desktopOk = false;
      }
      confirmDesktopDelivery(plan.ledgerEntry.id, desktopOk);
      const afterDesktop = s.getLedgerEntry(plan.ledgerEntry.id);
      if (afterDesktop) {
        currentDecision = afterDesktop.decision;
        currentReason = afterDesktop.reason;
      }
    } else if (
      plan.decision === 'pending' &&
      plan.approvedChannels.includes('desktop') &&
      candidate.sourceKind === 'briefing' &&
      !ctx.has('notifications')
    ) {
      // Briefing desktop event is emitted by briefingEngine even when notifications module isn't loaded.
      confirmDesktopDelivery(plan.ledgerEntry.id, true);
      const afterDesktop = s.getLedgerEntry(plan.ledgerEntry.id);
      if (afterDesktop) {
        currentDecision = afterDesktop.decision;
        currentReason = afterDesktop.reason;
      }
    }

    // Asynchronous Telegram dispatch (per-chat durable progress, tracked for flushDeliveries & shutdown).
    let delivery: Promise<ProactiveDeliveryOutcome>;
    if (plan.hasTelegramPending) {
      delivery = dispatchTelegramPending(plan.ledgerEntry.id);
    } else {
      const latest = s.getLedgerEntry(plan.ledgerEntry.id);
      delivery = Promise.resolve({
        decision: latest?.decision ?? currentDecision,
        reason: latest?.reason ?? currentReason,
        deliveredChannels: latest?.channelsDelivered ?? [],
        deliveredChatIds: [],
        failedChatIds: [],
      });
    }

    return {
      decision: currentDecision,
      reason: currentReason,
      ledgerId: plan.ledgerEntry.id,
      approvedChannels: plan.approvedChannels,
      sanitizedTitle: safeTitle,
      sanitizedBody: safeBody,
      delivery,
    };
  }

  return {
    submit,
    confirmDesktopDelivery,
    recoverPendingDispatches,
    canSurfacePresence,
    flushDeliveries,
  };
}

export type ProactivityGate = ReturnType<typeof createProactivityGate>;
