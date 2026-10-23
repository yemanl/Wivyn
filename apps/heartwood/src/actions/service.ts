import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { ACTION_LIMITS, ActionDecisionSchema, ActionError, ActionInputSchema, ActionResumeSchema, checkedText, fail, hash, parse, preview, proposalHash } from './domain.js';
import type { ActionDurablePort, ActionRecord, ActionResult } from './domain.js';
import type { ActionFilesystem } from './filesystem.js';

export function createActionService(durable: ActionDurablePort, filesystem: ActionFilesystem, now = Date.now) {
  const active = new Set<string>();
  const record = (records: ActionRecord[], id: string, conversationId: string) => records.find(r => r.result.proposal.proposalId === id && r.result.proposal.conversationId === conversationId) ?? fail('not_found');
  const load = (id: string, conversationId: string) => durable.transaction(s => structuredClone(record(s.records, id, conversationId)));
  async function finish(id: string, conversationId: string, status: ActionResult['status'], reason: ActionResult['reason']) {
    return durable.transaction(s => {
      const r = record(s.records, id, conversationId);
      if (r.result.status === 'executing') Object.assign(r.result, { status, reason });
      return structuredClone(r.result);
    });
  }
  const service = {
    /** requestKey/conversationId must be bound by Engine, never copied from model-supplied arguments. */
    async propose(conversationId: string, requestKey: string, input: unknown): Promise<ActionResult> {
      parse(z.uuid(), conversationId);
      parse(z.string().min(1).max(160), requestKey);
      const args = parse(ActionInputSchema, input);
      checkedText(args.content);
      const same = (r: ActionRecord) => {
        const p = r.result.proposal;
        if (p.conversationId !== conversationId || p.operation !== args.operation || p.path !== args.path || p.content !== args.content) fail('conflict');
        return structuredClone(r.result);
      };
      const existing = await durable.transaction(s => s.records.find(r => r.requestKey === requestKey) ?? null);
      if (existing) return same(existing);
      let observed: Awaited<ReturnType<ActionFilesystem['inspect']>>;
      try { observed = await filesystem.inspect(args.path); } catch (e) { throw e instanceof ActionError ? e : new ActionError('policy_denied'); }
      if ((args.operation === 'create_text') !== (observed.baseline === null)) return fail('target_changed');
      const view = preview(args.path, observed.text, args.content);
      const createdAt = now();
      const p = { schemaVersion: 1 as const, proposalId: randomUUID(), conversationId, operation: args.operation, workspaceIdentity: observed.workspaceIdentity,
        path: args.path, parentIdentity: observed.parentIdentity, baseline: observed.baseline, content: args.content, proposedDigest: hash(args.content),
        preview: view, previewDigest: hash(JSON.stringify(view)), createdAt, expiresAt: createdAt + ACTION_LIMITS.lifetimeMs };
      return durable.transaction(s => {
        const duplicate = s.records.find(r => r.requestKey === requestKey);
        if (duplicate) return same(duplicate);
        if (s.records.length >= ACTION_LIMITS.proposals) return fail('capacity');
        const result: ActionResult = { proposal: { ...p, proposalDigest: proposalHash(p) }, status: 'proposed', reason: 'none' };
        s.records.push({ result, requestKey, stagedIdentity: null, decision: null });
        return structuredClone(result);
      });
    },
    async list(conversationId: string) {
      parse(z.uuid(), conversationId);
      return durable.transaction(s => s.records.filter(r => r.result.proposal.conversationId === conversationId).map(r => structuredClone(r.result)));
    },
    async get(id: string, conversationId: string) { return (await load(parse(z.uuid(), id), parse(z.uuid(), conversationId))).result; },
    /** Private trusted decision only. This method records consent; it never writes a file. */
    async decide(input: unknown): Promise<ActionResult> {
      const decision = parse(ActionDecisionSchema, input);
      return durable.transaction(s => {
        const r = record(s.records, decision.proposalId, decision.conversationId);
        if (r.result.proposal.proposalDigest !== decision.proposalDigest) return fail('conflict');
        if (r.result.status !== 'proposed') return structuredClone(r.result);
        if (now() >= r.result.proposal.expiresAt) Object.assign(r.result, { status: 'stale', reason: 'expired' });
        else { r.decision = decision; Object.assign(r.result, decision.decision === 'approve' ? { status: 'approved', reason: 'none' } : { status: 'denied', reason: 'user_denied' }); }
        return structuredClone(r.result);
      });
    },
    /** Called by trusted Engine after private approval, never exposed as a model tool. */
    async execute(id: string, conversationId: string): Promise<ActionResult> {
      const claim = await durable.transaction(s => {
        const r = record(s.records, id, conversationId);
        if (r.result.status === 'proposed') return fail('approval_required');
        if (r.result.status !== 'approved') return { claimed: false, result: structuredClone(r.result) };
        if (now() >= r.result.proposal.expiresAt) { Object.assign(r.result, { status: 'stale', reason: 'expired' }); return { claimed: false, result: structuredClone(r.result) }; }
        r.result.status = 'executing';
        return { claimed: true, result: structuredClone(r.result) };
      });
      if (!claim.claimed) return claim.result;
      const p = claim.result.proposal;
      active.add(id);
      let publishing = false;
      try {
        const observed = await filesystem.inspect(p.path, p.workspaceIdentity, p.parentIdentity);
        if (JSON.stringify(observed.baseline) !== JSON.stringify(p.baseline)) return await finish(id, conversationId, 'stale', 'target_changed');
        const stagedIdentity = await filesystem.stage(p);
        await durable.transaction(s => { record(s.records, id, conversationId).stagedIdentity = stagedIdentity; });
        if (now() >= p.expiresAt) return await finish(id, conversationId, 'stale', 'expired');
        await filesystem.publish(p, stagedIdentity, () => { if (now() >= p.expiresAt) return fail('expired'); publishing = true; });
        return await finish(id, conversationId, 'applied', 'none');
      } catch (error) {
        // Even commit failures after publication leave intent durable; no retry issues another write.
        return await finish(id, conversationId, publishing ? 'uncertain' : error instanceof ActionError && ['target_changed', 'expired'].includes(error.code) ? 'stale' : 'failed',
          publishing ? 'interrupted' : error instanceof ActionError ? error.code === 'expired' ? 'expired' : error.code === 'target_changed' ? 'target_changed' : 'policy_denied' : 'io_failure');
      } finally { active.delete(id); }
    },
    /**
     * Explicit private owner re-confirmation for a persisted `approved` record whose execution never
     * started (crash between the approval commit and the executing claim). Startup recovery never
     * calls this. It reuses the same single-claim execute path, which rechecks expiry, grant, target
     * and identity before publishing, so it cannot write twice or bypass approval.
     */
    async resume(input: unknown): Promise<ActionResult> {
      const parsed = parse(ActionResumeSchema, input);
      const current = await load(parsed.proposalId, parsed.conversationId);
      if (current.result.proposal.proposalDigest !== parsed.proposalDigest) return fail('conflict');
      // A record that is still `proposed` has no consent; execute refuses it with approval_required.
      return service.execute(parsed.proposalId, parsed.conversationId);
    },
    /** Startup only, before scheduling work, after the previous executor is known to be stopped. Never mutates files. */
    async reconcile(id: string, conversationId: string): Promise<ActionResult> {
      const r = await load(id, conversationId);
      if (r.result.status !== 'executing' || active.has(id)) return r.result;
      const p = r.result.proposal;
      try {
        const observed = await filesystem.inspect(p.path, p.workspaceIdentity, p.parentIdentity);
        if (r.stagedIdentity !== null && observed.baseline?.identity === r.stagedIdentity && observed.baseline.digest === p.proposedDigest) {
          return await finish(id, conversationId, 'applied', 'observed_after_restart');
        }
      } catch { /* An inaccessible/revoked/changed workspace proves no outcome. */ }
      return finish(id, conversationId, 'uncertain', 'interrupted');
    },
    async pendingRecovery() { return durable.transaction(s => s.records.filter(r => r.result.status === 'executing').map(r => ({ proposalId: r.result.proposal.proposalId, conversationId: r.result.proposal.conversationId }))); },
  };
  return service;
}
export type ActionService = ReturnType<typeof createActionService>;
