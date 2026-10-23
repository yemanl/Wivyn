import type { Occurrence, RunNowCustodyClient, RunNowInput } from '@wivyn/contracts';

/**
 * Run now for saved Routines, always through the custody ledger: Main saves the request before it
 * forwards it, so a lost reply or a quit never loses it and never runs it twice. A request whose
 * reply is lost keeps its request id, so pressing again is the same request to the Engine. The id
 * is bound to the routine and the revision it was pressed on; a new one is drawn only after the
 * request is verified as accepted, or after one that was never submitted at all.
 */
export function createRunNow(custody: () => RunNowCustodyClient, newId: () => string = () => crypto.randomUUID()) {
  const pending = new Map<string, RunNowInput>();
  return async (input: RunNowInput): Promise<Occurrence> => {
    const key = `${input.routineId}/${input.expectedRevision}`;
    const kept = pending.get(key) ?? input;
    pending.set(key, kept);
    try {
      const acknowledgement = await custody().capture(kept);
      if (acknowledgement.routineId !== kept.routineId || acknowledgement.revision !== kept.expectedRevision
        || acknowledgement.kind !== 'run_now' || acknowledgement.status !== 'reserved') throw new Error('runtime_unavailable');
      const proof = await custody().reconcile(kept);
      if (proof.disposition !== 'accepted' || proof.acknowledgement.occurrenceId !== acknowledgement.occurrenceId) {
        throw new Error('runtime_unavailable');
      }
      pending.delete(key);
      // The Engine has the request and the ledger agrees. Local cleanup may still fail; the
      // retained entry then shows up in 待核对 where the owner can acknowledge it.
      await custody().acknowledge(proof).catch(() => undefined);
      return acknowledgement;
    } catch (error) {
      // A refused preflight saved nothing, so the next press may draw a fresh request.
      if (error instanceof Error && error.message === 'run_now_not_attempted') pending.delete(key);
      throw error;
    }
  };
}

const runNowErrors: Record<string, string> = {
  run_now_not_attempted: '请求没有提交，也没有保存：保留请求已满，这次不会在重启后保留。',
  run_now_conflict: '这个 Routine 已有一笔未了结的立即运行请求，先在待核对里处理。',
  conflict: '计划已被修改，这次没有运行。',
  run_now_uncertain: '本地记录不确定，重启 Wivyn 后再查看。',
  run_now_unavailable: '本地记录暂时读不了，重启 Wivyn 后再试。',
  runtime_unavailable: '没有收到回复。请求已保留，可以在待核对里处理。',
};

export const describeRunNowError = (error: unknown): string => {
  const code = error instanceof Error ? error.message : '';
  return runNowErrors[code] ?? '没能完成，请稍后再试。';
};
