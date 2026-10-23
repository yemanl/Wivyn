import { ConfirmationAction } from '../../components/ai-elements/confirmation';
import React from 'react';
import { OwnerConfirmation, confirmationAnswers } from '../../components/OwnerConfirmation';
import type { ActionDecision, ActionResult } from '@wivyn/contracts';

/** Pure review component: parent owns validated IPC, pending/uncertain state, and result reconciliation. */
export function ActionReview({ result, busy, error, onResume, onDecision, preserveFocus = false, onResumeRemoved }: {
  result: ActionResult; busy: boolean; error?: string; preserveFocus?: boolean; onResumeRemoved?: React.RefCallback<HTMLButtonElement>;
  /** Explicit owner re-confirmation for an approved record whose execution never started. */
  onResume?: () => void;
  onDecision: (decision: ActionDecision) => void;
}) {
  const p = result.proposal;
  const decide = (decision: ActionDecision['decision']) => { if (!busy && result.status === 'proposed') onDecision({ schemaVersion: 1, proposalId: p.proposalId,
    conversationId: p.conversationId, proposalDigest: p.proposalDigest, decision }); };
  return <OwnerConfirmation approvalId={p.proposalId} source="File action" pending={result.status === 'proposed'} tone={result.reason === 'expired' ? 'expired' : ['stale', 'uncertain', 'failed'].includes(result.status) ? 'risk' : undefined} aria-label="Review file action" aria-busy={busy}>
    <h2>{p.operation === 'create_text' ? 'Create text file' : 'Replace text file'}</h2>
    <ul className="confirmation-effects"><li data-effect={p.operation === 'create_text' ? '+' : '~'}><p><strong>Workspace-relative path:</strong> <code>{p.path}</code></p></li></ul>
    <p>Source conversation: <code>{p.conversationId}</code></p>
    <p>Proposal: <code>{p.proposalId}</code></p>
    <details open><summary>Exact proposed text</summary>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{p.preview.after}</pre>
      <p>{p.content.endsWith('\n') ? 'Ends with a newline.' : 'Does not end with a newline.'} {p.content.length === 0 ? 'Empty file.' : ''}</p>
    </details>
    <p>Workspace identity: <code>{p.workspaceIdentity}</code></p>
    <p>Approval expires: {new Date(p.expiresAt).toISOString()}</p>
    <p>Only approve changes in a stable local workspace you control. Read access alone does not permit writing.</p>
    <details><summary>Exact original text{p.preview.before === null ? ' (file absent)' : ''}</summary>
      <pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{p.preview.before ?? '(absent)'}</pre>
    </details>
    <details><summary>Full replacement diff</summary><pre style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{p.preview.diff}</pre></details>
    <p role="status">{result.status}{result.reason === 'none' ? '' : `: ${result.reason}`}</p>
    {result.status === 'uncertain' && <p>Outcome is uncertain. Inspect the target manually before proposing another operation. This action will not be retried.</p>}
    {error && <p role="alert">{error}</p>}
    <div className={confirmationAnswers}>
    {result.status === 'approved' && onResume && <div>
      <p>Approval is recorded but execution never started, for example after a restart. Resuming rechecks this exact proposal, its expiry, the workspace grant and the target; work that already ran is never repeated.</p>
      <ConfirmationAction variant="outline" ref={onResumeRemoved} type="button" disabled={preserveFocus ? undefined : busy} aria-disabled={preserveFocus ? busy : undefined} onClick={() => { if (!busy) onResume(); }}>Resume approved change</ConfirmationAction>
    </div>}
    <ConfirmationAction variant="outline" type="button" disabled={preserveFocus ? undefined : busy || result.status !== 'proposed'} aria-disabled={preserveFocus ? busy || result.status !== 'proposed' : undefined} onClick={() => decide('deny')}>Deny</ConfirmationAction>
    <ConfirmationAction type="button" disabled={preserveFocus ? undefined : busy || result.status !== 'proposed'} aria-disabled={preserveFocus ? busy || result.status !== 'proposed' : undefined} onClick={() => decide('approve')}>Approve exact change</ConfirmationAction>
    </div>
  </OwnerConfirmation>;
}
