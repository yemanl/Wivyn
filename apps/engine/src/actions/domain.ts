import { createHash } from 'node:crypto';
import { z } from 'zod';
import { ACTION_LIMITS, ActionDecisionSchema, ActionInputSchema, ActionProposalSchema, ActionResultSchema } from '../../../../packages/contracts/src/actions.js';
import type { ActionProposal } from '../../../../packages/contracts/src/actions.js';
export * from '../../../../packages/contracts/src/actions.js';

export class ActionError extends Error {
  constructor(readonly code: 'expired' | 'invalid_request' | 'policy_denied' | 'target_changed' | 'approval_required' | 'conflict' | 'not_found' | 'capacity' | 'store_unavailable' | 'corrupt_store') { super(code); }
}
export const fail = (code: ActionError['code']): never => { throw new ActionError(code); };
export const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');
export function parse<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) return fail('invalid_request');
  return result.data;
}
export function checkedText(content: string) {
  if (Buffer.byteLength(content) > ACTION_LIMITS.bytes || /[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/.test(content) || Buffer.from(content, 'utf8').toString('utf8') !== content) fail('policy_denied');
  return content;
}
export function preview(path: string, before: string | null, after: string) {
  const lines = (s: string, prefix: string) => s === '' ? '' : s.split('\n').map((line, i, all) => i === all.length - 1 && line === '' ? '' : `${prefix}${line}\n${i === all.length - 1 ? '\\ No newline at end of file\n' : ''}`).join('');
  const count = (s: string) => s === '' ? 0 : s.split('\n').length - (s.endsWith('\n') ? 1 : 0);
  const oldLines = count(before ?? ''); const newLines = count(after);
  const hunk = oldLines === 0 && newLines === 0 ? '' : `@@ -${oldLines ? 1 : 0},${oldLines} +${newLines ? 1 : 0},${newLines} @@\n`;
  const result = { before, after, diff: `--- ${before === null ? '/dev/null' : path}\n+++ ${path}\n${hunk}${lines(before ?? '', '-')}${lines(after, '+')}` };
  if (Buffer.byteLength(JSON.stringify(result)) > ACTION_LIMITS.previewBytes) fail('policy_denied');
  return result;
}
export function proposalHash(p: Omit<ActionProposal, 'proposalDigest'> | ActionProposal) {
  // Explicit order also protects approval after transport object-key reordering.
  return hash(JSON.stringify([p.schemaVersion, p.proposalId, p.conversationId, p.operation, p.workspaceIdentity, p.path,
    p.parentIdentity, p.baseline, p.content, p.proposedDigest, p.previewDigest, p.createdAt, p.expiresAt]));
}
export const RecordSchema = z.strictObject({
  result: ActionResultSchema, requestKey: z.string().min(1).max(160),
  stagedIdentity: z.string().max(100).nullable(), decision: ActionDecisionSchema.nullable(),
});
export type ActionRecord = z.infer<typeof RecordSchema>;
export const StateSchema = z.strictObject({ records: z.array(RecordSchema).max(ACTION_LIMITS.proposals) });
export type ActionState = z.infer<typeof StateSchema>;
export function validateState(value: unknown): ActionState {
  const parsed = StateSchema.safeParse(value);
  if (!parsed.success) return fail('corrupt_store');
  const state = parsed.data;
  const keys = state.records.map(r => r.requestKey);
  const ids = state.records.map(r => r.result.proposal.proposalId);
  if (new Set(keys).size !== keys.length || new Set(ids).size !== ids.length) fail('corrupt_store');
  for (const { result: { proposal: p, status }, stagedIdentity, decision } of state.records) {
    try {
      parse(ActionInputSchema, { operation: p.operation, path: p.path, content: p.content });
      checkedText(p.content);
      if (p.preview.before !== null) checkedText(p.preview.before);
      if (JSON.stringify(preview(p.path, p.preview.before, p.content)) !== JSON.stringify(p.preview) ||
          hash(JSON.stringify(p.preview)) !== p.previewDigest || hash(p.content) !== p.proposedDigest || proposalHash(p) !== p.proposalDigest ||
          (p.operation === 'create_text') !== (p.baseline === null) || (p.baseline === null) !== (p.preview.before === null) ||
          (p.baseline !== null && p.baseline.digest !== hash(p.preview.before!)) ||
          p.expiresAt !== p.createdAt + ACTION_LIMITS.lifetimeMs ||
          (stagedIdentity !== null && ['proposed', 'approved', 'denied'].includes(status))) fail('corrupt_store');
      if (decision !== null && (decision.proposalId !== p.proposalId || decision.conversationId !== p.conversationId || decision.proposalDigest !== p.proposalDigest)) fail('corrupt_store');
      if (['approved', 'executing', 'applied', 'uncertain', 'failed'].includes(status) && decision?.decision !== 'approve') fail('corrupt_store');
      if (status === 'denied' && decision?.decision !== 'deny') fail('corrupt_store');
      parse(ActionProposalSchema, p);
    } catch { fail('corrupt_store'); }
  }
  return state;
}
/** Atomic, rollback-on-throw native Session commit. Callback must perform no external I/O. */
export interface ActionDurablePort { transaction<T>(change: (state: ActionState) => T): Promise<T> }
