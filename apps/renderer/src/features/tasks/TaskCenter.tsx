import React from 'react';
import { TASK_LIMITS } from '../../../../../packages/contracts/src/tasks.js';
import type { TaskBinding, TaskView } from '../../../../../packages/contracts/src/tasks.js';

const statusText: Record<TaskView['status'], string> = {
  queued: 'Waiting to start', running: 'Running', completed: 'Completed', failed: 'Failed', cancelled: 'Cancelled', needs_attention: 'Needs your attention',
};
const reasonText: Record<TaskView['reason'], string> = {
  none: '', provider_unavailable: 'Configure your model provider to start this task.', policy_denied: 'Task permissions changed. Review permissions before creating a new task.',
  native_failed: 'The task stopped without a committed answer.', uncertain_effect: 'A tool may have partially run. Inspect its effects before creating another task.',
  result_unavailable: 'A complete answer could not be verified. Review this task before continuing.',
};
/** Unmounted, controlled owner view. Parent retains UUIDs/draft across ambiguous replies and refreshes authoritative state. */
export function TaskCenter({ tasks, content, busy, error, onContentChange, onCreate, onCancel, onReload }: {
  tasks: readonly TaskView[]; content: string; busy: boolean; error?: string;
  onContentChange(content: string): void; onCreate(): void; onCancel(binding: TaskBinding): void; onReload(): void;
}) {
  return <section aria-label="Background tasks" aria-busy={busy}>
    <h2>Background tasks</h2>
    <p>Work continues when you switch chats. Quitting Wivyn stops work until the next launch.</p>
    <form onSubmit={event => { event.preventDefault(); if (!busy && content.trim() && content.trim().length <= TASK_LIMITS.content) onCreate(); }}>
      <label>Task instructions<textarea value={content} maxLength={TASK_LIMITS.content} disabled={busy} onChange={event => onContentChange(event.target.value)} /></label>
      <p>Your configured model receives these instructions. Tasks use only permitted tools; file changes still require your approval.</p>
      <button type="submit" disabled={busy || !content.trim() || content.trim().length > TASK_LIMITS.content}>Create background task</button>
    </form>
    <button type="button" disabled={busy} onClick={onReload}>Refresh tasks</button>
    {error && <p role="alert">{error}</p>}
    {!tasks.length && <p>No tasks in this conversation. Describe a task above to start one.</p>}
    <ol aria-label="Tasks in this conversation">{tasks.map(task => <li key={task.taskId}>
      <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{task.content}</p>
      <p role="status">{statusText[task.status]}{task.cancelRequested && (task.status === 'queued' || task.status === 'running') ? ' — cancellation requested; waiting for confirmation' : ''}</p>
      {reasonText[task.reason] && <p>{reasonText[task.reason]}</p>}
      {task.status === 'completed' && task.answer !== null && <div aria-label="Committed task answer"><strong>Committed answer</strong><p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{task.answer}</p></div>}
      {(task.status === 'queued' || task.status === 'running') && <button type="button" disabled={busy || task.cancelRequested} onClick={() => onCancel({ taskId: task.taskId, conversationId: task.conversationId })}>Cancel task</button>}
    </li>)}</ol>
    <p>Cancellation waits for confirmation and cannot undo tool actions that already happened.</p>
  </section>;
}
