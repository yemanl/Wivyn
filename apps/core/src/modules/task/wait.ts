import { isFinalAgentStatus, SUBAGENT_LIMITS, type AgentStatus } from '@wivyn/protocol';
import { type SubagentRecord, type TasksLedger, toAgentStatus } from './ledger.js';

export type WaitAgentsOutcome =
  | {
      aborted: false;
      status: Record<string, AgentStatus>;
      timedOut: boolean;
      records: SubagentRecord[];
    }
  | { aborted: true };

/** Normalize and clamp `timeout_ms` according to the documented wait_agent contract. */
export function normalizeWaitTimeoutMs(
  timeoutMs: number | undefined,
  minWaitTimeoutMs: number = SUBAGENT_LIMITS.minWaitTimeoutMs,
): number {
  const raw = timeoutMs ?? SUBAGENT_LIMITS.defaultWaitTimeoutMs;
  return Math.min(Math.max(raw, minWaitTimeoutMs), SUBAGENT_LIMITS.maxWaitTimeoutMs);
}

/**
 * Collect final agent statuses into a plain record using `Object.defineProperty` so special keys
 * like `"__proto__"` are always stored as own enumerable data properties rather than mutating the prototype.
 */
export function collectFinalStatuses(
  ledger: TasksLedger | undefined,
  ownerConversationId: string,
  targets: readonly string[],
): {
  status: Record<string, AgentStatus>;
  records: SubagentRecord[];
  count: number;
} {
  const entries = new Map<string, AgentStatus>();
  const records: SubagentRecord[] = [];
  for (const id of targets) {
    if (entries.has(id)) continue;
    const row = ledger?.get(id);
    if (!row || row.ownerConversationId !== ownerConversationId) {
      entries.set(id, { status: 'not_found' });
      continue;
    }
    const branch = row.workspaceReport?.stagedBranch;
    const visible = branch && ledger?.getStagedBranch(branch)?.status !== 'staged'
      ? { ...row, workspaceReport: null } : row;
    const currentStatus = toAgentStatus(visible);
    if (isFinalAgentStatus(currentStatus)) {
      entries.set(id, currentStatus);
      records.push(visible);
    }
  }
  const status: Record<string, AgentStatus> = {};
  for (const [key, value] of entries) {
    Object.defineProperty(status, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    });
  }
  return { status, records, count: entries.size };
}

export async function waitForSubagents(params: {
  getLedger: () => TasksLedger | undefined;
  subscribeStatus: (agentId: string, onChange: () => void) => () => void;
  stopSignal: AbortSignal;
  minWaitTimeoutMs: number;
  ownerConversationId: string;
  targets: readonly string[];
  timeoutMs?: number | undefined;
  abortSignal?: AbortSignal | undefined;
}): Promise<WaitAgentsOutcome> {
  const {
    getLedger,
    subscribeStatus,
    stopSignal,
    minWaitTimeoutMs,
    ownerConversationId,
    targets,
    timeoutMs,
    abortSignal,
  } = params;
  const uniqueTargets = [...new Set(targets)];
  const clampedTimeoutMs = normalizeWaitTimeoutMs(timeoutMs, minWaitTimeoutMs);

  const initial = collectFinalStatuses(getLedger(), ownerConversationId, uniqueTargets);
  if (initial.count > 0) {
    return { aborted: false, status: initial.status, timedOut: false, records: initial.records };
  }
  if (abortSignal?.aborted || stopSignal.aborted) {
    return { aborted: true };
  }

  return new Promise(resolve => {
    let settledWait = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const unsubscribers: Array<() => void> = [];

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      for (const unsub of unsubscribers) unsub();
      unsubscribers.length = 0;
      abortSignal?.removeEventListener('abort', onAbort);
      stopSignal.removeEventListener('abort', onAbort);
    };

    const finish = (result: WaitAgentsOutcome) => {
      if (settledWait) return;
      settledWait = true;
      cleanup();
      resolve(result);
    };

    const checkNow = () => {
      if (settledWait) return;
      const found = collectFinalStatuses(getLedger(), ownerConversationId, uniqueTargets);
      if (found.count > 0) {
        finish({ aborted: false, status: found.status, timedOut: false, records: found.records });
      }
    };

    const onAbort = () => {
      // Respect parent abort WITHOUT aborting or killing running children.
      finish({ aborted: true });
    };

    for (const target of uniqueTargets) {
      unsubscribers.push(subscribeStatus(target, checkNow));
    }
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    stopSignal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      finish({ aborted: false, status: {}, timedOut: true, records: [] });
    }, clampedTimeoutMs);
    timer.unref?.();

    // Re-check immediately after subscribing so no transition between initial check and subscribe is lost.
    checkNow();
  });
}
