import { randomUUID } from 'node:crypto';
import type { Briefing, BriefingKind, BriefingNoiseCounters } from '@wivyn/protocol';
import type { ModuleContext } from '../../runtime/module.js';
import { collectBriefingSources } from './briefing-collect.js';
import {
  briefingTitle,
  type Change,
  type BriefingCall,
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
  call?: BriefingCall;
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

  function eligible(recipient: Recipient, routes: import('./schema.js').Route[]) {
    if (recipient !== 'desktop') {
      const tg = ctx.has('channels') && ctx.use('channels').status();
      if (!tg || !tg.enabled || !tg.tokenConfigured || !tg.allowedChatIds.includes(recipient.slice(9)))
        return false;
    }
    return routes.every(r =>
      routeAllows(store(), ctx, r, recipient, r.sourceKind === 'briefing' && r.topic === 'briefings'),
    );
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
    const caller = payload.call?.recipient ?? recipient;
    const plan = delivered ? recipientPlans.find(p => p.recipientKey === caller) : undefined;
    const routes = [...(plan?.routes ?? [])];
    if (ledgerId && plan) routes.push({ sourceKind: 'briefing', topic: 'briefings' });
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
      if (payload.call) s.saveReceipt(payload.call, { ...record, ...projection(plan) }, routes);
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
    return { ...row, ...projection(eligible(caller, routes) ? plan : undefined) };
  }

  function recover() {
    const ids = store().pendingDispatchIds();
    return enqueue(async () => {
      await gate().recoverPendingDispatches(ids);
      for (const { payload, ledgerId } of pending()) finish(payload, ledgerId);
    });
  }

  async function generate(options: Options): Promise<Briefing> {
    const s = store();
    const call = options.call;
    if (call) {
      const receipt = s.receipt(call);
      if (receipt)
        return eligible(call.recipient, receipt.routes)
          ? receipt.result
          : { ...receipt.result, ...projection() };
      const prior = pending().find(p => p.payload.call?.key === call.key);
      if (prior) {
        await gate().recoverPendingDispatches([prior.ledgerId]);
        return finish(prior.payload, prior.ledgerId);
      }
    }
    reconcileUnhandledRoutineRuns();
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
    const pushAudience: Recipient[] = [];
    if (channels.includes('desktop')) pushAudience.push('desktop');
    if (channels.includes('telegram')) for (const id of chats) pushAudience.push(`telegram:${id}`);
    const audience: Recipient[] = [];
    if (!deliver) {
      if (recipient === 'desktop' || chats.includes(recipient.slice(9))) audience.push(recipient);
    } else {
      audience.push(...pushAudience);
    }
    function emptyResult(outcome: 'failed' | 'deferred') {
      const row: Briefing = {
        id: briefingId,
        kind,
        slotKey: null,
        windowStartAt: new Date(windowStartAt).toISOString(),
        windowEndAt: new Date(nowMs).toISOString(),
        createdAt: new Date(nowMs).toISOString(),
        outcome,
        ...projection(),
        fingerprint: null,
        deliveryChannels: [],
      };
      if (call) s.saveReceipt(call, row, []);
      return row;
    }
    if (!audience.length) return emptyResult('failed');
    if (deliver && policy.mode === 'digest') return emptyResult('deferred');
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

    const changes = collectBriefingSources(s, ctx, (route, name) => {
      for (const plan of plans) {
        if (routeAllows(s, ctx, route, plan.recipientKey, false)) plan.sections.noiseCounters[name]++;
      }
    });
    for (const change of changes) {
      const { route, key, section, version } = change;
      if (reserved.has(key)) continue;

      const accepts = (r: Recipient) => !route || routeAllows(s, ctx, route, r, false);
      const previous = s.version(key);
      const progress = previous?.startsWith('{')
        ? (JSON.parse(previous) as {
            version: string;
            parts: [Recipient, string][];
          })
        : undefined;
      const parts = new Map(progress?.version === version ? progress.parts : []);
      const targets = plans.filter(p => accepts(p.recipientKey) && parts.get(p.recipientKey) !== version);
      if (!targets.length || targets.some(p => p.sections[section].length >= DIGEST_MAX_ITEMS_PER_BRIEFING))
        continue;
      const clean = { ...change, entry: sanitizeOutreachObject(change.entry) };
      const trials = targets.map(plan => {
        const part = nextPart(clean, parts.get(plan.recipientKey));
        (plan.sections[section] as Change['entry'][]).push(part.entry);
        return { part, text: renderBriefingTextUncapped(kind, plan.sections) };
      });
      if (trials.some(t => t.text.length > MAX_BRIEFING_RENDERED_CHARS)) {
        for (const target of targets) target.sections[section].pop();
        continue;
      }
      // A multipart source stays open until every participating recipient has
      // received its own final part. Newly eligible recipients start at zero.
      if (parts.size || trials.some(t => !t.part.complete)) {
        for (const r of pushAudience) if (accepts(r) && !parts.has(r)) parts.set(r, '');
      }
      targets.forEach((target, index) => {
        const trial = trials[index]!;
        target.renderedText = trial.text;
        if (route) target.routes.push(route);
        parts.set(target.recipientKey, trial.part.version);
      });
      const complete = [...parts.values()].every(v => v === version);
      versions.push([key, complete ? version : JSON.stringify({ version, parts: [...parts] })]);
      if (complete && section === 'digestItems') digestIds.push(version);
      if (key.startsWith('terminal:')) terminalTasks.push(key.slice('terminal:'.length));
    }
    const recipientPlans = plans.filter(p => p.renderedText || options.force);
    for (const plan of recipientPlans) plan.renderedText ||= renderBriefingTextUncapped(kind, plan.sections);
    const fingerprint = sha256Hex(versions);
    const payload: PendingBriefingPayload = {
      ...(call ? { call } : {}),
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
    if (!recipientPlans.length) {
      return s.inTransaction(() => {
        const row = s.insertBriefing({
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
        if (call) s.saveReceipt(call, row, []);
        return row;
      });
    }
    if (!deliver) return finish(payload, undefined, recipient);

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
    if (!result.approvedChannels.length)
      return emptyResult(result.decision === 'suppressed_no_channel' ? 'failed' : 'deferred');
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
    canReply: (requestId: string, chat: string) =>
      store().telegramChat(requestId) === chat &&
      eligible(`telegram:${chat}`, store().replyRoutes(requestId)),
    generateBriefing: (options: Options = {}) => enqueue(() => generate(options)),
    drainDue,
    recover,
    idle: () => serial,
  };
}

export type BriefingEngine = ReturnType<typeof createBriefingEngine>;
