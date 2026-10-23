import { Item } from '../components/ui/item';
import { Button } from '../components/ui/button';
import * as React from 'react';
import { useEffect, useRef } from 'react';
import type { Inspection } from './source-inspection';

export function SourceInspector({ inspection, connected, onClose, onRetry }: {
  inspection: Inspection; connected: boolean; onClose: () => void; onRetry: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  const canRetry = inspection.sources.some(source => source.result.status === 'unavailable') && !inspection.sources.some(source => source.result.status === 'loading');
  useEffect(() => { heading.current?.focus(); }, [inspection.key]);
  return <section className="memory-source-inspector feature-inspector flex flex-col gap-3 rounded-xl border bg-card p-5" aria-label="Automatic memory sources">
    <h3 ref={heading} tabIndex={-1}>Saved automatic sources</h3>
    <dl><dt>Memory UUID</dt><dd>{inspection.id}</dd><dt>Revision</dt><dd>{inspection.revision}</dd><dt>Authority</dt><dd>{inspection.authority === 'user' ? 'User-maintained · automatic origin' : 'Automatic learning'}</dd></dl>
    <p className="memory-help">These are saved source messages, not reconstructed extraction quotes or proof that the current memory text is correct. Evidence hashes are recorded attribution; they are not verified here.</p>
    <p className="memory-help" role="status" aria-live="polite">{connected ? 'Read on explicit inspection only; saved excerpts do not refresh automatically.' : 'Engine disconnected. Loaded excerpts remain readable from the last successful read and may be stale; new reads may be unavailable.'}</p>
    {inspection.sources.map(source => <Item asChild variant="outline" className="feature-record flex-col items-stretch gap-2 rounded-lg p-4" key={JSON.stringify(source.attribution)}><section className="memory-source" aria-label={source.roles.join(' / ')}>
      <h4>{source.roles.join(' / ')}</h4>
      <dl><dt>Conversation</dt><dd>{source.attribution.conversationId}</dd><dt>Request</dt><dd>{source.attribution.requestId}</dd><dt>Evidence hash</dt><dd>{source.attribution.evidenceHash}</dd></dl>
      <p role="status" aria-live="polite">{source.result.status === 'loading' ? 'Loading saved source message…' : source.result.status === 'available' ? 'Saved user message available.' : `Source unavailable. ${source.result.message}`}</p>
      {source.result.status === 'available' && <div className="memory-source-message memory-text" role="region" aria-label={`Saved user message: ${source.roles.join(' / ')}`} tabIndex={0}>{source.result.message}</div>}
    </section></Item>)}
    <div className="memory-actions flex flex-wrap gap-2">
      <Button variant="outline" size="sm" type="button" aria-disabled={!canRetry} onClick={() => { if (canRetry) onRetry(); }}>Retry unavailable sources</Button>
      <Button variant="outline" size="sm" type="button" onClick={onClose}>Close source inspector</Button>
    </div>
  </section>;
}
