import type { Snapshot } from '@wivyn/protocol';

/** Test-only: each turn with the text its items carry, so older assertions read a whole turn at once. */
export function outcomes(snapshot: Snapshot) {
  const texts = (requestId: string, type: 'message' | 'partial') =>
    snapshot.items
      .flatMap(item =>
        item.requestId === requestId &&
        !item.live &&
        item.type === type &&
        (item.type !== 'message' || item.role === 'wivyn')
          ? [item.text]
          : [],
      )
      .join('\n');
  return snapshot.turns.map(({ requestId, message, status }) => ({
    requestId,
    message,
    durable: true as const,
    outcome:
      status === 'answered'
        ? { status, answer: texts(requestId, 'message') }
        : status === 'cancelled'
          ? { status, partial: texts(requestId, 'partial') }
          : status === 'failed'
            ? { status, code: 'provider_failed' as const }
            : { status },
  }));
}
