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
import { BackButton, PageHeader, RowGroup, Time } from '../components/feature-page';
import { Plus } from 'lucide-react';
import { Input } from '../components/ui/input';
import { Textarea } from '../components/ui/textarea';
import { NativeSelect } from '../components/ui/native-select';
import { Switch } from '../components/ui/switch';
import { OwnerConfirmation, confirmationAnswers } from '../components/OwnerConfirmation';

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
  return <section className="memory-manager feature-page mx-auto flex w-full max-w-[880px] flex-col px-8 pb-16" aria-labelledby={fieldId('heading')} ref={panel} onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
    if (event.key !== 'Escape') return;
    if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) return;
    event.stopPropagation();
    event.preventDefault();
    if (active) model.cancel(); else if (visibleInspection) closeInspection(); else if (!locked) onBack();
  }}>
    <PageHeader className="memory-toolbar" back={<BackButton onClick={onBack} disabled={locked}>Back</BackButton>}
      title={<h2 ref={memoryHeading} tabIndex={-1} id={fieldId('heading')} className="text-xl font-semibold tracking-tight outline-none">Memories</h2>}
      description="What Wivyn keeps about you and your projects. Memories you write are marked in ivory; ones Wivyn learned are pale violet."
      actions={<Button size="sm" type="button" ref={newButton} disabled={active || state.busy} onClick={() => { rememberFocus(); model.create(); }}><Plus aria-hidden="true" />New memory</Button>} />
    <div className="memory-scroll flex flex-col gap-4">
      {automaticMemory && <AutomaticMemoryControl client={automaticMemory} />}
      <p className="memory-help text-xs text-subtle-foreground">Wivyn can analyze completed conversations automatically using the configured model service. This may result in an additional provider request. Retrieved memories may also be sent to your configured model provider.</p>
      <p className="memory-help -mt-2 text-xs text-subtle-foreground">Drafts and unconfirmed requests stay in this panel only; closing it or quitting can lose them.</p>
      <form className="memory-filters" aria-label="Search memories" onSubmit={event => { event.preventDefault(); void model.reload(); }}>
        <fieldset disabled={state.loading || state.busy} className="flex flex-wrap items-center gap-2 border-0 bg-transparent p-0">
          <legend className="sr-only">Search and filter</legend>
          <label htmlFor={fieldId('query')} className="sr-only">Search text</label><Input id={fieldId('query')} className="h-8 min-w-48 flex-1" placeholder="Search memories" type="search" value={filters.query} onChange={event => model.setFilters({ ...filters, query: event.target.value })} />
          <label htmlFor={fieldId('filter-category')} className="sr-only">Category filter</label><NativeSelect size="sm" id={fieldId('filter-category')} value={filters.category} onChange={event => model.setFilters({ ...filters, category: event.target.value as MemoryCategory | '' })}><option value="">All categories</option>{categoryOptions}</NativeSelect>
          <label htmlFor={fieldId('filter-scope')} className="sr-only">Scope filter</label><NativeSelect size="sm" id={fieldId('filter-scope')} value={filters.scopeKind} onChange={event => model.setFilters({ ...filters, scopeKind: event.target.value as typeof filters.scopeKind })}><option value="all">All scopes</option><option value="global">Global</option><option value="project">Project</option></NativeSelect>
          {filters.scopeKind === 'project' && <><label htmlFor={fieldId('filter-project')} className="sr-only">Project label filter</label><Input id={fieldId('filter-project')} className="h-8 w-40" placeholder="Project label" value={filters.projectKey} onChange={event => model.setFilters({ ...filters, projectKey: event.target.value })} required /></>}
          <Button variant="secondary" size="sm" type="submit">Search / reload</Button>
        </fieldset>
      </form>
      <p role="status" aria-live="polite" className="text-xs text-subtle-foreground">{state.loading ? 'Loading memories…' : state.status}</p>
      <p role="alert">{state.error}</p>
      {state.pending && <div><p>Write unconfirmed. The original request and draft are retained; check its status before leaving.</p><div className="memory-actions"><Button variant="outline" size="sm" type="button" disabled={state.busy} onClick={() => void model.reconcile()}>Check write status</Button><Button variant="outline" size="sm" type="button" disabled={state.busy} onClick={() => void model.retry()}>Retry same request</Button></div></div>}
      {state.conflict && <div className="memory-conflict flex flex-col gap-2 rounded-xl border border-destructive/40 p-4"><p>Your draft is below. Current record: {state.records.find(record => record.id === (state.editor?.id ?? state.deleting?.id))?.text ?? 'No longer active'}</p><Button variant="outline" size="sm" type="button" onClick={() => model.loadLatest()}>Discard draft and load latest</Button></div>}
      {state.editor && <form className="memory-editor [&_fieldset]:rounded-xl" aria-label={state.editor.base ? 'Edit memory' : 'Create memory'} onSubmit={event => { event.preventDefault(); void model.save(); }}>
        <fieldset disabled={locked}><legend>{state.editor.base ? 'Edit memory' : 'Create memory'}</legend>
          <label htmlFor={fieldId('text')}>Memory text</label><Textarea ref={textInput} id={fieldId('text')} rows={4} value={state.editor.fields.text} onChange={event => model.change({ ...state.editor!.fields, text: event.target.value })} aria-describedby={fieldId('text-help')} required />
          <small id={fieldId('text-help')}>1–1,200 Unicode characters. Stored as reference text.</small>
          <label htmlFor={fieldId('category')}>Category</label><NativeSelect id={fieldId('category')} value={state.editor.fields.category} onChange={event => model.change({ ...state.editor!.fields, category: event.target.value as MemoryCategory })}>{categoryOptions}</NativeSelect>
          <label htmlFor={fieldId('scope')}>Scope</label><NativeSelect id={fieldId('scope')} value={state.editor.fields.scopeKind} onChange={event => model.change({ ...state.editor!.fields, scopeKind: event.target.value as 'global' | 'project' })}><option value="global">Global</option><option value="project">Project</option></NativeSelect>
          {state.editor.fields.scopeKind === 'project' && <><label htmlFor={fieldId('project')}>Project label</label><Input id={fieldId('project')} value={state.editor.fields.projectKey} onChange={event => model.change({ ...state.editor!.fields, projectKey: event.target.value })} required /></>}
          <small>Project labels organize memories; they do not authorize access to a workspace directory.</small>
          <div className="memory-actions mt-2 flex gap-2"><Button size="sm" type="submit" disabled={state.conflict}>Save memory</Button><Button variant="outline" size="sm" type="button" onClick={() => model.cancel()}>Cancel</Button></div>
        </fieldset>
      </form>}
      {state.deleting && <OwnerConfirmation approvalId={state.deleting.id} source="Local memory" tone="risk" className="memory-delete" role="group" aria-labelledby={fieldId('delete-heading')}>
        <h3 id={fieldId('delete-heading')}>Delete this memory?</h3><p className="memory-text">{state.deleting.text}</p>
        <ul className="confirmation-effects"><li data-effect="−"><p>Removes it from active memory and recall. This does not securely erase previous conversation transcripts, raw history, SQLite history, or backups.</p></li></ul>
        <div className={confirmationAnswers}><ConfirmationAction variant="outline" ref={cancelDelete} type="button" disabled={locked} onClick={() => model.cancel()}>Cancel deletion</ConfirmationAction><ConfirmationAction variant="destructive" type="button" disabled={locked || state.conflict} onClick={() => void model.confirmDelete()}>Confirm deletion</ConfirmationAction></div>
      </OwnerConfirmation>}
      <div id={fieldId('sources')} ref={inspectorRegion}>{visibleInspection && <SourceInspector inspection={visibleInspection} connected={connected} onClose={closeInspection} onRetry={() => { void inspector.retry(); }} />}</div>
      <div aria-busy={state.loading} aria-label="Active memories">
        {!state.loading && !state.records.length && <p className="rounded-xl border border-dashed p-8 text-center text-xs text-subtle-foreground">No memories to show. Create a memory or adjust your filters and reload.</p>}
        <RowGroup className="memory-list empty:hidden">{state.records.map(record => <WorkRow key={record.id} data-authority={record.authority} className="feature-record group/memory py-4">
          <p className="memory-text text-[15px] leading-relaxed whitespace-pre-wrap text-accent group-data-[authority=user]/memory:text-primary">{record.text}</p>
          <dl className="mt-1 grid-cols-[auto_minmax(0,1fr)_auto_minmax(0,1fr)] gap-x-3 [&>dd:nth-of-type(3)]:col-span-3 [&>dd:nth-of-type(3)]:break-all [&_dd]:text-subtle-foreground [&_dt]:text-disabled-foreground"><dt>Category</dt><dd>{categories[record.category]}</dd><dt>Scope</dt><dd>{record.scope.kind === 'global' ? 'Global' : `Project: ${record.scope.projectKey}`}</dd><dt>Source</dt><dd>{record.source.kind === 'auto' ? 'Automatic' : 'Manual'}{record.source.conversationId ? ` · Conversation ${record.source.conversationId}` : ' · No conversation attached'}{record.source.kind === 'auto' && <> · Request {record.source.requestId} · Evidence {record.source.evidenceHash}</>}</dd><dt>Maintained by</dt><dd>{record.authority === 'automatic' ? 'Automatic learning' : 'User'}</dd><dt>Created</dt><dd><Time value={record.createdAt} /></dd><dt>Updated</dt><dd><Time value={record.updatedAt} /> · Revision {record.revision}</dd></dl>
          <div className="memory-actions mt-1 -ml-2 flex flex-wrap gap-1">{readSource && record.source.kind === 'auto' && <Button variant="ghost" size="sm" type="button" aria-label={`Inspect automatic sources: ${record.text} · Memory ${record.id}`} aria-expanded={visibleInspection?.id === record.id} aria-controls={fieldId('sources')} disabled={active || locked} onClick={event => { inspectionLauncher.current = event.currentTarget; inspector.open(record); if (visibleInspection?.key === inspectionKey(record)) inspectorRegion.current?.querySelector<HTMLElement>('h3')?.focus(); }}>Inspect automatic sources</Button>}<Button variant="ghost" size="sm" type="button" aria-label={`Edit memory: ${record.text}`} disabled={active || state.busy} onClick={() => { rememberFocus(); model.edit(record); }}>Edit</Button><Button variant="ghost" size="sm" className="text-destructive hover:text-destructive" type="button" aria-label={`Delete memory: ${record.text}`} disabled={active || state.busy} onClick={() => { rememberFocus(); model.requestDelete(record); }}>Delete</Button></div>
        </WorkRow>)}</RowGroup>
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
  return <div className="memory-help flex flex-col gap-1 rounded-xl border bg-card px-5 py-4 [&>span]:text-xs [&>span]:text-subtle-foreground">
    <label className="feature-toggle flex items-center gap-3 text-sm font-medium"><Switch aria-label="Automatic Memory" checked={status?.enabled ?? false} disabled={busy || !status || (!status.enabled && status.blocked)} onCheckedChange={() => void toggle()} /><span>Automatic Memory: {status ? status.enabled ? 'ON' : 'OFF' : 'Unavailable'}</span></label>
    {status && !status.available && <span> Model service unavailable; manual memories remain available.</span>}
    {status?.blocked && <span> Automatic learning blocked by deletion-policy capacity.</span>}
    <p role="alert">{error}</p>
    <small className="text-xs text-subtle-foreground">Turning learning off prevents new extraction calls and writes. A provider request already sent cannot be undone.</small>
  </div>;
}
