/**
 * Spec-owned helper for the legacy v7 Run now entry point. Preload returns the
 * occurrence without retiring custody; the caller must explicitly acknowledge the
 * exact delivered acknowledgement through the guarded receiver method before a later
 * intentional request for the same routine can be captured.
 */
export async function legacyRunNow(
  page: import('@playwright/test').Page,
  routine: { routineId: string; revision: number; conversationId: string },
) {
  return page.evaluate(async routine => {
    const requestId = crypto.randomUUID();
    const acknowledgement = await window.wivyn.proactive.runNow({ routineId: routine.routineId, expectedRevision: routine.revision, requestId });
    // Retain then acknowledge the exact delivered reply; the ACK is receiver-initiated.
    await window.wivyn.proactive.runNowRequests!.legacyAck({
      conversationId: routine.conversationId, routineId: routine.routineId,
      expectedRevision: routine.revision, requestId, occurrenceId: acknowledgement.occurrenceId,
    });
    return acknowledgement;
  }, routine);
}
