import type { Conversation } from '@earendil-works/pi-durable';
import { SUBAGENT_LIMITS } from '@wivyn/protocol';
import type { TasksLedger } from './ledger.js';

export type WaitMailboxOutcome =
  | { readonly ok: true; readonly timedOut: boolean; readonly message: string }
  | { readonly ok: false; readonly aborted?: boolean; readonly error: string };

/**
 * Validates and normalizes `timeout_ms` per Codex V2 spec:
 * - Default: `30_000 ms`
 * - `> 3_600_000 ms`: error
 * - `< minWaitTimeoutMs` (default `10_000 ms`): clamp up and note in result message.
 */
export function resolveWaitTimeoutMs(
  timeoutMs: number | undefined,
  minWaitTimeoutMs: number = SUBAGENT_LIMITS.minWaitTimeoutMs,
):
  | { readonly ok: true; readonly effectiveMs: number; readonly clampedUp: boolean }
  | { readonly ok: false; readonly error: string } {
  if (timeoutMs === undefined) {
    return {
      ok: true,
      effectiveMs: Math.max(SUBAGENT_LIMITS.defaultWaitTimeoutMs, minWaitTimeoutMs),
      clampedUp: false,
    };
  }
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return { ok: false, error: '`timeout_ms` must be a positive integer.' };
  }
  if (timeoutMs > SUBAGENT_LIMITS.maxWaitTimeoutMs) {
    return {
      ok: false,
      error: `\`timeout_ms\` (${timeoutMs}) exceeds maximum allowed wait of ${SUBAGENT_LIMITS.maxWaitTimeoutMs} ms.`,
    };
  }
  if (timeoutMs < minWaitTimeoutMs) {
    return { ok: true, effectiveMs: minWaitTimeoutMs, clampedUp: true };
  }
  return { ok: true, effectiveMs: timeoutMs, clampedUp: false };
}

export async function waitForMailboxUpdates(params: {
  readonly getLedger: () => TasksLedger | undefined;
  readonly subscribeMailbox: (
    treeId: string,
    recipientAgentId: string,
    onMessage: () => void,
  ) => () => void;
  readonly drainMailbox: (
    treeId: string,
    recipientAgentId: string,
    handle: Conversation,
  ) => Promise<number>;
  readonly conversationHandle: Conversation;
  readonly treeId: string;
  readonly recipientAgentId: string;
  readonly stopSignal: AbortSignal;
  readonly minWaitTimeoutMs: number;
  readonly timeoutMs?: number | undefined;
  readonly abortSignal?: AbortSignal | undefined;
}): Promise<WaitMailboxOutcome> {
  const {
    getLedger,
    subscribeMailbox,
    drainMailbox,
    conversationHandle,
    treeId,
    recipientAgentId,
    stopSignal,
    minWaitTimeoutMs,
    timeoutMs,
    abortSignal,
  } = params;

  const resolvedTimeout = resolveWaitTimeoutMs(timeoutMs, minWaitTimeoutMs);
  if (!resolvedTimeout.ok) {
    return { ok: false, error: resolvedTimeout.error };
  }

  const clampNote = resolvedTimeout.clampedUp
    ? ` (timeout_ms was clamped up to the minimum of ${resolvedTimeout.effectiveMs} ms)`
    : '';

  const tryDrain = async (): Promise<number> => {
    const ledger = getLedger();
    if (!ledger || !ledger.hasUndeliveredMailbox(treeId, recipientAgentId)) return 0;
    return drainMailbox(treeId, recipientAgentId, conversationHandle);
  };

  if (await tryDrain()) {
    return {
      ok: true,
      timedOut: false,
      message: `Agent updates received in your mailbox.${clampNote}`,
    };
  }

  if (abortSignal?.aborted || stopSignal.aborted) {
    return { ok: false, aborted: true, error: 'Wait interrupted because the caller turn was aborted.' };
  }

  return new Promise<WaitMailboxOutcome>(resolve => {
    let settled = false;
    let draining = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let unsub: (() => void) | undefined;

    const cleanup = () => {
      if (timer !== undefined) {
        clearTimeout(timer);
        timer = undefined;
      }
      unsub?.();
      unsub = undefined;
      abortSignal?.removeEventListener('abort', onAbort);
      stopSignal.removeEventListener('abort', onAbort);
    };

    const finish = (outcome: WaitMailboxOutcome) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(outcome);
    };

    const checkNow = () => {
      if (settled || draining) return;
      const ledger = getLedger();
      if (!ledger || !ledger.hasUndeliveredMailbox(treeId, recipientAgentId)) return;
      draining = true;
      void drainMailbox(treeId, recipientAgentId, conversationHandle)
        .then(count => {
          draining = false;
          if (settled) return;
          if (count > 0) {
            finish({
              ok: true,
              timedOut: false,
              message: `Agent updates received in your mailbox.${clampNote}`,
            });
          }
        })
        .catch(error => {
          draining = false;
          if (settled) return;
          finish({
            ok: false,
            error: error instanceof Error ? error.message : String(error),
          });
        });
    };

    const onAbort = () => {
      // Respect caller abort WITHOUT aborting or killing running subagents.
      finish({
        ok: false,
        aborted: true,
        error: 'Wait interrupted because the caller turn was aborted.',
      });
    };

    unsub = subscribeMailbox(treeId, recipientAgentId, checkNow);
    abortSignal?.addEventListener('abort', onAbort, { once: true });
    stopSignal.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(() => {
      finish({
        ok: true,
        timedOut: true,
        message: `Timed out after ${resolvedTimeout.effectiveMs} ms with no new agent updates.${clampNote}`,
      });
    }, resolvedTimeout.effectiveMs);
    timer.unref?.();

    // Re-check immediately after subscribing so no arrival between initial drain and subscribe is lost.
    checkNow();
  });
}
