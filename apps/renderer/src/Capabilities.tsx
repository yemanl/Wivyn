import { useEffect, useRef, useState } from 'react';
import type { ActionDecision, ActionResult, ActionResume, SkillDiscovery } from '@wivyn/contracts';
import { ActionReview } from './features/actions/ActionReview';
import { ActivityView } from './features/activity/ActivityView';
import { beginActivity, disconnectActivity, reduceActivity } from './features/activity/reducer';
import type { ActivityClientState } from './features/activity/reducer';

export function CapabilityActivity({ conversationId }: { conversationId: string }) {
  const [state, setState] = useState<ActivityClientState>();
  useEffect(() => {
    let cancelled = false;
    let stream: string | undefined;
    let current: ActivityClientState | undefined;
    let timer: ReturnType<typeof setTimeout>;
    const client = window.wivyn.capabilities;
    const tick = async () => {
      try {
        if (!stream) {
          const attached = await client.attach(conversationId);
          if (cancelled) { await client.detach(attached.streamId); return; }
          stream = attached.streamId;
          current = beginActivity(conversationId, stream); setState(current);
        }
        const events = await client.poll(stream);
        if (cancelled) return;
        if (!current) throw new Error('Activity unavailable');
        current = events.reduce(reduceActivity, current);
        setState(current);
        if (current.connection === 'resync_required') { await client.detach(stream); stream = undefined; }
      } catch {
        if (cancelled) return;
        setState(current => current ? disconnectActivity(current) : current);
        if (stream) void client.detach(stream).catch(() => {});
        stream = undefined;
      }
      if (!cancelled) timer = setTimeout(() => void tick(), stream ? 150 : 500);
    };
    void tick();
    return () => { cancelled = true; clearTimeout(timer); if (stream) void client.detach(stream).catch(() => {}); };
  }, [conversationId]);
  // Committed answers stay in the transcript; activity only shows live/provisional state.
  return state ? <ActivityView state={state} showCommitted={false} /> : null;
}

export function CapabilityManager({ conversationId, onBack }: { conversationId: string; onBack(): void }) {
  const [skills, setSkills] = useState<SkillDiscovery>();
  const [actions, setActions] = useState<ActionResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const mutation = useRef(0);
  const mutating = useRef(false);
  const client = window.wivyn.capabilities;
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const revision = mutation.current;
      try {
        const [found, proposals] = await Promise.all([client.skills(), client.actions(conversationId)]);
        if (!cancelled && !mutating.current && revision === mutation.current) { setSkills(found); setActions(proposals); }
      } catch { if (!cancelled) setError('Could not refresh capabilities. Reopen this panel to reconcile with Engine state.'); }
      if (!cancelled) timer = setTimeout(() => void refresh(), 500);
    };
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, conversationId]);
  async function decide(input: ActionDecision) {
    mutating.current = true; mutation.current++; setBusy(true); setError('');
    try { const result = await client.decide(input); setActions(current => current.map(item => item.proposal.proposalId === input.proposalId ? result : item)); }
    catch { setError('Decision reply is unknown. Refreshing authoritative Engine state; no operation is automatically retried.'); }
    finally { mutating.current = false; mutation.current++; setBusy(false); }
  }
  async function resume(input: ActionResume) {
    mutating.current = true; mutation.current++; setBusy(true); setError('');
    try { const result = await client.resume(input); setActions(current => current.map(item => item.proposal.proposalId === input.proposalId ? result : item)); }
    catch { setError('Resume reply is unknown. Refreshing authoritative Engine state; the same proposal is never executed twice.'); }
    finally { mutating.current = false; mutation.current++; setBusy(false); }
  }
  return <section className="capability-manager" aria-label="Skills and file actions">
    <button type="button" autoFocus onClick={onBack}>Back to conversation</button>
    <h2>Local Skills</h2>
    <p>Installed Skills start disabled. Enabled instructions can reach your configured provider. Skills are untrusted and grant no permissions; scripts never run automatically.</p>
    {skills?.skills.map(skill => <div key={skill.id}><label><input type="checkbox" checked={skill.enabled} disabled={busy} onChange={async event => {
      mutating.current = true; mutation.current++; setBusy(true); setError('');
      try { setSkills(await client.setSkill(skill.id, event.target.checked)); }
      catch { setError('Enablement reply is unknown. Refreshing persisted Engine settings.'); }
      finally { mutating.current = false; mutation.current++; setBusy(false); }
    }} />{skill.name}</label><p>{skill.description}</p></div>)}
    {skills && !skills.skills.length && <p>No available local Skills. Configure WIVYN_SKILLS_DIRECTORY in the Engine startup environment.</p>}
    {!!skills?.errors.length && <p>Some Skills could not be loaded: {skills.errors.map(item => item.code).join(', ')}.</p>}
    {skills?.truncated && <p>Discovery limit reached.</p>}
    <h2>File actions</h2><p>Approval records consent. Only “applied” confirms the durable result. An uncertain action requires manual inspection.</p>
    {!actions.length && <p>No proposed file actions in this conversation.</p>}
    {error && <p role="alert">{error}</p>}
    {actions.map(result => <ActionReview key={result.proposal.proposalId} result={result} busy={busy} onDecision={input => void decide(input)}
      onResume={() => void resume({ schemaVersion: 1, proposalId: result.proposal.proposalId, conversationId: result.proposal.conversationId, proposalDigest: result.proposal.proposalDigest })} />)}
  </section>;
}
