import { deliveryTargets } from './policy.js';
import { ModuleError } from '@wivyn/protocol';
import { defineTool, type ModuleContext, type ModuleTool, Type } from '../../runtime/module.js';
import { digestRoute, routeAllows } from './policy.js';
import type { BriefingEngine } from './briefing.js';
import type {
  BriefingDeliveryChannel,
  DeliveryChannel,
  DigestItemStatus,
  OverrideMode,
  OverrideScopeKind,
  ProactivityDecision,
  ProactivityPreferences,
  ProactivitySourceKind,
} from './schema.js';
import type { ProactivityStore } from './store.js';
import { formatMinuteOfDay, isInQuietHours } from './time.js';

const deliveryChannelSchema = Type.Unsafe<DeliveryChannel>({
  type: 'string',
  enum: ['desktop', 'telegram', 'both'],
});

const nullableDeliveryChannelSchema = Type.Unsafe<DeliveryChannel | null>({
  type: ['string', 'null'],
  enum: ['desktop', 'telegram', 'both', null],
});

const nullableStringSchema = Type.Unsafe<string | null>({
  type: ['string', 'null'],
});

const briefingDeliverySchema = Type.Unsafe<BriefingDeliveryChannel>({
  type: 'string',
  enum: ['default', 'desktop', 'telegram', 'both'],
});

const overrideScopeKindSchema = Type.Unsafe<OverrideScopeKind>({
  type: 'string',
  enum: ['topic', 'routine'],
});

const overrideModeSchema = Type.Unsafe<OverrideMode>({
  type: 'string',
  enum: ['allow', 'digest', 'muted'],
});

const sourceKindSchema = Type.Unsafe<ProactivitySourceKind>({
  type: 'string',
  enum: ['routine', 'reminder', 'presence', 'briefing', 'task', 'system'],
});

const decisionSchema = Type.Unsafe<ProactivityDecision>({
  type: 'string',
  enum: [
    'pending',
    'delivered',
    'buffered_digest',
    'deferred_quiet',
    'suppressed_muted',
    'suppressed_budget',
    'suppressed_dedup',
    'suppressed_no_channel',
    'failed',
  ],
});

const digestStatusSchema = Type.Unsafe<DigestItemStatus>({
  type: 'string',
  enum: ['pending', 'included', 'expired', 'dropped'],
});

/** Concise system prompt section (strictly <= 400 chars). */
export function renderProactivitySection(prefs: ProactivityPreferences): string {
  const qh = prefs.quietHours.enabled
    ? `${formatMinuteOfDay(prefs.quietHours.startMinute)}-${formatMinuteOfDay(prefs.quietHours.endMinute)} ${prefs.quietHours.timezone}`
    : `off (${prefs.quietHours.timezone})`;
  const text =
    `Proactivity: quiet ${qh}; caps ${prefs.maxPerHour}/h, ${prefs.maxPerDay}/d; default ${prefs.defaultDelivery}. ` +
    'Deferred tools (`tool_search({ query: "proactivity" })`): call `proactivity_update` immediately for quiet hours/cap/mute/channel preferences (not just memory), and `briefing_generate` for briefings.';
  return text.length <= 400 ? text : text.slice(0, 400);
}

