import { randomUUID } from 'node:crypto';
import type {
  Briefing,
  BriefingKind,
  BriefingNoiseCounters,
  BriefingSections,
} from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import { collectBriefingSources } from './briefing-collect.js';
import {
  briefingTitle,
  buildCursorFromDeliveredPlans,
  fitSectionsToCharBudget,
  isChannelEligibleForRecipient,
  type PendingBriefingPayload,
  type RecipientPlan,
  sectionsChangeCount,
  sha256Hex,
} from './briefing-helpers.js';
import type { ProactivityGate } from './gate.js';
import {
  expandChannel,
  resolveEffectiveDeliveryPolicy,
  sanitizeOutreachObject,
} from './policy.js';
import {
  BRIEFING_CATCHUP_WINDOW_MS,
  type BriefingCursorRecord,
  DIGEST_MAX_ITEMS_PER_BRIEFING,
  MAX_BRIEFING_RENDERED_CHARS,
  type ProactiveDeliveryOutcome,
  type ProactivityPreferences,
} from './schema.js';
import type { ProactivityStore } from './store.js';
import { isInQuietHours, localDateKeyInTimeZone, slotScheduledMsInTimeZone } from './time.js';

export function createBriefingEngine(
  store: () => ProactivityStore,
  gate: () => ProactivityGate,
  ctx: ModuleContext,
  emitBriefing: (briefing: Briefing) => void,
  reconcileUnhandledRoutineRuns?: () => void,
) {
  let serialChain = Promise.resolve();

  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = serialChain.catch(() => {}).then(fn);
    serialChain = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  function commitDeliveredOrFailedBriefing(
    payload: PendingBriefingPayload,
    outcome: ProactiveDeliveryOutcome,
  ): Briefing {
    const s = store();
    const nowMs = ctx.now();
    const desktopOk = outcome.deliveredChannels.includes('desktop');
    const succeededKeys = new Set<string>();
    if (desktopOk) succeededKeys.add('desktop');
    for (const chatId of outcome.deliveredChatIds) {
      succeededKeys.add(`telegram:${chatId}`);
    }

    const succeededPlans = payload.recipientPlans.filter(p => succeededKeys.has(p.recipientKey));
    if (succeededPlans.length === 0 || outcome.deliveredChannels.length === 0) {
      // Total delivery failure: do NOT consume slot_key, do NOT mark digest items included, do NOT advance cursors!
      return s.inTransaction(() => {
        s.deletePendingBriefingCommit(payload.briefingId);
        return s.insertBriefing({
          id: payload.briefingId,
          kind: payload.kind,
          slotKey: null,
          windowStartAt: payload.windowStartAt,
          windowEndAt: payload.windowEndAt,
          outcome: 'failed',
          digestItemCount: 0,
          taskChangeCount: 0,
          routineChangeCount: 0,
          memoryChangeCount: 0,
          fingerprint: payload.fingerprint,
          sections: null,
          renderedText: null,
          deliveryChannels: [],
          createdAt: nowMs,
        });
      });
    }

    const { cursor, deliveredDigestIds, mergedSections, mergedRenderedText } =
      buildCursorFromDeliveredPlans(payload, succeededPlans, nowMs);

    const briefing = s.inTransaction(() => {
      const row = s.insertBriefing({
        id: payload.briefingId,
        kind: payload.kind,
        slotKey: payload.slotKey,
        windowStartAt: payload.windowStartAt,
        windowEndAt: payload.windowEndAt,
        outcome: 'delivered',
        digestItemCount: mergedSections.digestItems.length,
        taskChangeCount: mergedSections.taskChanges.length,
        routineChangeCount:
          mergedSections.routineRuns.length + mergedSections.routineDeactivations.length,
        memoryChangeCount:
          mergedSections.workstreams.length + mergedSections.memoryFacts.length,
        fingerprint: payload.fingerprint,
        sections: mergedSections,
        renderedText: mergedRenderedText,
        deliveryChannels: outcome.deliveredChannels,
        createdAt: nowMs,
      });
      s.markDigestItemsIncluded(deliveredDigestIds, payload.briefingId, nowMs);
      s.saveBriefingCursor(cursor);
      s.deletePendingBriefingCommit(payload.briefingId);
      return row;
    });

    emitBriefing(briefing);
    return briefing;
  }

  async function reconcilePendingBriefingCommits(): Promise<void> {
    const s = store();
    const pending = s.listPendingBriefingCommits();
    for (const rec of pending) {
      let payload: PendingBriefingPayload;
      try {
        payload = JSON.parse(rec.payloadJson) as PendingBriefingPayload;
      } catch {
        s.deletePendingBriefingCommit(rec.briefingId);
        continue;
      }
      const ledger = s.getLedgerEntry(rec.ledgerId);
      const dispatch = s.getDispatch(rec.ledgerId);
      if (!ledger) {
        s.deletePendingBriefingCommit(rec.briefingId);
        continue;
      }
      // Reconstruct delivered channels & chat IDs from ledger + dispatch (if still present).
      const deliveredChatIds = dispatch?.telegramDeliveredChats ?? [];
      // If dispatch was already deleted after full success on Telegram, every Telegram plan succeeded.
      const inferredChatIds =
        deliveredChatIds.length > 0
          ? deliveredChatIds
          : ledger.channelsDelivered.includes('telegram')
            ? payload.recipientPlans
                .filter(p => p.recipientKey.startsWith('telegram:'))
                .map(p => p.recipientKey.slice('telegram:'.length))
            : [];
      const outcome: ProactiveDeliveryOutcome = {
        decision: ledger.decision,
        reason: ledger.reason,
        deliveredChannels: ledger.channelsDelivered,
        deliveredChatIds: inferredChatIds,
        failedChatIds: dispatch?.telegramPendingChats ?? [],
      };
      commitDeliveredOrFailedBriefing(payload, outcome);
    }
  }

  async function generateBriefingInternal(options?: {
    kind?: BriefingKind | undefined;
    slotKey?: string | null | undefined;
    force?: boolean | undefined;
    deliver?: boolean | undefined;
  }): Promise<Briefing> {
    if (reconcileUnhandledRoutineRuns) {
      reconcileUnhandledRoutineRuns();
    }

    const s = store();
    const nowMs = ctx.now();
    const prefs: ProactivityPreferences = s.getPreferences();
    const kind: BriefingKind = options?.kind ?? 'on_demand';
    const slotKey = options?.slotKey ?? null;
    const force = Boolean(options?.force);
    const deliver = options?.deliver ?? (kind !== 'on_demand');

    // Expire stale pending digest items (> 7 days old) before assembly.
    s.expireOldDigestItems(nowMs);

    const cursor = s.getBriefingCursor('default');
    const windowStartAt = cursor.lastDeliveredAt ?? cursor.lastCheckedAt;

    const noiseCounters: BriefingNoiseCounters = {
      silentRoutineRuns: 0,
      skippedRoutineRuns: 0,
      droppedEventDecisions: 0,
      activeTasksUnchanged: 0,
    };

    const {
      nonMutedDigests,
      taskCandidates,
      taskSilentHashes,
      taskLeadingMs,
      taskLeadingId,
      taskTrailingWatermark,
      routineRunCandidates,
      routineDeactCandidates,
      routineSilentStates,
      runLeadingMs,
      runLeadingId,
      runTrailingWatermark,
      decisionWmMs,
      decisionWmId,
      workstreamCandidates,
      workstreamSilentHashes,
      wsLeadingMs,
      wsLeadingPath,
      wsTrailingWatermark,
      memoryFactCandidates,
      factLeadingMs,
      factLeadingId,
      factTrailingWatermark,
    } = collectBriefingSources({ s, ctx, cursor, prefs, nowMs, noiseCounters });

    // 5. Build recipient-scoped plans (H4 + M5).
    const briefingPolicy = resolveEffectiveDeliveryPolicy(s, {
      topic: 'briefings',
      baseDelivery: 'immediate',
      sourceKind: 'briefing',
      prefs,
      nowMs,
    });

    const buildRecipientPlan = (
      recipientKey: string,
      filter: null | { kind: 'desktop' } | { kind: 'telegram'; chatId: string },
    ): RecipientPlan => {
      const eligibleDigests = filter
        ? nonMutedDigests.filter(d =>
            isChannelEligibleForRecipient(d.deliveryChannel, d.deliveryTarget, filter),
          )
        : nonMutedDigests;
      const eligibleRuns = filter
        ? routineRunCandidates.filter(r =>
            isChannelEligibleForRecipient(r.channel, r.target, filter),
          )
        : routineRunCandidates;
      const eligibleDeacts = filter
        ? routineDeactCandidates.filter(d =>
            isChannelEligibleForRecipient(d.channel, d.target, filter),
          )
        : routineDeactCandidates;

      const rawSections: BriefingSections = {
        digestItems: eligibleDigests.slice(0, DIGEST_MAX_ITEMS_PER_BRIEFING).map(item => ({
          id: item.id,
          sourceKind: item.sourceKind,
          sourceId: item.sourceId,
          topic: item.topic,
          title: item.title,
          summary: item.summary,
          reason: item.reason,
          createdAt: item.createdAt,
        })),
        taskChanges: taskCandidates.map(t => t.entry),
        routineRuns: eligibleRuns.map(r => r.entry),
        routineDeactivations: eligibleDeacts.map(d => d.entry),
        workstreams: workstreamCandidates.map(w => w.entry),
        memoryFacts: memoryFactCandidates.map(f => f.entry),
        noiseCounters,
      };
      const safeSections = sanitizeOutreachObject(rawSections);
      const fitted = fitSectionsToCharBudget(kind, safeSections, MAX_BRIEFING_RENDERED_CHARS);
      return {
        recipientKey,
        sections: fitted.sections,
        renderedText: fitted.renderedText,
        digestIds: fitted.sections.digestItems.map(d => d.id),
        taskCount: fitted.sections.taskChanges.length,
        routineRunIds: fitted.sections.routineRuns.map(r => r.runId),
        routineDeactIds: fitted.sections.routineDeactivations.map(d => d.automationId),
        workstreamCount: fitted.sections.workstreams.length,
        memoryFactCount: fitted.sections.memoryFacts.length,
      };
    };

    const recipientPlans: RecipientPlan[] = [];
    let noChannelAvailable = false;
    if (!deliver) {
      recipientPlans.push(buildRecipientPlan('inline', null));
    } else {
      const wantDesktop = expandChannel(briefingPolicy.channel).includes('desktop');
      const wantTelegram = expandChannel(briefingPolicy.channel).includes('telegram');
      const tgStatus = ctx.has('channels') ? ctx.use('channels').status() : null;
      const pairedChats =
        wantTelegram && tgStatus && tgStatus.enabled && tgStatus.tokenConfigured
          ? tgStatus.allowedChatIds
          : [];

      if (wantDesktop) {
        const plan = buildRecipientPlan('desktop', { kind: 'desktop' });
        if (sectionsChangeCount(plan.sections) > 0 || force) {
          recipientPlans.push(plan);
        }
      }
      for (const chatId of pairedChats) {
        const plan = buildRecipientPlan(`telegram:${chatId}`, { kind: 'telegram', chatId });
        if (sectionsChangeCount(plan.sections) > 0 || force) {
          recipientPlans.push(plan);
        }
      }
      if (!wantDesktop && pairedChats.length === 0) {
        noChannelAvailable = true;
      }
    }

    const totalRawChanges =
      nonMutedDigests.length +
      taskCandidates.length +
      routineRunCandidates.length +
      routineDeactCandidates.length +
      workstreamCandidates.length +
      memoryFactCandidates.length;

    const totalDeliverableChanges = recipientPlans.reduce(
      (sum, plan) => sum + sectionsChangeCount(plan.sections),
      0,
    );

    const fingerprint = sha256Hex({
      plans: recipientPlans.map(p => ({
        key: p.recipientKey,
        digest: p.digestIds,
        tasks: p.sections.taskChanges.map(t => [t.taskId, t.status, t.summary, t.error]),
        routineRuns: p.sections.routineRuns.map(r => [r.runId, r.status, r.summary, r.error]),
        routineDeactivations: p.sections.routineDeactivations.map(d => [
          d.automationId,
          d.disabledReason,
          d.disabledAt,
        ]),
        workstreams: p.sections.workstreams.map(w => [w.path, w.lifecycleStatus, w.goal, w.summary]),
        memoryFacts: p.sections.memoryFacts.map(f => [f.id, f.status, f.fact]),
      })),
    });

    const briefingId = randomUUID();

    // If delivery is requested, changes exist, but NO delivery channel is available at all (e.g. Telegram unpaired),
    // still run through gate so ledger records `suppressed_no_channel` and outcome is `'failed'`.
    if (deliver && noChannelAvailable && (totalRawChanges > 0 || force)) {
      const gateRes = gate().submit({
        dedupKey: slotKey ? `briefing:${slotKey}` : `briefing:${briefingId}`,
        sourceKind: 'briefing',
        sourceId: briefingId,
        topic: 'briefings',
        urgency: 'normal',
        deferInsteadOfDigestOnQuiet: kind !== 'on_demand',
        title: briefingTitle(kind),
        body: 'Briefing ready but no delivery channel is available.',
        noticeKind: 'briefing',
        noticeEventId: `briefing:${briefingId}`,
      });
      const outcome = gateRes.decision === 'deferred_quiet' ? 'deferred' : 'failed';
      return {
        id: briefingId,
        kind,
        slotKey: null,
        windowStartAt: new Date(windowStartAt).toISOString(),
        windowEndAt: new Date(nowMs).toISOString(),
        outcome,
        digestItemCount: 0,
        taskChangeCount: 0,
        routineChangeCount: 0,
        memoryChangeCount: 0,
        fingerprint,
        sections: null,
        renderedText: null,
        deliveryChannels: [],
        createdAt: new Date(nowMs).toISOString(),
      };
    }

    // Silence invariant: emit zero notifications / Telegram messages when nothing deliverable changed.
    const isSilent =
      (totalDeliverableChanges === 0 && !force) ||
      (!force && totalDeliverableChanges > 0 && fingerprint === cursor.lastDeliveredFingerprint);

    if (isSilent) {
      const silentSlotKey = totalRawChanges === 0 ? slotKey : null;
      const silentBriefing = s.inTransaction(() => {
        const row = s.insertBriefing({
          id: briefingId,
          kind,
          slotKey: silentSlotKey,
          windowStartAt,
          windowEndAt: nowMs,
          outcome: 'silent_no_changes',
          digestItemCount: 0,
          taskChangeCount: 0,
          routineChangeCount: 0,
          memoryChangeCount: 0,
          fingerprint,
          sections: null,
          renderedText: null,
          deliveryChannels: [],
          createdAt: nowMs,
        });
        const nextCursor: BriefingCursorRecord = {
          ...cursor,
          lastCheckedAt: nowMs,
          taskWatermarkMs: taskLeadingMs,
          taskWatermarkId: taskLeadingId,
          routineRunWatermarkMs: runLeadingMs,
          routineRunWatermarkId: runLeadingId,
          routineDecisionWatermarkMs: decisionWmMs,
          routineDecisionWatermarkId: decisionWmId,
          memoryRecordWatermarkMs: wsLeadingMs,
          memoryRecordWatermarkPath: wsLeadingPath,
          memoryFactWatermarkMs: factLeadingMs,
          memoryFactWatermarkId: factLeadingId,
          snapshotHashes: {
            tasks: { ...cursor.snapshotHashes.tasks, ...taskSilentHashes },
            // Always persist routine reactivations / cleared states even on silent briefings (M6)!
            routines: { ...cursor.snapshotHashes.routines, ...routineSilentStates },
            workstreams: { ...cursor.snapshotHashes.workstreams, ...workstreamSilentHashes },
          },
          updatedAt: nowMs,
        };
        s.saveBriefingCursor(nextCursor);
        return row;
      });
      return silentBriefing;
    }

    const pendingPayload: PendingBriefingPayload = {
      briefingId,
      kind,
      slotKey,
      windowStartAt,
      windowEndAt: nowMs,
      fingerprint,
      noiseCounters,
      baseCursor: cursor,
      recipientPlans,
      taskMeta: taskCandidates.map(t => ({
        isTerminal: t.isTerminal,
        ts: t.ts,
        id: t.id,
        statusHash: t.statusHash,
      })),
      taskLeadingWatermark: { ms: taskLeadingMs, id: taskLeadingId },
      taskTrailingWatermark,
      taskSilentHashes,
      routineRunMeta: Object.fromEntries(
        routineRunCandidates.map(r => [r.id, { ts: r.ts, id: r.id }]),
      ),
      routineRunLeadingWatermark: { ms: runLeadingMs, id: runLeadingId },
      routineRunTrailingWatermark: runTrailingWatermark,
      routineRunTotalCandidates: routineRunCandidates.length,
      routineDecisionWatermark: { ms: decisionWmMs, id: decisionWmId },
      routineDeactStates: Object.fromEntries(
        routineDeactCandidates.map(d => [d.entry.automationId, d.state]),
      ),
      routineSilentStates,
      workstreamMeta: workstreamCandidates.map(w => ({
        ts: w.ts,
        path: w.path,
        wsHash: w.wsHash,
      })),
      workstreamLeadingWatermark: { ms: wsLeadingMs, path: wsLeadingPath },
      workstreamTrailingWatermark: wsTrailingWatermark,
      workstreamSilentHashes,
      memoryFactMeta: memoryFactCandidates.map(f => ({ ts: f.ts, id: f.id })),
      memoryFactLeadingWatermark: { ms: factLeadingMs, id: factLeadingId },
      memoryFactTrailingWatermark: factTrailingWatermark,
    };

    // Inline on-demand return without pushing desktop/Telegram pings.
    if (!deliver) {
      const inlinePlan = recipientPlans[0]!;
      const { cursor: nextCursor, deliveredDigestIds, mergedSections, mergedRenderedText } =
        buildCursorFromDeliveredPlans(pendingPayload, [inlinePlan], nowMs);
      return s.inTransaction(() => {
        const row = s.insertBriefing({
          id: briefingId,
          kind,
          slotKey,
          windowStartAt,
          windowEndAt: nowMs,
          outcome: 'delivered',
          digestItemCount: mergedSections.digestItems.length,
          taskChangeCount: mergedSections.taskChanges.length,
          routineChangeCount:
            mergedSections.routineRuns.length + mergedSections.routineDeactivations.length,
          memoryChangeCount:
            mergedSections.workstreams.length + mergedSections.memoryFacts.length,
          fingerprint,
          sections: mergedSections,
          renderedText: mergedRenderedText,
          deliveryChannels: [],
          createdAt: nowMs,
        });
        s.markDigestItemsIncluded(deliveredDigestIds, briefingId, nowMs);
        s.saveBriefingCursor(nextCursor);
        return row;
      });
    }

    // Build per-channel payloads for the gate (H4: each Telegram chat receives ONLY its scoped rendered text).
    const desktopPlan = recipientPlans.find(p => p.recipientKey === 'desktop');
    const telegramPlans = recipientPlans.filter(p => p.recipientKey.startsWith('telegram:'));
    const telegramPerChatTexts: Record<string, string> | undefined =
      telegramPlans.length > 0
        ? Object.fromEntries(
            telegramPlans.map(p => [p.recipientKey.slice('telegram:'.length), p.renderedText]),
          )
        : undefined;

    const restrictToChannels: Array<'desktop' | 'telegram'> = [];
    if (desktopPlan) restrictToChannels.push('desktop');
    if (telegramPlans.length > 0) restrictToChannels.push('telegram');

    const primaryBody = desktopPlan?.renderedText ?? telegramPlans[0]?.renderedText ?? '';

    const gateResult = gate().submit({
      dedupKey: slotKey ? `briefing:${slotKey}` : `briefing:${briefingId}`,
      sourceKind: 'briefing',
      sourceId: briefingId,
      topic: 'briefings',
      urgency: 'normal',
      restrictToChannels,
      deferInsteadOfDigestOnQuiet: kind !== 'on_demand',
      title: briefingTitle(kind),
      body: primaryBody,
      telegramText: telegramPlans[0]?.renderedText,
      telegramPerChatTexts,
      noticeKind: 'briefing',
      noticeEventId: `briefing:${briefingId}`,
    });

    if (gateResult.decision === 'deferred_quiet') {
      return {
        id: briefingId,
        kind,
        slotKey: null,
        windowStartAt: new Date(windowStartAt).toISOString(),
        windowEndAt: new Date(nowMs).toISOString(),
        outcome: 'deferred',
        digestItemCount: 0,
        taskChangeCount: 0,
        routineChangeCount: 0,
        memoryChangeCount: 0,
        fingerprint,
        sections: null,
        renderedText: null,
        deliveryChannels: [],
        createdAt: new Date(nowMs).toISOString(),
      };
    }

    if (gateResult.decision !== 'delivered' && gateResult.decision !== 'pending') {
      const outcome =
        gateResult.decision === 'suppressed_no_channel' || gateResult.decision === 'failed'
          ? 'failed'
          : 'deferred';
      return {
        id: briefingId,
        kind,
        slotKey: null,
        windowStartAt: new Date(windowStartAt).toISOString(),
        windowEndAt: new Date(nowMs).toISOString(),
        outcome,
        digestItemCount: 0,
        taskChangeCount: 0,
        routineChangeCount: 0,
        memoryChangeCount: 0,
        fingerprint,
        sections: null,
        renderedText: null,
        deliveryChannels: [],
        createdAt: new Date(nowMs).toISOString(),
      };
    }

    // Persist pending commit metadata so a crash mid-delivery can reconcile cleanly on restart (H5).
    s.savePendingBriefingCommit({
      briefingId,
      ledgerId: gateResult.ledgerId,
      payloadJson: JSON.stringify(pendingPayload),
      createdAt: nowMs,
    });

    // H5: Wait for actual channel delivery BEFORE advancing cursors, marking digest items included, or consuming slot_key!
    const deliveryOutcome = await gateResult.delivery;
    return commitDeliveredOrFailedBriefing(pendingPayload, deliveryOutcome);
  }

  function generateBriefing(options?: {
    kind?: BriefingKind | undefined;
    force?: boolean | undefined;
    deliver?: boolean | undefined;
  }): Promise<Briefing> {
    return enqueue(() => generateBriefingInternal(options));
  }

  function drainDue(): Promise<Briefing[]> {
    return enqueue(async () => {
      const s = store();
      const nowMs = ctx.now();
      const prefs = s.getPreferences();
      const tz = prefs.quietHours.timezone;
      const dateKey = localDateKeyInTimeZone(nowMs, tz);

      const slots: Array<{ kind: 'morning' | 'evening'; minute: number }> = [];
      if (prefs.briefings.morningEnabled) {
        slots.push({ kind: 'morning', minute: prefs.briefings.morningMinute });
      }
      if (prefs.briefings.eveningEnabled) {
        slots.push({ kind: 'evening', minute: prefs.briefings.eveningMinute });
      }

      const results: Briefing[] = [];
      for (const slot of slots) {
        const slotKey = `${slot.kind}:${dateKey}`;
        if (s.hasBriefingSlot(slotKey)) continue;
        const scheduledMs = slotScheduledMsInTimeZone(dateKey, slot.minute, tz);
        const elapsed = nowMs - scheduledMs;
        if (elapsed < 0 || elapsed > BRIEFING_CATCHUP_WINDOW_MS) continue;
        if (isInQuietHours(nowMs, prefs.quietHours)) {
          const deferred = await generateBriefingInternal({
            kind: slot.kind,
            slotKey,
            force: false,
            deliver: true,
          });
          results.push(deferred);
          continue;
        }
        const briefing = await generateBriefingInternal({
          kind: slot.kind,
          slotKey,
          force: false,
          deliver: true,
        });
        results.push(briefing);
      }
      return results;
    });
  }

  return {
    generateBriefing,
    drainDue,
    reconcilePendingBriefingCommits,
  };
}

export type BriefingEngine = ReturnType<typeof createBriefingEngine>;
