import { calculateContextTokens, estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate';
import { DEFAULT_COMPACTION_POLICY, type ContextView } from '@earendil-works/pi-durable';
import { ComposerContextSchema } from '@wivyn/accord';
import { GATEWAY_CONTEXT_WINDOW } from './provider.js';

export const COMPACTION_POLICY = {
  ...DEFAULT_COMPACTION_POLICY,
  reserveTokens: GATEWAY_CONTEXT_WINDOW / 8,
  keepRecentTokens: GATEWAY_CONTEXT_WINDOW / 4,
  backgroundTokens: GATEWAY_CONTEXT_WINDOW / 8,
};

export function contextUsage(view: ContextView, limit: number, compacting: boolean) {
  let measured;
  const after = view.head?.id ?? Number.NEGATIVE_INFINITY;
  for (let index = view.entries.length - 1; index >= 0 && measured === undefined; index--) {
    if (view.entries[index]!.id <= after) continue;
    measured = [...view.contributions[index]!].reverse().find(message => message.role === 'assistant' && calculateContextTokens(message.usage) > 0);
  }
  const reportedTokens = measured?.role === 'assistant' ? calculateContextTokens(measured.usage) : null;
  const from = measured === undefined ? 0 : view.messages.lastIndexOf(measured) + 1;
  const estimatedTokens = view.messages.slice(from).reduce((sum, message) => sum + estimateMessageTokens(message), 0);
  const policy = COMPACTION_POLICY;
  const blockingAt = limit - policy.reserveTokens;
  return ComposerContextSchema.parse({ tokens: (reportedTokens ?? 0) + estimatedTokens, reportedTokens, estimatedTokens, limit, compacting,
    compaction: { enabled: policy.enabled, blockingAt, backgroundAt: policy.backgroundTokens > 0 ? blockingAt - policy.backgroundTokens : null } });
}
