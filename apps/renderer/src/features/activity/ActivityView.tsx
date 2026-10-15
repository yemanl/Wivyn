import React from 'react';
import type { ActivityClientState } from './reducer.js';

/** Pure private-desktop view: no transport, command authority, auto-focus, scrolling or animation. */
export function ActivityView({ state, showCommitted = true }: { state: ActivityClientState; showCommitted?: boolean }) {
  const projection = state.projection;
  const connected = state.connection === 'live';
  return <section aria-label="Agent activity" aria-busy={connected && ['queued', 'running', 'tools', 'retrying'].includes(projection?.status ?? '')}>
    <p role="status" aria-live="polite">{connected ? `Agent: ${projection?.status ?? 'idle'}`
      : state.connection === 'connecting' ? 'Connecting to agent activity…'
        : 'Activity disconnected. Reconnect to refresh execution state.'}</p>
    {projection?.provisional && connected && <div aria-label="Provisional assistant output">
      <strong>Provisional — not a final answer</strong>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{projection.provisional.text}</p>
      {projection.provisional.truncated && <p>Partial text shortened.</p>}
    </div>}
    {!!projection?.tools.length && <ul aria-label="Tool activity">{projection.tools.map(tool => <li key={tool.id}>
      {tool.name === 'tool' ? 'Tool' : tool.name}: {connected ? tool.status : `${tool.status} (last observed)`}
    </li>)}</ul>}
    {showCommitted && !!projection?.requests.length && <ol aria-label="Recent request outcomes">{projection.requests.map(request => <li key={request.requestId}>
      {request.status === 'committed' ? <><strong>Committed answer</strong>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{request.answer.text}</p>
        {request.answer.truncated && <p>Answer shortened. Full answer is in conversation history.</p>}</>
        : request.status === 'failed' ? 'Request failed.' : request.status === 'cancelled' ? 'Request cancelled.'
          : connected ? 'Request pending.' : 'Request pending (last observed).'}
    </li>)}</ol>}
    {projection?.windowed && <p>Showing recent activity only. Conversation history remains authoritative.</p>}
  </section>;
}
