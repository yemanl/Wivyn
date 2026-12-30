import { estimateMessageTokens } from '@earendil-works/pi-ai/utils/estimate';
import { configure } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT, type ModuleContext } from '../../../../runtime/module.js';
import type { TestCore } from '../../../core.js';
import { createContextCapture, createSettingsOverride } from '../../controls.js';
import type { DelegationPreludeCompaction } from './types.js';

const SUMMARY_PREFIX =
  'The conversation history before this point was compacted into the following summary:\n\n<summary>\n';

/**
 * Token margin above the conversation's actual system/tool baseline (`contributions[0]`) required
 * before handoff compaction cuts. One real audit turn exceeds this, while an empty or trivial turn
 * yields no cut and is reported as a missing compaction.
 */
export const HANDOFF_AUDIT_TOKEN_MARGIN = 200;
export const HANDOFF_KEEP_RECENT_TOKENS = 8_150;

function handoffCompactionSettings() {
  return {
    compaction: {
      enabled: false,
      reserveTokens: 8_192,
      keepRecentTokens: HANDOFF_KEEP_RECENT_TOKENS,
      backgroundTokens: 0,
    },
  };
}

function messageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  return content
    .flatMap(part => {
      if (!part || typeof part !== 'object') return [];
      const block = part as { type?: unknown; text?: unknown };
      return block.type === 'text' && typeof block.text === 'string' ? [block.text] : [];
    })
    .join('\n');
}

/**
 * Test-only modules for a handoff trial: capture the module context so the runner can invoke Pi compaction directly,
 * and lower the recent-history threshold so one real audit turn is enough to summarize.
 */
export function createHandoffCompaction() {
  const capture = createContextCapture('harness-delegation-compaction-context');
  const settings = createSettingsOverride(
    handoffCompactionSettings(),
    'harness-delegation-compaction-settings',
  );
  return {
    modules: [capture.module, settings] as const,
    get context(): ModuleContext {
      return capture.context;
    },
  };
}

export async function readCompactionCount(core: TestCore, conversationId: string): Promise<number | null> {
  try {
    const inspection = await core.observability.inspect({ conversationId });
    return inspection.compactionCount;
  } catch {
    return null;
  }
}

/**
 * Run one real Pi compaction and report whether a summary actually reached the model context or the compaction count
 * increased. A completed task without either observation is a failure, not a pass.
 */
export async function forceCompaction(
  core: TestCore,
  context: ModuleContext,
  conversationId: string,
): Promise<DelegationPreludeCompaction> {
  const countBefore = await readCompactionCount(core, conversationId);
  let taskStatus: string | null = null;
  let error: string | null = null;
  try {
    const native = await context.use('conversations').resolve(conversationId);
    const preView = await native.context(BACKGROUND_CONTEXT);
    const priorCompactionIds = new Set(
      preView.entries.filter(entry => entry.kind === 'pi.compaction').map(entry => entry.id),
    );
    const cutStart = preView.head === undefined ? 0 : 1;
    const baselineTokens = preView.contributions.slice(cutStart).reduce((sum, contribution) => {
      const isSystem = contribution.length > 0 && contribution.every(m => m.role === 'system');
      if (!isSystem) return sum;
      return sum + contribution.reduce((acc, m) => acc + estimateMessageTokens(m), 0);
    }, 0);
    const derivedKeepRecentTokens =
      preView.head === undefined
        ? Math.max(HANDOFF_KEEP_RECENT_TOKENS, baselineTokens + HANDOFF_AUDIT_TOKEN_MARGIN)
        : baselineTokens + HANDOFF_AUDIT_TOKEN_MARGIN;
    await native.commit(
      tx =>
        configure(tx, native.id, {
          compaction: { keepRecentTokens: derivedKeepRecentTokens },
        }),
      BACKGROUND_CONTEXT,
    );
    const taskId = await native.compact(undefined, BACKGROUND_CONTEXT);
    const harness = context.harness();
    const settledTask = await harness.waitForTask(taskId, BACKGROUND_CONTEXT);
    const outcome = settledTask.state as {
      status?: string;
      outcome?: { status?: string; result?: { entryId?: string; submissionId?: string } };
    };
    taskStatus = outcome.outcome?.status ?? outcome.status ?? null;
    const submissionId = outcome.outcome?.result?.submissionId;
    if (submissionId) {
      const record = await harness.submission(submissionId as never, BACKGROUND_CONTEXT);
      await record?.wait(BACKGROUND_CONTEXT);
    }
    const view = await native.context(BACKGROUND_CONTEXT);
    const compactionEntry = view.entries.find(
      entry => entry.kind === 'pi.compaction' && !priorCompactionIds.has(entry.id),
    );
    const summaryPresent =
      compactionEntry?.model?.some(
        message => message.role === 'user' && messageText(message.content).startsWith(SUMMARY_PREFIX),
      ) === true &&
      view.messages.some(
        message => message.role === 'user' && messageText(message.content).startsWith(SUMMARY_PREFIX),
      );
    const countAfter = await readCompactionCount(core, conversationId);
    const countIncreased = countBefore !== null && countAfter !== null && countAfter > countBefore;
    const performed = taskStatus === 'completed' && (summaryPresent || countIncreased);
    error = performed
      ? null
      : taskStatus !== 'completed'
        ? 'compaction_task_failed'
        : 'compaction_not_observed';
    return { performed, summaryPresent, countBefore, countAfter, taskStatus, error };
  } catch {
    const countAfter = await readCompactionCount(core, conversationId);
    return {
      performed: false,
      summaryPresent: false,
      countBefore,
      countAfter,
      taskStatus,
      error: 'compaction_error',
    };
  }
}
