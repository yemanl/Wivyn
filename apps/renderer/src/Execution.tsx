import { CapabilityActivity } from './Activity';
import { useEffect, useRef, useState } from 'react';
import type { TaskCreate, TaskView } from '@wivyn/contracts';
import { TaskListSchema } from '@wivyn/contracts';
import { McpManager } from './features/mcp/McpManager';
import { TaskCenter } from './features/tasks/TaskCenter';

// Keep the immutable retry identity through panel/conversation switches in this window.
const attempts = new Map<string, TaskCreate>();
const drafts = new Map<string, string>();
export function ExecutionManager({ conversationId }: { conversationId: string }) {
  const client = window.wivyn.execution;
  const [web, setWeb] = useState<Awaited<ReturnType<typeof client.webStatus>>>();
  const [tasks, setTasks] = useState<TaskView[]>([]);
  const [content, setContent] = useState(drafts.get(conversationId) ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const alive = useRef(true);
  const pending = attempts.get(conversationId);
  async function reload() {
    try {
      const [status, rows] = await Promise.all([client.webStatus(), client.tasks.list(conversationId)]);
      if (!alive.current) return;
      setWeb(status); setTasks(TaskListSchema.parse(rows));
      const attempt = attempts.get(conversationId);
      if (attempt && rows.some(r => r.taskId === attempt.taskId && r.requestId === attempt.requestId && r.content === attempt.content)) {
        attempts.delete(conversationId); drafts.delete(conversationId); setContent(''); setError('');
      }
    } catch (error) { if (alive.current) setError(String(error).includes('web_configuration_required') ? 'Web configuration is incomplete. Select brave and set the Engine API key, then restart Wivyn.' : 'Could not refresh Engine state. Retry refresh before creating more work.'); }
  }
  useEffect(() => {
    alive.current = true;
    let stopped = false; let timer: ReturnType<typeof setTimeout>;
    const tick = async () => { await reload(); if (!stopped) timer = setTimeout(() => void tick(), 750); };
    void tick();
    return () => { stopped = true; alive.current = false; clearTimeout(timer); };
  }, [conversationId]);
  async function create() {
    setBusy(true); setError('');
    const input = attempts.get(conversationId) ?? { taskId: crypto.randomUUID(), requestId: crypto.randomUUID(), conversationId, content: content.trim() };
    attempts.set(conversationId, input);
    try { await client.tasks.create(input); await reload(); }
    catch { if (alive.current) setError('Creation reply is unknown. Refresh to reconcile, or retry this same task.'); }
    finally { if (alive.current) setBusy(false); }
  }
  return <>
    <section aria-label="Web research"><h2>Web research</h2>
      <p>Web is disabled by default. Configure WIVYN_WEB_ENABLED=1, WIVYN_WEB_PROVIDER=brave and an Engine-only WIVYN_WEB_API_KEY, then restart Wivyn to install Web tools.</p>
      <p>Queries and retrieved content can reach your configured providers and remain in private history after access is revoked. Web pages are untrusted reference data.</p>
      {web && <><p>{web.enabled ? 'Web enabled' : 'Web disabled'}{web.restartRequired ? ' — startup configuration and Engine restart required to enable' : ''}</p>
        <button type="button" disabled={busy || web.restartRequired} onClick={async () => { setBusy(true); try { setWeb(await client.setWeb(!web.enabled)); } catch { setError('Web change reply is unknown. Refresh Engine state.'); } finally { setBusy(false); } }}>{web.enabled ? 'Revoke Web access' : 'Enable configured Web access'}</button></>}
    </section>
    <McpManager client={client.mcp} />
    {pending && <p role="status">An unresolved task creation retains its original instructions and retry identity.</p>}
    {tasks.filter(t => t.status === 'running' || t.status === 'queued').slice(0, 4).map(t => <section key={t.taskId} aria-label="Task activity"><CapabilityActivity conversationId={conversationId} taskId={t.taskId} /></section>)}
    <TaskCenter tasks={tasks} content={content} busy={busy} error={error}
      onContentChange={value => { if (!attempts.has(conversationId)) { drafts.set(conversationId, value); setContent(value); } }}
      onCreate={() => void create()} onReload={() => void reload()}
      onCancel={binding => { setBusy(true); void client.tasks.cancel(binding).then(reload).catch(() => setError('Cancellation reply is unknown. Refresh to check the confirmed outcome.')).finally(() => { if (alive.current) setBusy(false); }); }} />
  </>;
}
