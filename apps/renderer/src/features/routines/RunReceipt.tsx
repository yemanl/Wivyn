import { Button } from '../../components/ui/button';
import React from 'react';
import type { RunReceiptState } from './run-receipt.js';
export function RunReceipt({ state, connected, busy, onRefresh, onOpen }: { state: RunReceiptState; connected: boolean; busy: boolean; onRefresh(): void; onOpen(): void }) {
  const receipt = state.receipt;
  if (!receipt) return null;
  const ack = receipt.acknowledgement;
  const current = state.confirmed;
  const blocked = !connected || busy || state.status === 'loading';
  return <section className="work-surface work-recovery" aria-label="Requested routine run" data-receipt-occurrence={ack.occurrenceId} style={{ overflowWrap: 'anywhere', whiteSpace: 'pre-wrap' }}>
    <h2>Requested routine run</h2>
    <p>{receipt.title}. Routine: {receipt.routineId}. Source conversation: {receipt.conversationId}.</p>
    <p>Occurrence: {ack.occurrenceId}. Saved revision {ack.revision}; Run now (run_now). Engine-saved request time: <time dateTime={ack.scheduledAt}>{ack.scheduledAt}</time>.</p>
    <p>Original acknowledgement: {ack.status} ({ack.reason}); task: {ack.taskId ?? 'None'}. Control request: {receipt.requestId}.</p>
    <p>A saved reservation is not execution or completion. Scheduling settlement alone does not establish success; open the saved task for its authoritative outcome.</p>
    <p role="status" aria-live="polite">{state.status === 'loading' ? 'Reading exact run status…' : current ? `Last confirmed scheduling state: ${current.status} (${current.reason}). Saved task: ${current.taskId ?? 'None'}.` : 'Current run status has not been read. Refresh run status explicitly.'}</p>
    {state.message && <p role="alert">{state.message}</p>}
    {!connected && <p role="status">Disconnected. Last confirmed content may be out of date.</p>}
    <Button variant="outline" size="sm" type="button" data-receipt-refresh="" disabled={!connected} aria-disabled={blocked} onKeyDown={guard} onClick={() => { if (!blocked) onRefresh(); }}>Refresh run status</Button>
    {current?.taskId ? <Button variant="outline" size="sm" type="button" data-receipt-open="" disabled={!connected} aria-disabled={blocked || state.status !== 'ready'} onKeyDown={guard} onClick={() => { if (!blocked && state.status === 'ready') onOpen(); }}>Open requested run task</Button> : <p>No validated saved task destination is available for this run.</p>}
  </section>;
}
function guard(event: React.KeyboardEvent<HTMLButtonElement>) { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }
