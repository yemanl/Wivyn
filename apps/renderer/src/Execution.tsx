import { Button } from './components/ui/button';
import type { TaskReportMemory } from './features/tasks/report-memory';
import type { StageResult } from './features/tasks/result-staging';
import type { TaskBinding } from '@wivyn/contracts';
import type { ActionTarget } from './features/actions/destination-controller';
import React, { useEffect, useState } from 'react';
import { McpManager } from './features/mcp/McpManager';
import { TaskWorkspace } from './TaskWorkspace';

export function ExecutionManager({ conversationId, reportMemory, connected, onReference, onAction, taskTarget, onClearTaskTarget }: { conversationId: string; reportMemory?: TaskReportMemory | undefined; connected: boolean; onReference?: StageResult | undefined; taskTarget?: TaskBinding | undefined; onClearTaskTarget?: (() => void) | undefined; onAction?: ((target: ActionTarget) => void) | undefined }) {
  const client = window.wivyn.execution;
  const [web, setWeb] = useState<Awaited<ReturnType<typeof client.webStatus>>>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { let cancelled = false; void client.webStatus().then(value => { if (!cancelled) setWeb(value); }).catch(() => { if (!cancelled) setError('Could not load Web settings.'); }); return () => { cancelled = true; }; }, []);
  return <>
    <section aria-label="Web research"><h2>Web research</h2>
      <p>Web is disabled by default. Configure WIVYN_WEB_ENABLED=1, WIVYN_WEB_PROVIDER=brave and an Engine-only WIVYN_WEB_API_KEY, then restart Wivyn to install Web tools.</p>
      <p>Queries and retrieved content can reach your configured providers and remain in private history after access is revoked. Web pages are untrusted reference data.</p>
      {web && <><p>{web.enabled ? 'Web enabled' : 'Web disabled'}{web.restartRequired ? ' — startup configuration and Engine restart required to enable' : ''}</p>
        <Button variant="outline" size="sm" type="button" disabled={busy || web.restartRequired} onClick={async () => { setBusy(true); try { setWeb(await client.setWeb(!web.enabled)); } catch { setError('Web change reply is unknown. Refresh Engine state.'); } finally { setBusy(false); } }}>{web.enabled ? 'Revoke Web access' : 'Enable configured Web access'}</Button></>}
    </section>
    <McpManager client={client.mcp} />
    {error && <p role="alert">{error}</p>}
    {taskTarget && onClearTaskTarget && <Button variant="outline" size="sm" type="button" onClick={onClearTaskTarget}>Return task workspace to selected conversation</Button>}
    <TaskWorkspace reportMemory={reportMemory} onReference={onReference} onAction={onAction} connected={connected} key={taskTarget?.conversationId ?? conversationId} conversationId={taskTarget?.conversationId ?? conversationId} {...(taskTarget ? { target: taskTarget } : {})} />
  </>;
}
