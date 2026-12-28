import { randomUUID } from 'node:crypto';
import type { Briefing, BriefingKind, BriefingNoiseCounters } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import { collectBriefingSources } from './briefing-collect.js';
import {
  briefingTitle,
  type Change,
  emptyPlan,
  nextPart,
  type PendingBriefingPayload,
  projection,
  renderBriefingTextUncapped,
  sha256Hex,
} from './briefing-helpers.js';
import type { ProactivityGate } from './gate.js';
import {
  expandChannel,
  type Recipient,
  resolveEffectiveDeliveryPolicy,
  routeAllows,
  sanitizeOutreachObject,
} from './policy.js';
import {
  BRIEFING_CATCHUP_WINDOW_MS,
  DIGEST_MAX_ITEMS_PER_BRIEFING,
  MAX_BRIEFING_RENDERED_CHARS,
} from './schema.js';
import type { ProactivityStore } from './store.js';
import { isInQuietHours, localDateKeyInTimeZone, slotScheduledMsInTimeZone } from './time.js';

type Options = {
  kind?: BriefingKind | undefined;
  slotKey?: string;
  force?: boolean | undefined;
  deliver?: boolean | undefined;
  recipient?: Recipient;
};

export function createBriefingEngine(
  store: () => ProactivityStore,
  gate: () => ProactivityGate,
  ctx: ModuleContext,
  emitBriefing: (briefing: Briefing) => void,
  reconcileUnhandledRoutineRuns: () => void,
) {
  let serial = Promise.resolve();
  function enqueue<T>(fn: () => Promise<T>): Promise<T> {
    const run = serial.then(fn);
    serial = run.then(
      () => {},
      () => {},
    );
    return run;
  }

  function pending() {
    return store()
      .listPendingBriefingCommits()
      .map(row => ({
        ledgerId: row.ledgerId,
        payload: JSON.parse(row.payloadJson) as PendingBriefingPayload,
      }));
  }

  function finish(
    payload: PendingBriefingPayload,
    ledgerId?: string,
    recipient: Recipient = 'desktop',
  ): Briefing {
    const s = store();
    const ledger = ledgerId ? s.getLedgerEntry(ledgerId) : undefined;
    const { briefingId, kind, slotKey, windowStartAt, windowEndAt, fingerprint, recipientPlans } = payload;
    const now = ctx.now();
    if (ledgerId && (!ledger || ledger.decision === 'pending' || s.getDispatch(ledgerId))) {
      return {
        id: briefingId,
        kind,
        slotKey: null,
        windowStartAt: new Date(windowStartAt).toISOString(),
        windowEndAt: new Date(windowEndAt).toISOString(),
        createdAt: new Date(now).toISOString(),
        outcome: 'deferred',
        ...projection(),
        fingerprint: null,
        deliveryChannels: [],
      };
    }
    const delivered = !ledgerId || ledger?.decision === 'delivered';
    const desktop = delivered ? recipientPlans.find(p => p.recipientKey === 'desktop') : undefined;
    const row = s.inTransaction(() => {
      const record = s.insertBriefing({
        id: briefingId,
        kind,
        slotKey: delivered ? slotKey : null,
        windowStartAt,
        windowEndAt,
        outcome: delivered ? 'delivered' : 'failed',
        ...projection(desktop),
        fingerprint,
        deliveryChannels: ledger?.channelsDelivered ?? [],
        createdAt: now,
      });
      if (delivered) {
        s.markDigestItemsIncluded(payload.digestIds, briefingId, now);
        for (const [key, version] of payload.versions) s.saveVersion(key, version);
        s.saveVersion('lastDelivered', String(now));
      }
      s.deletePendingBriefingCommit(briefingId);
      return record;
    });
    if (
      desktop &&
      ledger?.channelsDelivered.includes('desktop') &&
      desktop.routes.every(r => routeAllows(s, ctx, r, 'desktop', false)) &&
      routeAllows(s, ctx, { sourceKind: 'briefing', topic: 'briefings' }, 'desktop', true) &&
      !isInQuietHours(now, s.getPreferences().quietHours)
    ) {
      emitBriefing(row);
    }
    const plan = delivered ? recipientPlans.find(p => p.recipientKey === recipient) : undefined;
    return { ...row, ...projection(plan) };
  }

  function recover() {
    const ids = store().pendingDispatchIds();
    return enqueue(async () => {
      await gate().recoverPendingDispatches(ids);
      for (const { payload, ledgerId } of pending()) finish(payload, ledgerId);
    });
  }

  async function generate(options: Options): Promise<Briefing> {
    reconcileUnhandledRoutineRuns();
    const s = store();
    const nowMs = ctx.now();
    const prefs = s.getPreferences();
    const kind = options.kind ?? 'on_demand';
    const deliver = options.deliver ?? kind !== 'on_demand';
    const recipient = options.recipient ?? 'desktop';
    const slotKey = options.slotKey ?? null;
    const briefingId = randomUUID();
    const windowStartAt = Number(s.version('lastDelivered') ?? 0);
    const policy = resolveEffectiveDeliveryPolicy(s, {
      topic: 'briefings',
      sourceKind: 'briefing',
      prefs,
      nowMs,
    });
    const channels = expandChannel(policy.channel);
    const tg = ctx.has('channels') ? ctx.use('channels').status() : undefined;
    const chats = tg?.enabled && tg.tokenConfigured ? tg.allowedChatIds : [];
    const audience: Recipient[] = [];
    if (!deliver) {
      if (recipient === 'desktop' || chats.includes(recipient.slice(9))) audience.push(recipient);
    } else {
      if (channels.includes('desktop')) audience.push('desktop');
      if (channels.includes('telegram')) {
        for (const id of chats) audience.push(`telegram:${id}`);
      }
    }
    const noise: BriefingNoiseCounters = {
      silentRoutineRuns: 0,
      skippedRoutineRuns: 0,
      droppedEventDecisions: 0,
      activeTasksUnchanged: 0,
    };
    const plans = audience.map(key => emptyPlan(key, { ...noise }));
    const reserved = new Set(pending().flatMap(({ payload }) => payload.versions.map(([key]) => key)));
    const versions: [string, string][] = [];
    const digestIds: string[] = [];
    const terminalTasks: string[] = [];
    s.expireOldDigestItems(nowMs);
    let raw = false;
    const changes = collectBriefingSources(s, ctx, (route, name) => {
      for (const plan of plans) {
        if (routeAllows(s, ctx, route, plan.recipientKey, false)) plan.sections.noiseCounters[name]++;
      }
    });
    for (const change of changes) {
      const { route, key, section, version } = change;
      if (reserved.has(key)) continue;
      raw = true;
      const targets = plans.filter(plan => !route || routeAllows(s, ctx, route, plan.recipientKey, false));
      if (!targets.length || targets.some(p => p.sections[section].length >= DIGEST_MAX_ITEMS_PER_BRIEFING))
        continue;
      // One acknowledgment covers all eligible recipients. Tentatively render the whole
      // item for each, rolling it back everywhere if any recipient would lose its suffix.
      const part = nextPart({ ...change, entry: sanitizeOutreachObject(change.entry) }, s.version(key));
      const entry = part.entry;
      const trials = targets.map(plan => {
        (plan.sections[section] as Change['entry'][]).push(entry);
        return renderBriefingTextUncapped(kind, plan.sections);
      });
      if (trials.some(text => text.length > MAX_BRIEFING_RENDERED_CHARS)) {
        for (const target of targets) target.sections[section].pop();
        continue;
      }
      targets.forEach((target, index) => {
        target.renderedText = trials[index]!;
        if (route) target.routes.push(route);
      });
      versions.push([key, part.version]);
      if (part.complete && section === 'digestItems') digestIds.push(version);
      if (key.startsWith('terminal:')) terminalTasks.push(key.slice('terminal:'.length));
    }
    const recipientPlans = plans.filter(p => p.renderedText || options.force);
    for (const plan of recipientPlans) plan.renderedText ||= renderBriefingTextUncapped(kind, plan.sections);
    const fingerprint = sha256Hex(versions);
    const payload: PendingBriefingPayload = {
      briefingId,
      kind,
      slotKey,
      windowStartAt,
      windowEndAt: nowMs,
      fingerprint,
      recipientPlans,
      versions,
      digestIds,
      terminalTasks,
    };
    const unavailable = !audience.length && (raw || options.force);
    if (!recipientPlans.length && !unavailable) {
      return s.insertBriefing({
        id: briefingId,
        kind,
        slotKey,
        windowStartAt,
        windowEndAt: nowMs,
        outcome: 'silent_no_changes',
        ...projection(),
        fingerprint,
        deliveryChannels: [],
        createdAt: nowMs,
      });
    }
    if (!deliver && !unavailable) return finish(payload, undefined, recipient);

    const desktop = recipientPlans.find(p => p.recipientKey === 'desktop');
    const telegram = recipientPlans.filter(p => p.recipientKey !== 'desktop');
    const restrictToChannels: ('desktop' | 'telegram')[] = [];
    if (desktop) restrictToChannels.push('desktop');
    if (telegram.length) restrictToChannels.push('telegram');
    const result = gate().submit(
      {
        dedupKey: `briefing:${slotKey ?? briefingId}`,
        sourceKind: 'briefing',
        sourceId: briefingId,
        topic: 'briefings',
        urgency: 'normal',
        restrictToChannels,
        deferInsteadOfDigestOnQuiet: true,
        title: briefingTitle(kind),
        body: desktop?.renderedText ?? '',
        telegramPerChatTexts: Object.fromEntries(
          telegram.map(p => [p.recipientKey.slice(9), p.renderedText]),
        ),
        noticeKind: 'briefing',
        noticeEventId: `briefing:${briefingId}`,
      },
      payload,
    );
    if (!result.approvedChannels.length) {
      return {
        id: briefingId,
        kind,
        slotKey: null,
        windowStartAt: new Date(windowStartAt).toISOString(),
        windowEndAt: new Date(nowMs).toISOString(),
        createdAt: new Date(nowMs).toISOString(),
        outcome: result.decision === 'suppressed_no_channel' ? 'failed' : 'deferred',
        ...projection(),
        fingerprint: null,
        deliveryChannels: [],
      };
    }
    await result.delivery;
    return finish(payload, result.ledgerId, recipient);
  }

  function drainDue(): Promise<Briefing[]> {
    return enqueue(async () => {
      const s = store();
      const now = ctx.now();
      const { quietHours, briefings } = s.getPreferences();
      const tz = quietHours.timezone;
      const date = localDateKeyInTimeZone(now, tz);
      const results: Briefing[] = [];
      for (const kind of ['morning', 'evening'] as const) {
        if (!briefings[`${kind}Enabled`]) continue;
        const slotKey = `${kind}:${date}`;
        if (s.hasBriefingSlot(slotKey) || pending().some(p => p.payload.slotKey === slotKey)) continue;
        const elapsed = now - slotScheduledMsInTimeZone(date, briefings[`${kind}Minute`], tz);
        if (elapsed >= 0 && elapsed <= BRIEFING_CATCHUP_WINDOW_MS) {
          results.push(await generate({ kind, slotKey, deliver: true }));
        }
      }
      return results;
    });
  }

  return {
    generateBriefing: (options: Options = {}) => enqueue(() => generate(options)),
    drainDue,
    recover,
    idle: () => serial,
  };
}

export type BriefingEngine = ReturnType<typeof createBriefingEngine>;
