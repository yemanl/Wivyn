import { Button } from './components/ui/button';
import * as React from 'react';
import { useEffect, useRef } from 'react';
import type { SkillInspection } from './skill-inspection';

export function SkillInstructions({ inspection, connected, onClose, onRetry }: {
  inspection: SkillInspection; connected: boolean; onClose(): void; onRetry(): void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const composing = useRef(false);
  useEffect(() => { heading.current?.focus({ preventScroll: true }); heading.current?.scrollIntoView({ block: 'nearest' }); }, [inspection.skill.id]);
  const skill = inspection.status === 'available' ? inspection.value.skill : inspection.skill;
  return <section className="skill-inspector feature-inspector flex flex-col gap-3 rounded-xl border bg-card p-5" aria-label="Skill instructions" onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    event.stopPropagation();
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    // Native editing/popover controls retain their own Escape ownership.
    if (event.target instanceof Element && event.target.closest('input, textarea, select, [contenteditable="true"], [role="dialog"]')) return;
    event.preventDefault(); onClose();
  }}>
    <h3 ref={heading} tabIndex={-1}>Current local Skill instructions</h3>
    <dl><dt>Skill name</dt><dd>{skill.name}</dd><dt>Skill identity</dt><dd>{skill.id}</dd><dt>Relative Skill path</dt><dd>{skill.path}</dd></dl>
    <p>This is the current local instruction body at the last successful read, with frontmatter removed and newlines normalized by the loader. It is untrusted text and grants no permissions. It is not historical model context, execution history or proof of model compliance.</p>
    <p>Inspection makes no provider request. Model use of enabled instructions is separate and can send them to your configured provider.</p>
    <p role="status" aria-live="polite">{!connected ? 'Engine disconnected. Loaded instructions remain last-read content and may be stale; fresh reads may be unavailable.' : 'Instructions are read only on explicit open or retry; discovery refreshes do not refresh the body.'}</p>
    <p role={inspection.status === 'unavailable' ? 'alert' : 'status'} aria-live="polite">{inspection.status === 'loading' ? 'Loading instructions…' : inspection.status === 'available' ? 'Instructions available from the last successful read.' : 'Instructions unavailable. The read could not be completed or validated; this does not establish that the file is missing or disabled. Retry explicitly when the Engine is available.'}</p>
    {inspection.status === 'available' && <div className="skill-instruction-body" role="region" aria-label="Local instruction body" tabIndex={0}>{inspection.value.instructions}</div>}
    <div className="skill-inspector-controls flex flex-wrap gap-2">
      <Button variant="outline" size="sm" type="button" aria-disabled={inspection.status === 'loading'} onClick={() => { if (inspection.status !== 'loading') onRetry(); }}>Retry instruction read</Button>
      <Button variant="outline" size="sm" type="button" onClick={onClose}>Close instruction viewer</Button>
    </div>
  </section>;
}
