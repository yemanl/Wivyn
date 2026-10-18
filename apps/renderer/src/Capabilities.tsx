import * as React from 'react';
import { SkillInspectionController } from './skill-inspection';
import { SkillInstructions } from './SkillInstructions';
import { ExecutionManager } from './Execution';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ActionDecision, ActionResult, ActionResume, SkillDiscovery } from '@wivyn/contracts';
import { ActionReview } from './features/actions/ActionReview';

export function CapabilityManager({ conversationId, connected, onBack }: { conversationId: string; connected: boolean; onBack(): void }) {
  const [skills, setSkills] = useState<SkillDiscovery>();
  const [actions, setActions] = useState<ActionResult[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const back = useRef<HTMLButtonElement>(null);
  const launcher = useRef<HTMLButtonElement | null>(null);
  const viewer = useRef<HTMLDivElement>(null);
  const [inspector] = useState(() => new SkillInspectionController(id => window.wivyn.capabilities.readSkill(id)));
  const inspection = useSyncExternalStore(inspector.subscribe, inspector.getSnapshot, inspector.getSnapshot);
  useEffect(() => () => inspector.dispose(), [inspector]);
  function restoreFocus() {
    const target = launcher.current?.isConnected && !launcher.current.disabled ? launcher.current : back.current;
    target?.focus({ preventScroll: true });
  }
  function closeInspector() { inspector.close(); restoreFocus(); }
  function observe(found: SkillDiscovery) {
    const ownedFocus = viewer.current?.contains(document.activeElement);
    inspector.observe(found);
    if (ownedFocus && !inspector.getSnapshot()) back.current?.focus({ preventScroll: true });
    setSkills(found);
  }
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
        if (!cancelled && !mutating.current && revision === mutation.current) { observe(found); setActions(proposals); }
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
    <button ref={back} type="button" autoFocus onClick={onBack}>Back to conversation</button>
    <ExecutionManager connected={connected} key={conversationId} conversationId={conversationId} />
    <h2>Local Skills</h2>
    <p>Installed Skills start disabled. Enabled instructions can reach your configured provider. Skills are untrusted and grant no permissions; scripts never run automatically.</p>
    <div ref={viewer}>{inspection && <SkillInstructions inspection={inspection} connected={connected} onClose={closeInspector} onRetry={() => { void inspector.retry(); }} />}</div>
    {skills?.skills.map(skill => <div key={skill.id}><label><input type="checkbox" checked={skill.enabled} disabled={busy} onChange={async event => {
      const enabled = event.target.checked;
      if (!enabled) inspector.invalidate(skill.id);
      mutating.current = true; mutation.current++; setBusy(true); setError('');
      try { observe(await client.setSkill(skill.id, enabled)); }
      catch { setError('Enablement reply is unknown. Refreshing persisted Engine settings.'); }
      finally { mutating.current = false; mutation.current++; setBusy(false); }
    }} />{skill.name}</label><p>{skill.description}</p>{skill.enabled
      ? <button type="button" disabled={busy} aria-label={`Inspect instructions: ${skill.name}`} onClick={event => { launcher.current = event.currentTarget; void inspector.open(skill); }}>Inspect instructions</button>
      : <p>Inspection requires existing enablement.</p>}</div>)}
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
