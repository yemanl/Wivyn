import { Button } from '../components/ui/button';
import { ConfirmationAction } from '../components/ai-elements/confirmation';
import type { AutomaticMemoryPort } from '@wivyn/contracts';
import * as React from 'react';
import { useEffect, useId, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import type { MemoryCategory, MemoryWritePort } from './client-types';
import { categories, MemoryModel } from './view-model';
import { SourceInspection, inspectionKey } from './source-inspection';
import type { SourceRead } from './source-inspection';
import { SourceInspector } from './SourceInspector';
import { WorkRow } from '../components/WorkRow';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { NativeSelect } from '../components/ui/native-select';
import { Switch } from '../components/ui/switch';
import { OwnerConfirmation } from '../components/OwnerConfirmation';

export type MemoryManagerProps = {
  client: MemoryWritePort;
  readSource?: SourceRead;
  connected?: boolean;
  automaticMemory?: AutomaticMemoryPort;
  /** Integrator must bind this UUID to a registered user conversation. Omit if unverified. */
  selectedConversationId?: string;
  onBack: () => void;
  onLockedChange?: (locked: boolean) => void;
};

/** Keep client/attribution stable for this mounted instance; remount deliberately to switch them. */
export function MemoryManager({ client, automaticMemory, selectedConversationId, onBack, onLockedChange, readSource, connected = true }: MemoryManagerProps) {
  const [model] = useState(() => new MemoryModel(client, () => crypto.randomUUID(), selectedConversationId));
  useEffect(() => { void model.reload(); }, [model]);
  return <MemoryPanel {...(readSource ? { readSource } : {})} connected={connected} {...(automaticMemory ? { automaticMemory } : {})} model={model} onBack={onBack} {...(onLockedChange ? { onLockedChange } : {})} />;
}

// Exported for standalone rendering tests; production consumers use MemoryManager.
export function MemoryPanel({ model, onBack, onLockedChange, automaticMemory, readSource, connected = true }: { readSource?: SourceRead; connected?: boolean; automaticMemory?: AutomaticMemoryPort; model: MemoryModel; onBack: () => void; onLockedChange?: (locked: boolean) => void }) {
  const state = useSyncExternalStore(model.subscribe, model.getSnapshot, model.getSnapshot);
  const newButton = useRef<HTMLButtonElement>(null);
  const memoryHeading = useRef<HTMLHeadingElement>(null);
  const composing = useRef(false);
  const [inspector] = useState(() => new SourceInspection(readSource ?? (() => Promise.reject()), () => model.getSnapshot().records));
  const inspection = useSyncExternalStore(inspector.subscribe, inspector.getSnapshot, inspector.getSnapshot);
  // Hide obsolete text during render as well as fencing replies and clearing state before paint.
  const visibleInspection = inspection && state.records.some(record => inspectionKey(record) === inspection.key) ? inspection : null;
  useLayoutEffect(() => { inspector.retain(); }, [inspector, state.records]);
  useLayoutEffect(() => () => inspector.close(), [inspector]);
  const inspectorRegion = useRef<HTMLDivElement>(null);
  const inspectionLauncher = useRef<HTMLButtonElement | null>(null);
  const hadInspection = useRef(false);
  useLayoutEffect(() => {
    if (hadInspection.current && !visibleInspection && (document.activeElement === document.body || inspectorRegion.current?.contains(document.activeElement))) {
      const target = inspectionLauncher.current;
      (target?.isConnected && !target.disabled ? target : memoryHeading.current)?.focus({ preventScroll: true });
    }
    hadInspection.current = !!visibleInspection;
  }, [visibleInspection]);
  const closeInspection = () => {
    inspector.close();
    const target = inspectionLauncher.current;
    (target?.isConnected && !target.disabled ? target : memoryHeading.current)?.focus({ preventScroll: true });
  };
  const id = useId();
  const panel = useRef<HTMLElement>(null);
  const textInput = useRef<HTMLTextAreaElement>(null);
  const cancelDelete = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef<HTMLElement | null>(null);
  const active = !!(state.editor || state.deleting);
  const wasActive = useRef(false);
  useEffect(() => {
    const opener = document.activeElement;
    newButton.current?.focus();
    return () => { if (opener instanceof HTMLElement && opener.isConnected) opener.focus(); };
  }, []);
  useEffect(() => {
    if (active && (!wasActive.current || !panel.current?.contains(document.activeElement))) (state.editor ? textInput.current : cancelDelete.current)?.focus();
    if (!active && wasActive.current) {
      if (returnFocus.current?.isConnected) returnFocus.current.focus();
      else newButton.current?.focus();
    }
    wasActive.current = active;
  }, [active, state.editor]);
  const rememberFocus = () => { returnFocus.current = document.activeElement instanceof HTMLElement ? document.activeElement : null; };
  const locked = state.busy || !!state.pending;
  useEffect(() => { onLockedChange?.(locked); }, [locked, onLockedChange]);
  const filters = state.filters;
  const fieldId = (name: string) => `${id}-${name}`;
  const categoryOptions = Object.entries(categories).map(([value, label]) => <option key={value} value={value}>{label}</option>);
  return <section className="memory-manager feature-page" aria-labelledby={fieldId('heading')} ref={panel} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
    if (event.key !== 'Escape') return;
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.stopPropagation();
    event.preventDefault();
    if (active) model.cancel(); else if (visibleInspection) closeInspection(); else if (!locked) onBack();
  }}>
    <header className="memory-toolbar"><h2 ref={memoryHeading} tabIndex={-1} id={fieldId('heading')}>Memories</h2>
      <Button variant="outline" size="sm" type="button" onClick={onBack} disabled={locked}>Back</Button>
      <Button size="sm" type="button" ref={newButton} disabled={active || state.busy} onClick={() => { rememberFocus(); model.create(); }}>New memory</Button>
    </header>
    <div className="memory-scroll">
      {automaticMemory && <AutomaticMemoryControl client={automaticMemory} />}
      <p className="memory-help">Wivyn can analyze completed conversations automatically using the configured model service. This may result in an additional provider request. Retrieved memories may also be sent to your configured model provider.</p>
      <p className="memory-help">Drafts and unconfirmed requests stay in this panel only; closing it or quitting can lose them.</p>
      <form className="memory-filters" aria-label="Search memories" onSubmit={event => { event.preventDefault(); void model.reload(); }}>
        <fieldset disabled={state.loading || state.busy}>
          <legend>Search and filter</legend>
          <label htmlFor={fieldId('query')}>Search text</label><Input id={fieldId('query')} type="search" value={filters.query} onChange={event => model.setFilters({ ...filters, query: event.target.value })} />
          <label htmlFor={fieldId('filter-category')}>Category filter</label><NativeSelect id={fieldId('filter-category')} value={filters.category} onChange={event => model.setFilters({ ...filters, category: event.target.value as MemoryCategory | '' })}><option value="">All categories</option>{categoryOptions}</NativeSelect>
          <label htmlFor={fieldId('filter-scope')}>Scope filter</label><NativeSelect id={fieldId('filter-scope')} value={filters.scopeKind} onChange={event => model.setFilters({ ...filters, scopeKind: event.target.value as typeof filters.scopeKind })}><option value="all">All scopes</option><option value="global">Global</option><option value="project">Project</option></NativeSelect>
          {filters.scopeKind === 'project' && <><label htmlFor={fieldId('filter-project')}>Project label filter</label><Input id={fieldId('filter-project')} value={filters.projectKey} onChange={event => model.setFilters({ ...filters, projectKey: event.target.value })} required /></>}
          <Button variant="outline" size="sm" type="submit">Search / reload</Button>
        </fieldset>
      </form>
      <p role="status" aria-live="polite">{state.loading ? 'Loading memories…' : state.status}</p>
      <p role="alert">{state.error}</p>
      {state.pending && <div><p>Write unconfirmed. The original request and draft are retained; check its status before leaving.</p><div className="memory-actions"><Button variant="outline" size="sm" type="button" disabled={state.busy} onClick={() => void model.reconcile()}>Check write status</Button><Button variant="outline" size="sm" type="button" disabled={state.busy} onClick={() => void model.retry()}>Retry same request</Button></div></div>}
      {state.conflict && <div className="memory-conflict"><p>Your draft is below. Current record: {state.records.find(record => record.id === (state.editor?.id ?? state.deleting?.id))?.text ?? 'No longer active'}</p><Button variant="outline" size="sm" type="button" onClick={() => model.loadLatest()}>Discard draft and load latest</Button></div>}
      {state.editor && <form className="memory-editor" aria-label={state.editor.base ? 'Edit memory' : 'Create memory'} onSubmit={event => { event.preventDefault(); void model.save(); }}>
        <fieldset disabled={locked}><legend>{state.editor.base ? 'Edit memory' : 'Create memory'}</legend>
          <label htmlFor={fieldId('text')}>Memory text</label><Textarea ref={textInput} id={fieldId('text')} rows={4} value={state.editor.fields.text} onChange={event => model.change({ ...state.editor!.fields, text: event.target.value })} aria-describedby={fieldId('text-help')} required />
          <small id={fieldId('text-help')}>1–1,200 Unicode characters. Stored as reference text.</small>
          <label htmlFor={fieldId('category')}>Category</label><NativeSelect id={fieldId('category')} value={state.editor.fields.category} onChange={event => model.change({ ...state.editor!.fields, category: event.target.value as MemoryCategory })}>{categoryOptions}</NativeSelect>
          <label htmlFor={fieldId('scope')}>Scope</label><NativeSelect id={fieldId('scope')} value={state.editor.fields.scopeKind} onChange={event => model.change({ ...state.editor!.fields, scopeKind: event.target.value as 'global' | 'project' })}><option value="global">Global</option><option value="project">Project</option></NativeSelect>
          {state.editor.fields.scopeKind === 'project' && <><label htmlFor={fieldId('project')}>Project label</label><Input id={fieldId('project')} value={state.editor.fields.projectKey} onChange={event => model.change({ ...state.editor!.fields, projectKey: event.target.value })} required /></>}
          <small>Project labels organize memories; they do not authorize access to a workspace directory.</small>
          <div className="memory-actions"><Button size="sm" type="submit" disabled={state.conflict}>Save memory</Button><Button variant="outline" size="sm" type="button" onClick={() => model.cancel()}>Cancel</Button></div>
        </fieldset>
      </form>}
      {state.deleting && <OwnerConfirmation approvalId={state.deleting.id} source="Local memory" tone="risk" className="memory-delete" role="group" aria-labelledby={fieldId('delete-heading')}>
        <h3 id={fieldId('delete-heading')}>Delete this memory?</h3><p className="memory-text">{state.deleting.text}</p>
        <ul className="confirmation-effects"><li data-effect="−"><p>Removes it from active memory and recall. This does not securely erase previous conversation transcripts, raw history, SQLite history, or backups.</p></li></ul>
        <div className="memory-actions confirmation-answers"><ConfirmationAction variant="outline" ref={cancelDelete} type="button" disabled={locked} onClick={() => model.cancel()}>Cancel deletion</ConfirmationAction><ConfirmationAction variant="destructive" type="button" disabled={locked || state.conflict} onClick={() => void model.confirmDelete()}>Confirm deletion</ConfirmationAction></div>
      </OwnerConfirmation>}
      <div id={fieldId('sources')} ref={inspectorRegion}>{visibleInspection && <SourceInspector inspection={visibleInspection} connected={connected} onClose={closeInspection} onRetry={() => { void inspector.retry(); }} />}</div>
      <div aria-busy={state.loading} aria-label="Active memories">
        {!state.loading && !state.records.length && <p>No memories to show. Create a memory or adjust your filters and reload.</p>}
        <ul className="memory-list">{state.records.map(record => <WorkRow key={record.id} data-authority={record.authority} className="feature-record">
          <p className="memory-text">{record.text}</p>
          <dl><dt>Category</dt><dd>{categories[record.category]}</dd><dt>Scope</dt><dd>{record.scope.kind === 'global' ? 'Global' : `Project: ${record.scope.projectKey}`}</dd><dt>Source</dt><dd>{record.source.kind === 'auto' ? 'Automatic' : 'Manual'}{record.source.conversationId ? ` · Conversation ${record.source.conversationId}` : ' · No conversation attached'}{record.source.kind === 'auto' && <> · Request {record.source.requestId} · Evidence {record.source.evidenceHash}</>}</dd><dt>Maintained by</dt><dd>{record.authority === 'automatic' ? 'Automatic learning' : 'User'}</dd><dt>Created</dt><dd><time dateTime={record.createdAt}>{record.createdAt}</time></dd><dt>Updated</dt><dd><time dateTime={record.updatedAt}>{record.updatedAt}</time> · Revision {record.revision}</dd></dl>
          <div className="memory-actions">{readSource && record.source.kind === 'auto' && <Button variant="outline" size="sm" type="button" aria-label={`Inspect automatic sources: ${record.text} · Memory ${record.id}`} aria-expanded={visibleInspection?.id === record.id} aria-controls={fieldId('sources')} disabled={active || locked} onClick={event => { inspectionLauncher.current = event.currentTarget; inspector.open(record); if (visibleInspection?.key === inspectionKey(record)) inspectorRegion.current?.querySelector<HTMLElement>('h3')?.focus(); }}>Inspect automatic sources</Button>}<Button variant="outline" size="sm" type="button" aria-label={`Edit memory: ${record.text}`} disabled={active || state.busy} onClick={() => { rememberFocus(); model.edit(record); }}>Edit</Button><Button variant="outline" size="sm" type="button" aria-label={`Delete memory: ${record.text}`} disabled={active || state.busy} onClick={() => { rememberFocus(); model.requestDelete(record); }}>Delete</Button></div>
        </WorkRow>)}</ul>
      </div>
    </div>
  </section>;
}

