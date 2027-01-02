import { calculateContextTokens, estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate';
import type { Models } from '@earendil-works/pi-ai/models';
import { DEFAULT_COMPACTION_POLICY, type CompactionPolicy, type CompactionSettings, type ContextView } from '@earendil-works/pi-durable';
import { ComposerContextSchema, type CompactionPreference } from '@wivyn/protocol';
import { GATEWAY_CONTEXT_WINDOW } from './configuration.js';

export function compactionPolicyFor(
  limit: number,
  preference: CompactionPreference = { enabled: true, thresholdPercent: 85 },
): CompactionPolicy {
  const reserveRatio = preference.thresholdPercent === 85 ? 1 / 8 : (100 - preference.thresholdPercent) / 100;
  const reserveTokens = Math.max(1_024, Math.min(Math.floor(limit / 2), Math.floor(limit * reserveRatio)));
  const blockingAt = Math.max(1, limit - reserveTokens);
  const keepRecentTokens = Math.max(2_048, Math.min(65_536, Math.floor(limit / 4)));
  const backgroundTokens = Math.max(1_024, Math.min(Math.floor(blockingAt / 4), Math.floor(limit / 8)));
  return {
    ...DEFAULT_COMPACTION_POLICY,
    enabled: preference.enabled,
    reserveTokens,
    keepRecentTokens,
    backgroundTokens,
  };
}

export function compactionSettingsFor(
  models: Models,
  preference: CompactionPreference = { enabled: true, thresholdPercent: 85 },
): CompactionSettings {
  const base = compactionPolicyFor(GATEWAY_CONTEXT_WINDOW, preference);
  const modelOverrides: Record<string, CompactionPolicy> = {};
  for (const model of models.getModels()) {
    modelOverrides[model.provider + '/' + model.id] = compactionPolicyFor(model.contextWindow, preference);
  }
  return { ...base, modelOverrides };
}

export function contextUsage(
  view: ContextView,
  limit: number,
  compacting: boolean,
  preference: CompactionPreference = { enabled: true, thresholdPercent: 85 },
) {
  let measured: (typeof view.contributions)[number][number] | undefined;
  const after = view.head?.id ?? Number.NEGATIVE_INFINITY;
  for (let index = view.entries.length - 1; index >= 0 && measured === undefined; index--) {
    if (view.entries[index]!.id <= after) continue;
    measured = [...view.contributions[index]!].reverse().find(message => message.role === 'assistant' && calculateContextTokens(message.usage) > 0);
  }
  const reportedTokens = measured?.role === 'assistant' ? calculateContextTokens(measured.usage) : null;
  const cacheRead = measured?.role === 'assistant' ? measured.usage.cacheRead : undefined;
  const cacheWrite = measured?.role === 'assistant' ? measured.usage.cacheWrite : undefined;
  const from = measured === undefined ? 0 : view.messages.lastIndexOf(measured) + 1;
  const estimatedTokens = view.messages.slice(from).reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  const policy = compactionPolicyFor(limit, preference);
  const blockingAt = limit - policy.reserveTokens;
  return ComposerContextSchema.parse({
    tokens: (reportedTokens ?? 0) + estimatedTokens,
    reportedTokens,
    estimatedTokens,
    ...(cacheRead !== undefined ? { cacheRead } : {}),
    ...(cacheWrite !== undefined ? { cacheWrite } : {}),
    limit,
    compacting,
    compaction: {
      enabled: policy.enabled,
      blockingAt,
      backgroundAt: policy.backgroundTokens > 0 ? blockingAt - policy.backgroundTokens : null,
    },
  });
}
