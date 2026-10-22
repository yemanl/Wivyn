import { Item } from './components/ui/item';
import { Button } from './components/ui/button';
import type { TaskReportMemory } from './features/tasks/report-memory';
import type { StageResult } from './features/tasks/result-staging';
import type { TaskBinding } from '@wivyn/contracts';
import { actionSession } from './features/actions/destination-validation';
import type { ActionTarget } from './features/actions/destination-controller';
import * as React from 'react';
import { SkillInspectionController } from './skill-inspection';
import { SkillInstructions } from './SkillInstructions';
import { ExecutionManager } from './Execution';
import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { ActionDecision, ActionResult, ActionResume, SkillDiscovery } from '@wivyn/contracts';
import { ActionReview } from './features/actions/ActionReview';

export function CapabilityManager({ conversationId, reportMemory, referenceDestination, connected, onBack, onReference, onAction, taskTarget, onClearTaskTarget }: { conversationId: string; reportMemory?: TaskReportMemory | undefined; referenceDestination?: string; connected: boolean; onReference?: StageResult | undefined; onBack(): void; taskTarget?: TaskBinding | undefined; onClearTaskTarget?: (() => void) | undefined; onAction?: ((target: ActionTarget) => void) | undefined }) {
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
  const [actionOps] = useState(() => actionSession(client));
  const [, updateOperations] = useState(0);
  useEffect(() => actionOps.subscribe(() => updateOperations(n => n + 1)), [actionOps]);
  useEffect(() => {
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;
    const refresh = async () => {
      const revision = mutation.current; const actionVersion = actionOps.version();
      try {
        const [found, proposals] = await Promise.all([client.skills(), client.actions(conversationId)]);
        if (!cancelled && !mutating.current && revision === mutation.current && actionVersion === actionOps.version()) {
          observe(found);
          for (const proposal of proposals) if (!actionOps.operation(proposal.proposal)?.running) actionOps.observe(proposal);
          setActions(proposals);
        }
      } catch { if (!cancelled) setError('Could not refresh capabilities. Reopen this panel to reconcile with Engine state.'); }
      if (!cancelled) timer = setTimeout(() => void refresh(), 500);
    };
    void refresh();
    return () => { cancelled = true; clearTimeout(timer); };
  }, [client, conversationId]);
  async function act(input: ActionDecision | ActionResume, operation: 'approve' | 'deny' | 'resume') {
    const result = actions.find(r => r.proposal.proposalId === input.proposalId && r.proposal.conversationId === input.conversationId && r.proposal.proposalDigest === input.proposalDigest);
    if (!connected || busy || !result || actionOps.operation(result.proposal)) return;
    mutating.current = true; mutation.current++; setBusy(true); setError('');
    try {
      await actionOps.mutate(result, operation);
      if (actionOps.operation(result.proposal)?.uncertain) setError('Decision reply is unknown. Refreshing authoritative Engine state; no operation is automatically retried.');
    } finally { mutating.current = false; mutation.current++; setBusy(false); }
  }
  return <section className="capability-manager feature-page" aria-label="Skills and file actions">
    <p style={{ overflowWrap: 'anywhere' }}>Result follow-ups use selected ordinary chat: {referenceDestination ?? conversationId}. Staging keeps its draft; only Send submits.</p>
    <Button variant="outline" size="sm" ref={back} type="button" autoFocus onClick={onBack}>Back to conversation</Button>
    <ExecutionManager reportMemory={reportMemory} onReference={onReference} onClearTaskTarget={() => { onClearTaskTarget?.(); back.current?.focus({ preventScroll: true }); }} taskTarget={taskTarget} onAction={onAction} connected={connected} key={conversationId} conversationId={conversationId} />
    <h2>Local Skills</h2>
    <p>Installed Skills start disabled. Enabled instructions can reach your configured provider. Skills are untrusted and grant no permissions; scripts never run automatically.</p>
    <div ref={viewer}>{inspection && <SkillInstructions inspection={inspection} connected={connected} onClose={closeInspector} onRetry={() => { void inspector.retry(); }} />}</div>
    {skills?.skills.map(skill => <Item key={skill.id} asChild variant="outline" className="feature-record"><div><label><input type="checkbox" checked={skill.enabled} disabled={busy} onChange={async event => {
      const enabled = event.target.checked;
      if (!enabled) inspector.invalidate(skill.id);
      mutating.current = true; mutation.current++; setBusy(true); setError('');
      try { observe(await client.setSkill(skill.id, enabled)); }
      catch { setError('Enablement reply is unknown. Refreshing persisted Engine settings.'); }
      finally { mutating.current = false; mutation.current++; setBusy(false); }
    }} />{skill.name}</label><p>{skill.description}</p>{skill.enabled
      ? <Button variant="outline" size="sm" type="button" disabled={busy} aria-label={`Inspect instructions: ${skill.name}`} onClick={event => { launcher.current = event.currentTarget; void inspector.open(skill); }}>Inspect instructions</Button>
      : <p>Inspection requires existing enablement.</p>}</div></Item>)}
    {skills && !skills.skills.length && <p>No available local Skills. Configure WIVYN_SKILLS_DIRECTORY in the Engine startup environment.</p>}
    {!!skills?.errors.length && <p>Some Skills could not be loaded: {skills.errors.map(item => item.code).join(', ')}.</p>}
    {skills?.truncated && <p>Discovery limit reached.</p>}
    <h2>File actions</h2><p>Approval records consent. Only “applied” confirms the durable result. An uncertain action requires manual inspection.</p>
    {!actions.length && <p>No proposed file actions in this conversation.</p>}
    {error && <p role="alert">{error}</p>}
    {actions.map(result => <ActionReview key={result.proposal.proposalId} result={result} busy={busy || !connected || actionOps.guarded(result)} onDecision={input => void act(input, input.decision)}
      onResume={() => void act({ schemaVersion: 1, proposalId: result.proposal.proposalId, conversationId: result.proposal.conversationId, proposalDigest: result.proposal.proposalDigest }, 'resume')} />)}
  </section>;
}
