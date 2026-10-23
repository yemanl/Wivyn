import { WorkRow } from '../../components/WorkRow';
import React from 'react';
import { ChainOfThought, ChainOfThoughtStep } from '../../components/ai-elements/chain-of-thought';
import { SystemMessage } from '../../components/ui/system-message';
import { Wrench } from 'lucide-react';
import type { ActivityClientState } from './reducer.js';

/** Pure private-desktop view: no transport, command authority, auto-focus, scrolling or animation. */
export function ActivityView({ state, showCommitted = true }: { state: ActivityClientState; showCommitted?: boolean }) {
  const projection = state.projection;
  const connected = state.connection === 'live';
  const busy = connected && ['queued', 'running', 'tools', 'retrying'].includes(projection?.status ?? '');
  return <section aria-label="Agent activity" aria-busy={busy} className="mt-6 text-xs text-subtle-foreground empty:hidden">
    {/* Idle and connecting are announced, not shown: the transcript itself already says what is happening. */}
    <SystemMessage className={`activity-status ${busy || (state.connection !== 'live' && state.connection !== 'connecting') ? '' : 'sr-only'}`} isIconHidden role="status" aria-live="polite">{connected ? `Agent: ${projection?.status ?? 'idle'}`
      : state.connection === 'connecting' ? 'Connecting to agent activity…'
        : 'Activity disconnected. Reconnect to refresh execution state.'}</SystemMessage>
    {projection?.provisional && connected && <div aria-label="Provisional assistant output">
      <strong>Provisional — not a final answer</strong>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{projection.provisional.text}</p>
      {projection.provisional.truncated && <p>Partial text shortened.</p>}
    </div>}
    {!!projection?.tools.length && <ChainOfThought open className="activity-trace"><ul aria-label="Tool activity">{projection.tools.map(tool => <WorkRow key={tool.id}>
      <ChainOfThoughtStep icon={Wrench} data-tool-status={tool.status} className="activity-step" label={`${tool.name === 'tool' ? 'Tool' : tool.name}: ${connected ? tool.status : `${tool.status} (last observed)`}`} />
    </WorkRow>)}</ul></ChainOfThought>}
    {showCommitted && !!projection?.requests.length && <ol aria-label="Recent request outcomes">{projection.requests.map(request => <WorkRow key={request.requestId}>
      {request.status === 'committed' ? <><strong>Committed answer</strong>
        <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{request.answer.text}</p>
        {request.answer.truncated && <p>Answer shortened. Full answer is in conversation history.</p>}</>
        : request.status === 'failed' ? 'Request failed.' : request.status === 'cancelled' ? 'Request cancelled.'
          : connected ? 'Request pending.' : 'Request pending (last observed).'}
    </WorkRow>)}</ol>}
    {projection?.windowed && <p>Showing recent activity only. Conversation history remains authoritative.</p>}
  </section>;
}
