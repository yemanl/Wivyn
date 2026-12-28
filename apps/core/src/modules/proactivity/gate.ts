import { randomUUID } from 'node:crypto';
import type { DeliveryChannel, Notice } from '@wivyn/protocol';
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
  MAX_SUMMARY_CHARS,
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

function buildDeliveredChannels(desktopDelivered: boolean, telegramDeliveredChats: readonly string[]): DeliveryChannel[] {
  const out: DeliveryChannel[] = [];
  if (desktopDelivered) out.push('desktop');
  if (telegramDeliveredChats.length > 0) out.push('telegram');
  return out;
}

export function createProactivityGate(
  store: () => ProactivityStore,
  ctx: ModuleContext,
  emitDispatched: (entry: ProactiveLedgerEntry) => void,
) {
  const inFlight = new Set<Promise<unknown>>();

  function trackDelivery<T>(promise: Promise<T>): Promise<T> {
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
      return perChatKeys.filter(id => status.allowedChatIds.includes(id));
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

  function canSurfacePresence(composedAtMs: number): boolean {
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
    if (policy.mode === 'muted' || policy.mode === 'digest') {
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
        return authoritative.channelsAttempted.includes('desktop');
      }
      return false;
    }
    // No gate decision recorded yet (e.g. crash before notify or imported state):
    // fail closed unless desktop is an effective channel AND budget permits surfacing.
    if (!expandChannel(policy.channel).includes('desktop')) {
      return false;
    }
    const usage = s.countBudgetUsage(nowMs, prefs.quietHours.timezone);
    if (usage.hourUsed >= prefs.maxPerHour || usage.dayUsed >= prefs.maxPerDay) {
      return false;
    }
    return true;
  }

  function settleDispatchIfComplete(
    ledgerId: string,
    failureReason = 'delivery_failed',
  ): ProactiveLedgerEntry | undefined {
    const s = store();
    const dispatch = s.getDispatch(ledgerId);
    if (!dispatch) return s.getLedgerEntry(ledgerId);
    if (dispatch.desktopPending || dispatch.telegramPendingChats.length > 0) {
      const deliveredChannels = buildDeliveredChannels(
        dispatch.desktopDelivered,
        dispatch.telegramDeliveredChats,
      );
      if (deliveredChannels.length > 0) {
        return s.updateLedgerDelivery(ledgerId, {
          channelsDelivered: deliveredChannels,
        });
      }
      return s.getLedgerEntry(ledgerId);
    }

    const deliveredChannels = buildDeliveredChannels(
      dispatch.desktopDelivered,
      dispatch.telegramDeliveredChats,
    );
    const updated = s.inTransaction(() => {
      const entry =
        deliveredChannels.length > 0
          ? s.updateLedgerDelivery(ledgerId, {
              decision: 'delivered',
              channelsDelivered: deliveredChannels,
              countsTowardBudget: dispatch.countsTowardBudget,
            })
          : s.updateLedgerDelivery(ledgerId, {
              decision: 'failed',
              reason: failureReason,
              channelsDelivered: [],
              countsTowardBudget: false,
            });
      s.deleteDispatch(ledgerId);
      return entry;
    });
    if (updated) emitDispatched(updated);
    return updated;
  }

  function confirmDesktopDelivery(ledgerId: string, delivered: boolean): void {
    const s = store();
    const dispatch = s.getDispatch(ledgerId);
    if (!dispatch) return;
    s.updateDispatch(ledgerId, {
      desktopPending: false,
      desktopDelivered: delivered,
      updatedAt: ctx.now(),
    });
    settleDispatchIfComplete(ledgerId, 'desktop_delivery_failed');
  }

  async function dispatchTelegramPending(ledgerId: string): Promise<ProactiveDeliveryOutcome> {
    const s = store();
    const initial = s.getDispatch(ledgerId);
    if (!initial) {
      const ledger = s.getLedgerEntry(ledgerId);
      return {
        decision: ledger?.decision ?? 'failed',
        reason: ledger?.reason ?? 'missing_dispatch',
        deliveredChannels: ledger?.channelsDelivered ?? [],
        deliveredChatIds: [],
        failedChatIds: [],
      };
    }

    const deliveredChats = [...initial.telegramDeliveredChats];
    const remainingChats = [...initial.telegramPendingChats];
    const failedChats: string[] = [];

    if (!ctx.has('channels')) {
      failedChats.push(...remainingChats);
    } else {
      const channelsApi = ctx.use('channels');
      for (const chatId of [...remainingChats]) {
        const text =
          initial.telegramPayload?.perChat?.[chatId] ?? initial.telegramPayload?.defaultText ?? '';
        if (!text) {
          // Nothing to send for this chat; drop from pending without failing.
          const idx = remainingChats.indexOf(chatId);
          if (idx >= 0) remainingChats.splice(idx, 1);
          continue;
        }
        try {
          const res = await channelsApi.sendToOwner(text, { chatId });
          if (res.sentCount > 0) {
            const idx = remainingChats.indexOf(chatId);
            if (idx >= 0) remainingChats.splice(idx, 1);
            if (!deliveredChats.includes(chatId)) deliveredChats.push(chatId);
            // Persist per-chat progress immediately so a crash before the next chat never duplicates this one.
            s.inTransaction(() => {
              const cur = s.getDispatch(ledgerId);
              if (!cur) return;
              s.updateDispatch(ledgerId, {
                telegramPendingChats: remainingChats,
                telegramDeliveredChats: deliveredChats,
                updatedAt: ctx.now(),
              });
              const deliveredChannels = buildDeliveredChannels(cur.desktopDelivered, deliveredChats);
              s.updateLedgerDelivery(ledgerId, {
                channelsDelivered: deliveredChannels,
              });
            });
          } else {
            failedChats.push(chatId);
          }
        } catch {
          failedChats.push(chatId);
        }
      }
    }

    const current = s.getDispatch(ledgerId);
    if (!current) {
      const ledger = s.getLedgerEntry(ledgerId);
      return {
        decision: ledger?.decision ?? 'delivered',
        reason: ledger?.reason ?? 'approved',
        deliveredChannels: ledger?.channelsDelivered ?? [],
        deliveredChatIds: deliveredChats,
        failedChatIds: failedChats,
      };
    }

    if (failedChats.length === 0) {
      const finalEntry = settleDispatchIfComplete(ledgerId, 'telegram_delivery_empty');
      return {
        decision: finalEntry?.decision ?? 'delivered',
        reason: finalEntry?.reason ?? 'approved',
        deliveredChannels: finalEntry?.channelsDelivered ?? buildDeliveredChannels(current.desktopDelivered, deliveredChats),
        deliveredChatIds: deliveredChats,
        failedChatIds: [],
      };
    }

    // Some or all Telegram chats failed.
    const anyDelivered = current.desktopDelivered || deliveredChats.length > 0;
    if (!anyDelivered && !current.desktopPending) {
      // Every attempted channel failed: mark ledger failed, release budget, clear outbox so retries can re-submit.
      const failedEntry = s.inTransaction(() => {
        const entry = s.updateLedgerDelivery(ledgerId, {
          decision: 'failed',
          reason: 'telegram_delivery_failed',
          channelsDelivered: [],
          countsTowardBudget: false,
        });
        s.deleteDispatch(ledgerId);
        return entry;
      });
      if (failedEntry) emitDispatched(failedEntry);
      return {
        decision: 'failed',
        reason: 'telegram_delivery_failed',
        deliveredChannels: [],
        deliveredChatIds: [],
        failedChatIds: failedChats,
      };
    }

    // Partial delivery: preserve already-delivered chats/desktop and keep ONLY failed chats pending in outbox
    // so recovery retries only the failed chats without ever duplicating succeeded recipients or releasing budget.
    const deliveredChannels = buildDeliveredChannels(current.desktopDelivered, deliveredChats);
    const partialReason =
      deliveredChats.length > 0 ? 'partial_telegram_delivery' : 'telegram_delivery_failed';
    const updated = s.inTransaction(() => {
      s.updateDispatch(ledgerId, {
        telegramPendingChats: failedChats,
        telegramDeliveredChats: deliveredChats,
        updatedAt: ctx.now(),
      });
      return s.updateLedgerDelivery(ledgerId, {
        channelsDelivered: deliveredChannels,
        countsTowardBudget: current.countsTowardBudget,
        reason: partialReason,
      });
    });
    if (updated) emitDispatched(updated);
    return {
      decision: updated?.decision ?? 'pending',
      reason: partialReason,
      deliveredChannels,
      deliveredChatIds: deliveredChats,
      failedChatIds: failedChats,
    };
  }

  async function recoverPendingDispatches(): Promise<void> {
    const s = store();
    const pending = s.listPendingDispatches();
    for (const dispatch of pending) {
      if (
        dispatch.desktopPending &&
        !dispatch.desktopDelivered &&
        dispatch.desktopPayload &&
        dispatch.sourceKind !== 'reminder' &&
        dispatch.sourceKind !== 'presence' &&
        ctx.has('notifications')
      ) {
        let ok = false;
        try {
          ctx.use('notifications').post(dispatch.desktopPayload);
          ok = true;
        } catch {
          ok = false;
        }
        confirmDesktopDelivery(dispatch.ledgerId, ok);
      }

      const refreshed = s.getDispatch(dispatch.ledgerId);
      if (refreshed && refreshed.telegramPendingChats.length > 0) {
        await trackDelivery(dispatchTelegramPending(dispatch.ledgerId));
      } else if (refreshed && !refreshed.desktopPending) {
        settleDispatchIfComplete(dispatch.ledgerId, 'recovery_failed');
      }
    }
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
      hasTelegramPending: boolean;
      telegramTargetChats: string[];
    };

    const plan = s.inTransaction((): CommitPlan => {
      const prefs = s.getPreferences();

      // 2. Durable deduplication & crash-pending resume across restarts.
      const existing = s.findTerminalOrPendingLedgerByDedupKey(candidate.dedupKey);
      if (existing) {
        if (existing.decision === 'pending') {
          const existingDispatch = s.getDispatch(existing.id);
          if (
            existingDispatch &&
            (candidate.sourceKind === 'reminder' || candidate.sourceKind === 'presence') &&
            existingDispatch.desktopPending &&
            !existingDispatch.desktopDelivered
          ) {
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
          hasTelegramPending: false,
          telegramTargetChats: [],
        };
      }

      // Check channel restriction early for restricted callers (e.g. telegram_send from a desktop-only routine).
      const requestedChannels = expandChannel(resolvedChannel).filter(ch =>
        candidate.restrictToChannels ? candidate.restrictToChannels.includes(ch) : true,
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
            summary: (safeBody || safeTitle).slice(0, MAX_SUMMARY_CHARS),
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
              summary: (safeBody || safeTitle).slice(0, MAX_SUMMARY_CHARS),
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
              summary: (safeBody || safeTitle).slice(0, MAX_SUMMARY_CHARS),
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
        desktopPending: desktopApproved,
        desktopDelivered: false,
        desktopPayload: dispatchDesktopNotice,
        telegramPendingChats: telegramTargetChats,
        telegramDeliveredChats: [],
        telegramPayload,
        countsTowardBudget,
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
      delivery = trackDelivery(dispatchTelegramPending(plan.ledgerEntry.id));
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