function AutomaticMemoryControl({ client }: { client: AutomaticMemoryPort }) {
  const [status, setStatus] = useState<Awaited<ReturnType<AutomaticMemoryPort['status']>> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => { let mounted = true; void client.status().then(value => { if (mounted) setStatus(value); }, () => { if (mounted) setError('Automatic memory status unavailable.'); }); return () => { mounted = false; }; }, [client]);
  async function toggle() {
    if (!status || busy) return;
    setBusy(true); setError('');
    try { setStatus(await client.setEnabled(!status.enabled)); }
    catch { setError('Change unconfirmed. Reload status before trying again.'); setStatus(null); }
    finally { setBusy(false); }
  }
  return <div className="memory-help">
    <label className="feature-toggle"><Switch aria-label="Automatic Memory" checked={status?.enabled ?? false} disabled={busy || !status || (!status.enabled && status.blocked)} onCheckedChange={() => void toggle()} /><span>Automatic Memory: {status ? status.enabled ? 'ON' : 'OFF' : 'Unavailable'}</span></label>
    {status && !status.available && <span> Model service unavailable; manual memories remain available.</span>}
    {status?.blocked && <span> Automatic learning blocked by deletion-policy capacity.</span>}
    <p role="alert">{error}</p>
    <small>Turning learning off prevents new extraction calls and writes. A provider request already sent cannot be undone.</small>
  </div>;
}