export function proactivityTools(
  store: () => ProactivityStore,
  briefings: () => BriefingEngine,
  ctx: ModuleContext,
  emitChanged: () => void,
): ModuleTool[] {
  const getTool: ModuleTool = {
    ...defineTool({
      name: 'proactivity_get',
      description: 'Read proactive outreach preferences, overrides, budget usage, and pending digest count.',
      replay: 'safe',
      parameters: Type.Object({}),
      async execute() {
        const s = store();
        const nowMs = ctx.now();
        const preferences = s.getPreferences();
        const overrides = s.listOverrides(nowMs);
        const budget = s.countBudgetUsage(nowMs, preferences.quietHours.timezone);
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                preferences,
                overrides,
                usage: {
                  hourUsed: budget.hourUsed,
                  dayUsed: budget.dayUsed,
                  inQuietHours: isInQuietHours(nowMs, preferences.quietHours),
                  pendingDigestCount: s.countPendingDigestItems(),
                },
              }),
            },
          ],
        };
      },
    }),
    effect: 'none',
  };

  const updateTool: ModuleTool = {
    ...defineTool({
      name: 'proactivity_update',
      description:
        'Update quiet hours (IANA timezone), caps, delivery channel, briefings, or topic/routine overrides (owner turns only).',
      replay: 'safe',
      parameters: Type.Object({
        quietHours: Type.Optional(
          Type.Object({
            enabled: Type.Optional(Type.Boolean()),
            startMinute: Type.Optional(Type.Integer()),
            endMinute: Type.Optional(Type.Integer()),
            timezone: Type.Optional(Type.String()),
          }),
        ),
        maxPerHour: Type.Optional(Type.Integer()),
        maxPerDay: Type.Optional(Type.Integer()),
        defaultDelivery: Type.Optional(deliveryChannelSchema),
        briefings: Type.Optional(
          Type.Object({
            morningEnabled: Type.Optional(Type.Boolean()),
            morningMinute: Type.Optional(Type.Integer()),
            eveningEnabled: Type.Optional(Type.Boolean()),
            eveningMinute: Type.Optional(Type.Integer()),
            delivery: Type.Optional(briefingDeliverySchema),
          }),
        ),
        setOverrides: Type.Optional(
          Type.Array(
            Type.Object({
              scopeKind: overrideScopeKindSchema,
              scopeId: Type.String(),
              mode: overrideModeSchema,
              deliveryChannel: Type.Optional(nullableDeliveryChannelSchema),
              mutedUntil: Type.Optional(nullableStringSchema),
            }),
          ),
        ),
        removeOverrides: Type.Optional(
          Type.Array(
            Type.Object({
              scopeKind: overrideScopeKindSchema,
              scopeId: Type.String(),
            }),
          ),
        ),
      }),
      async execute(input, call) {
        const origin = ctx.has('conversations')
          ? await ctx.use('conversations').provenanceOf(call.conversationId, call.taskId)
          : undefined;
        if (origin?.provenance !== 'owner' || !origin.rootRequestId || origin.childConversationId) {
          return { isError: true, output: [{ type: 'text', text: 'owner_provenance_required' }] };
        }
        try {
          const s = store();
          const preferences = s.updatePreferences({
            ...(input.quietHours ? { quietHours: input.quietHours } : {}),
            ...(input.maxPerHour !== undefined ? { maxPerHour: input.maxPerHour } : {}),
            ...(input.maxPerDay !== undefined ? { maxPerDay: input.maxPerDay } : {}),
            ...(input.defaultDelivery !== undefined
              ? { defaultDelivery: input.defaultDelivery as DeliveryChannel }
              : {}),
            ...(input.briefings
              ? {
                  briefings: {
                    ...input.briefings,
                    ...(input.briefings.delivery !== undefined
                      ? { delivery: input.briefings.delivery as BriefingDeliveryChannel }
                      : {}),
                  },
                }
              : {}),
            ...(input.setOverrides
              ? {
                  setOverrides: input.setOverrides.map(o => ({
                    scopeKind: o.scopeKind as OverrideScopeKind,
                    scopeId: o.scopeId,
                    mode: o.mode as OverrideMode,
                    deliveryChannel: (o.deliveryChannel ?? null) as DeliveryChannel | null,
                    mutedUntil: o.mutedUntil ?? null,
                  })),
                }
              : {}),
            ...(input.removeOverrides
              ? {
                  removeOverrides: input.removeOverrides.map(r => ({
                    scopeKind: r.scopeKind as OverrideScopeKind,
                    scopeId: r.scopeId,
                  })),
                }
              : {}),
          });
          emitChanged();
          const nowMs = ctx.now();
          const overrides = s.listOverrides(nowMs);
          const budget = s.countBudgetUsage(nowMs, preferences.quietHours.timezone);
          return {
            output: [
              {
                type: 'text',
                text: JSON.stringify({
                  preferences,
                  overrides,
                  usage: {
                    hourUsed: budget.hourUsed,
                    dayUsed: budget.dayUsed,
                    inQuietHours: isInQuietHours(nowMs, preferences.quietHours),
                    pendingDigestCount: s.countPendingDigestItems(),
                  },
                }),
              },
            ],
          };
        } catch (error) {
          if (error instanceof ModuleError) {
            return {
              isError: true,
              output: [{ type: 'text', text: error.code }],
            };
          }
          throw error;
        }
      },
    }),
    effect: 'none',
  };

  const generateBriefingTool: ModuleTool = {
    ...defineTool({
      name: 'briefing_generate',
      description:
        'Generate an on-demand structured proactivity briefing across digest, tasks, routines, and memory (owner turns only; defaults force=false, deliver=false).',
      replay: 'safe',
      parameters: Type.Object({
        force: Type.Optional(Type.Boolean()),
        deliver: Type.Optional(Type.Boolean()),
      }),
      async execute(input, call) {
        const prov = ctx.has('conversations')
          ? await ctx.use('conversations').provenanceOf(call.conversationId, call.taskId)
          : undefined;
        if (prov?.provenance !== 'owner' || !prov.rootRequestId) {
          return { isError: true, output: [{ type: 'text', text: 'owner_provenance_required' }] };
        }
        const chat = store().telegramChat(prov.rootRequestId);
        if (chat && !deliveryTargets(ctx, true).includes(chat)) {
          return { isError: true, output: [{ type: 'text', text: 'unpaired_chat' }] };
        }
        const recipient = chat ? `telegram:${chat}` as const : 'desktop';
        const briefing = await briefings().generateBriefing({
          recipient,
          call: {
            key: JSON.stringify([call.conversationId, call.taskId, call.callId, prov.rootRequestId, recipient]),
            requestId: prov.rootRequestId, recipient,
          },
          kind: 'on_demand',
          force: input.force ?? false,
          deliver: input.deliver ?? false,
        });
        if (chat && briefing.sections && !briefings().canReply(prov.rootRequestId, chat)) {
          return { isError: true, output: [{type:'text', text:'recipient_unavailable'}] };
        }
        return {
          output: [{ type: 'text', text: JSON.stringify(briefing) }],
        };
      },
    }),
    effect: 'none',
  };

  const ledgerTool: ModuleTool = {
    ...defineTool({
      name: 'proactivity_ledger',
      description:
        'Inspect recent proactive outreach ledger decisions or queued digest items to explain why an item was delivered, buffered, deferred, or suppressed.',
      replay: 'safe',
      parameters: Type.Object({
        view: Type.Optional(Type.Union([Type.Literal('ledger'), Type.Literal('digest')])),
        sourceKind: Type.Optional(sourceKindSchema),
        decision: Type.Optional(decisionSchema),
        status: Type.Optional(digestStatusSchema),
        topic: Type.Optional(Type.String({ minLength: 1, maxLength: 64 })),
        limit: Type.Optional(Type.Integer({ minimum: 1, maximum: 200 })),
      }),
      async execute(input, call) {
        const s = store();
        const origin = ctx.has('conversations')
          ? await ctx.use('conversations').provenanceOf(call.conversationId, call.taskId)
          : undefined;
        if (origin?.provenance !== 'owner' || !origin.rootRequestId) {
          return { isError: true, output: [{ type: 'text', text: 'owner_provenance_required' }] };
        }
        const chat = s.telegramChat(origin.rootRequestId);
        if (chat && !deliveryTargets(ctx, true).includes(chat)) {
          return { isError: true, output: [{ type: 'text', text: 'unpaired_chat' }] };
        }
        if (input.view === 'digest') {
          const limit = input.limit ?? 50;
          const items = [];
          for (let offset = 0; items.length < limit; offset += 200) {
            const page = s.listDigestItems({
              ...(input.status !== undefined ? { status: input.status as DigestItemStatus } : {}),
              ...(input.topic !== undefined ? { topic: input.topic } : {}),
              limit: 200,
              offset,
            });
            items.push(
              ...page.filter(d =>
                routeAllows(s, ctx, digestRoute(s, d), chat ? `telegram:${chat}` : 'desktop', false),
              ),
            );
            if (page.length < 200) break;
          }
          return { output: [{ type: 'text', text: JSON.stringify({ items: items.slice(0, limit) }) }] };
        }
        const entries = s.listLedger({
          ...(input.sourceKind !== undefined
            ? { sourceKind: input.sourceKind as ProactivitySourceKind }
            : {}),
          ...(input.decision !== undefined ? { decision: input.decision as ProactivityDecision } : {}),
          ...(input.limit !== undefined ? { limit: input.limit } : {}),
        });
        return {
          output: [
            {
              type: 'text',
              text: JSON.stringify({
                entries: entries.map(e => ({
                  decision: e.decision,
                  reason: e.reason,
                  createdAt: e.createdAt,
                  sourceKind: e.sourceKind,
                })),
              }),
            },
          ],
        };
      },
    }),
    deferred: true as const,
    effect: 'none',
  };

  return [getTool, updateTool, generateBriefingTool, ledgerTool].map(tool => ({
    ...tool,
    deferred: true as const,
  }));
}
