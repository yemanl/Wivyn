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
    <section aria-label="Web research" className="flex flex-col gap-3"><div className="flex flex-col gap-1"><h2>Web research</h2>
      <p className="text-xs text-subtle-foreground">Web is disabled by default. Configure WIVYN_WEB_ENABLED=1, WIVYN_WEB_PROVIDER=brave and an Engine-only WIVYN_WEB_API_KEY, then restart Wivyn to install Web tools.</p>
      <p className="text-xs text-subtle-foreground">Queries and retrieved content can reach your configured providers and remain in private history after access is revoked. Web pages are untrusted reference data.</p></div>
      {web && <div className="flex items-center justify-between gap-4 rounded-xl border bg-card px-5 py-4"><p className="flex items-center gap-2 text-sm text-foreground"><span aria-hidden="true" className={web.enabled ? 'size-1.5 rounded-full bg-ring' : 'size-1.5 rounded-full bg-disabled-foreground'} />{web.enabled ? 'Web enabled' : 'Web disabled'}{web.restartRequired ? ' — startup configuration and Engine restart required to enable' : ''}</p>
        <Button variant={web.enabled ? 'outline' : 'default'} size="sm" className="shrink-0" type="button" disabled={busy || web.restartRequired} onClick={async () => { setBusy(true); try { setWeb(await client.setWeb(!web.enabled)); } catch { setError('Web change reply is unknown. Refresh Engine state.'); } finally { setBusy(false); } }}>{web.enabled ? 'Revoke Web access' : 'Enable configured Web access'}</Button></div>}
    </section>
    <McpManager client={client.mcp} />
    {error && <p role="alert">{error}</p>}
    {taskTarget && onClearTaskTarget && <Button variant="outline" size="sm" className="self-start" type="button" onClick={onClearTaskTarget}>Return task workspace to selected conversation</Button>}
    <TaskWorkspace reportMemory={reportMemory} onReference={onReference} onAction={onAction} connected={connected} key={taskTarget?.conversationId ?? conversationId} conversationId={taskTarget?.conversationId ?? conversationId} {...(taskTarget ? { target: taskTarget } : {})} />
  </>;
}
