import { ProactiveErrorSchema, type DesktopBridge, type ReviewedTaskAdmission, type TaskConfirmationClient } from '@wivyn/contracts';

type Port = Pick<DesktopBridge['proactive'], 'admit'> & { confirmations: TaskConfirmationClient };
export type AdmitOutcome = { kind: 'started'; cleaned: boolean } | { kind: 'refused'; code: string };

// A reply we lost or a broken store says nothing about whether the task started.
const unknown = new Set(['runtime_unavailable', 'corrupt_store']);
const definite = (code: string) => ProactiveErrorSchema.safeParse(code).success && !unknown.has(code);

/**
 * Starts one reviewed task. Main keeps the confirmation on disk before forwarding it, so the outcome
 * is always settled against that saved copy: matched means the task started (even when the reply
 * was lost), absent after a definite refusal means it never will. When neither is known this
 * throws, and the owner may resend exactly the same input; it never becomes a second task.
 */
export async function admitTask(port: Port, input: ReviewedTaskAdmission): Promise<AdmitOutcome> {
  try {
    await port.admit(input);
  } catch (error) {
    const code = error instanceof Error ? error.message : 'runtime_unavailable';
    // Main refused before saving anything.
    if (code === 'confirmation_not_attempted') return { kind: 'refused', code: 'confirmation_full' };
    const proof = await port.confirmations.reconcile(input);
    if (proof.disposition === 'matched') return { kind: 'started', cleaned: await settle(port, proof) };
    if (!definite(code)) throw error;
    // Releasing only tidies the saved copy; if it fails, the recovery list still offers it.
    await port.confirmations.release(input).catch(() => {});
    return { kind: 'refused', code };
  }
  return { kind: 'started', cleaned: await settle(port, await port.confirmations.reconcile(input).catch(() => null)) };
}

/** Drops the saved copy once the Engine shows the task. A failure leaves it for the recovery list. */
async function settle(port: Port, proof: Awaited<ReturnType<TaskConfirmationClient['reconcile']>> | null) {
  if (proof?.disposition !== 'matched') return false;
  return port.confirmations.acknowledge(proof).then(() => true, () => false);
}
