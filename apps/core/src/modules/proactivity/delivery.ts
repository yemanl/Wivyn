import type { DeliveryChannel } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import type { PendingBriefingPayload } from './briefing-helpers.js';
import { type Recipient, routeAllows } from './policy.js';
import type { ProactiveDeliveryOutcome, ProactiveDispatchRecord, ProactiveLedgerEntry } from './schema.js';
import type { ProactivityStore } from './store.js';
import { isInQuietHours } from './time.js';

function buildDeliveredChannels(
  desktopDelivered: boolean,
  telegramDeliveredChats: readonly string[],
): DeliveryChannel[] {
  const out: DeliveryChannel[] = [];
  if (desktopDelivered) out.push('desktop');
  if (telegramDeliveredChats.length > 0) out.push('telegram');
  return out;
}

export function createDeliveryQueue(
  store: () => ProactivityStore,
  ctx: ModuleContext,
  emitDispatched: (entry: ProactiveLedgerEntry) => void,
) {
  const inFlight = new Set<Promise<unknown>>();

  function trackDelivery<T>(promise: Promise<T>): Promise<T> {
    inFlight.add(promise);
    const remove = () => inFlight.delete(promise);
    void promise.then(remove, remove);
    return promise;
  }

  async function flushDeliveries(): Promise<void> {
    while (inFlight.size > 0) {
      await Promise.allSettled([...inFlight]);
    }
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
    if (!dispatch || !dispatch.desktopPending || !delivered) return;
    s.updateDispatch(ledgerId, {
      desktopPending: false,
      desktopDelivered: delivered,
      updatedAt: ctx.now(),
    });
    settleDispatchIfComplete(ledgerId, 'desktop_delivery_failed');
  }

  function allowed(dispatch: ProactiveDispatchRecord, recipient: Recipient): boolean {
    const s = store();
    const ledger = s.getLedgerEntry(dispatch.ledgerId);
    if (!ledger) return false;
    if (recipient !== 'desktop') {
      const status = ctx.has('channels') && ctx.use('channels').status();
      if (
        !status ||
        !status.enabled ||
        !status.tokenConfigured ||
        !status.allowedChatIds.includes(recipient.slice(9))
      )
        return false;
    }
    const route = dispatch.route ?? { sourceKind: ledger.sourceKind, topic: ledger.topic };
    if (!dispatch.route && !['reminder', 'presence'].includes(dispatch.sourceKind)) return false;
    if (!routeAllows(s, ctx, route, recipient, true)) return false;
    const urgent =
      ledger.urgency === 'urgent' &&
      (!route.automationId ||
        (ctx.has('automations') && ctx.use('automations').get(route.automationId)?.urgency === 'urgent'));
    if (!urgent && isInQuietHours(ctx.now(), s.getPreferences().quietHours)) return false;
    if (dispatch.sourceKind !== 'briefing') return urgent || s.reserveBudget(dispatch.ledgerId, ctx.now());
    const raw = s.pendingPayload(dispatch.ledgerId);
    if (!raw) return false;
    const payload = JSON.parse(raw) as PendingBriefingPayload;
    const plan = payload.recipientPlans.find(p => p.recipientKey === recipient);
    return !!plan && plan.routes.every(r => routeAllows(s, ctx, r, recipient, false));
  }

  const workers = new Map<string, Promise<ProactiveDeliveryOutcome>>();
  function dispatchTelegramPending(ledgerId: string): Promise<ProactiveDeliveryOutcome> {
    const active = workers.get(ledgerId);
    if (active) return active;
    const work = Promise.resolve()
      .then(() => sendRemaining(ledgerId))
      .finally(() => workers.delete(ledgerId));
    workers.set(ledgerId, work);
    return trackDelivery(work);
  }

  async function sendRemaining(ledgerId: string): Promise<ProactiveDeliveryOutcome> {
    const s = store();
    const initial = s.getDispatch(ledgerId);
    let sentCount = 0;
    let deferred = false;
    for (const chatId of initial?.telegramPendingChats ?? []) {
      const current = s.getDispatch(ledgerId);
      if (!current?.telegramPendingChats.includes(chatId)) continue;
      const payload = current.telegramPayload;
      const text = payload?.perChat?.[chatId] ?? payload?.defaultText;
      const beforeSend = () => allowed(current, `telegram:${chatId}`);
      if (!ctx.has('channels') || !text || !beforeSend()) {
        deferred = true;
        continue;
      }
      const start = payload?.progress?.[chatId] ?? 0;
      const confirmed = (next: number, complete: boolean) => {
        s.inTransaction(() => {
          const row = s.getDispatch(ledgerId);
          if (!row?.telegramPendingChats.includes(chatId)) return;
          const delivered = complete ? [...row.telegramDeliveredChats, chatId] : row.telegramDeliveredChats;
          s.updateDispatch(ledgerId, {
            telegramPayload: { ...payload, progress: { ...payload?.progress, [chatId]: next } },
            telegramDeliveredChats: delivered,
            telegramPendingChats: complete
              ? row.telegramPendingChats.filter(id => id !== chatId)
              : row.telegramPendingChats,
            updatedAt: ctx.now(),
          });
          s.updateLedgerDelivery(ledgerId, {
            channelsDelivered: buildDeliveredChannels(row.desktopDelivered, delivered),
          });
        });
      };
      try {
        const result = await ctx.use('channels').sendToOwner(text, {
          chatId,
          progress: { start, beforeSend, confirmed },
        });
        if (result.deferred || (!result.chatIds.includes(chatId) && !result.failedChatIds?.includes(chatId)))
          deferred = true;
        sentCount += result.sentCount;
        if (result.chatIds.includes(chatId)) confirmed(start + result.sentCount, true);
      } catch {
        // Only an explicit permanent rejection can discard unconfirmed work.
        deferred = true;
      }
    }
    const row = s.getDispatch(ledgerId);
    const failedChatIds = row?.telegramPendingChats ?? [];
    const deliveredChatIds = row?.telegramDeliveredChats ?? [];
    if (
      row &&
      failedChatIds.length &&
      !deferred &&
      !row.desktopPending &&
      !row.desktopDelivered &&
      !deliveredChatIds.length &&
      !Object.keys(row.telegramPayload?.progress ?? {}).length &&
      row.sourceKind !== 'reminder' &&
      row.sourceKind !== 'presence'
    ) {
      const failed = s.inTransaction(() => {
        s.deleteDispatch(ledgerId);
        return s.updateLedgerDelivery(ledgerId, {
          decision: 'failed',
          reason: 'telegram_delivery_failed',
          channelsDelivered: [],
          countsTowardBudget: false,
        });
      });
      if (failed) emitDispatched(failed);
    } else if (row && failedChatIds.length) {
      s.updateLedgerDelivery(ledgerId, {
        channelsDelivered: buildDeliveredChannels(row.desktopDelivered, deliveredChatIds),
        reason: deferred ? 'delivery_deferred' : 'partial_telegram_delivery',
      });
    }
    const ledger = settleDispatchIfComplete(ledgerId);
    return {
      decision: ledger?.decision ?? 'failed',
      reason: ledger?.reason ?? 'missing_dispatch',
      deliveredChannels: ledger?.channelsDelivered ?? [],
      deliveredChatIds,
      failedChatIds,
      sentCount,
    };
  }

  async function recoverPendingDispatches(ids = store().pendingDispatchIds()): Promise<void> {
    const s = store();
    // Snapshot identities before any await. Rows can be added or deleted during network I/O.
    for (const id of ids) {
      const dispatch = s.getDispatch(id);
      if (!dispatch) continue;
      if (dispatch.desktopPending) {
        let ok = false;
        try {
          if (dispatch.sourceKind === 'reminder' || dispatch.sourceKind === 'presence') {
            const status =
              ctx.has('pulse') &&
              ctx
                .use('pulse')
                .replayDesktop(dispatch.sourceKind, dispatch.sourceId, () => allowed(dispatch, 'desktop'));
            if (status === 'obsolete') {
              s.updateDispatch(id, { desktopPending: false, updatedAt: ctx.now() });
              settleDispatchIfComplete(id, 'obsolete_desktop_source');
            }
            ok = status === 'delivered';
          } else if (dispatch.desktopPayload && ctx.has('notifications') && allowed(dispatch, 'desktop')) {
            ctx.use('notifications').post(dispatch.desktopPayload);
            ok = true;
          }
        } catch {
          // Keep the unconfirmed desktop leg for a later retry.
        }
        confirmDesktopDelivery(id, ok);
      }
      if (s.getDispatch(id)?.telegramPendingChats.length) await dispatchTelegramPending(id);
      else settleDispatchIfComplete(id);
    }
  }

  return {
    confirmDesktopDelivery,
    dispatchTelegramPending,
    recoverPendingDispatches,
    flushDeliveries,
    allowed,
  };
}
