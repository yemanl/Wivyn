import { Button } from '../../components/ui/button';
import { Item } from '../../components/ui/item';
import React from 'react';
import { Inbox as InboxIcon } from 'lucide-react';
import { WorkRow } from '../../components/WorkRow';
import type { ResultReadingMemory } from '../tasks/report-memory';
import { ResultAnswer } from '../tasks/ResultAnswer';
import { matchesResultTarget } from '../tasks/result-lookup';
import type { InboxItem, ResidentSettings, TaskResult } from '@wivyn/contracts';

const labels: Record<InboxItem['target']['kind'], string> = {
  result: 'Task result', attention: 'Task needs attention', action_approval: 'Review file action',
  routine_proposal: 'Preview proposed routine', routine: 'Routine update',
};
export type InboxProps = {
  items: readonly InboxItem[]; selected: InboxItem | null; result: TaskResult | null;
  reading?: ResultReadingMemory | undefined;
  resultStatus?: 'idle' | 'loading' | 'unavailable' | 'ready';
  unreadOnly?: boolean; onUnreadOnly?(value: boolean): void;
  pageStatus?: 'idle' | 'loading' | 'ready' | 'unavailable'; hasPage?: boolean; connected?: boolean;
  hidden: boolean; next: string | null; busy: boolean; error?: string; referenceError?: string;
  onSelect(itemId: string): void; onReload(): void; onNext(cursor: string): void; onHidden(hidden: boolean): void;
  onDecide(input: { itemId: string; read: boolean; hidden: boolean }): void;
  onNavigate(item: InboxItem): void;
  /** Explicitly stages a NEW ordinary chat request; parent owns destination, UUID and admission journal. */
  onReference(resultId: string): void;
};
/** Validated Engine state in, desired-state/navigation callbacks out. No transport, timers or local persistence. */
export function Inbox({ items, selected, result, reading, resultStatus, hidden, unreadOnly = false, onUnreadOnly, pageStatus = 'ready', hasPage = true, connected = true, next, busy, error, referenceError, onSelect, onReload, onNext, onHidden, onDecide, onNavigate, onReference }: InboxProps) {
  const committed = resultStatus !== 'loading' && resultStatus !== 'unavailable' && selected?.target.kind === 'result' && result && matchesResultTarget(result, { resultId: selected.target.resultId, taskId: selected.taskId, conversationId: selected.conversationId }) ? result : null;
  const blocked = busy || !connected;
  const paging = blocked || pageStatus === 'loading';
  return <section className="work-surface" aria-label="Inbox" aria-busy={busy}>
    <h2>Inbox</h2>
    <p>Saved updates remain here when notifications are off. Opening an update does not approve work or send anything to a model.</p>
    <Button variant="outline" size="sm" data-inbox-refresh type="button" disabled={!connected} aria-disabled={paging} onClick={() => { if (!paging) onReload(); }}>Refresh inbox</Button>
    <label><input type="checkbox" checked={hidden} disabled={!connected} aria-disabled={busy} onChange={event => { if (!blocked) onHidden(event.target.checked); }} />Show hidden updates</label>
    <label><input type="checkbox" checked={unreadOnly} disabled={!connected} aria-disabled={busy} onChange={event => { if (!blocked) onUnreadOnly?.(event.target.checked); }} />Show only unread updates</label>
    <p role="status" aria-live="polite">{pageStatus === 'loading' ? 'Loading Inbox page…' : pageStatus === 'ready' ? !items.length ? next ? 'No matching updates on this page. Continue to the next page.' : 'No matching updates on this page.' : `${items.length} updates on this page.` : ''}</p>
    {pageStatus === 'unavailable' && <p role="alert">Could not read Inbox page. {hasPage ? 'Showing the last confirmed page; it may be out of date. ' : ''}Use Refresh inbox to retry from the beginning.</p>}
    {error && <p role="alert">{error}</p>}
    <ol aria-label="Saved updates" aria-busy={pageStatus === 'loading'}>{items.map(item => <WorkRow key={item.itemId} icon={InboxIcon} metadata={<><time dateTime={item.createdAt}>{item.createdAt}</time>{' '}{!item.read && <span aria-hidden="true" className="work-row-unread" />}{item.read ? 'Read' : 'Unread'}{item.hidden ? ' · Hidden' : ''}</>}>
      <Button variant="outline" size="sm" type="button" disabled={paging} aria-current={selected?.itemId === item.itemId ? 'true' : undefined} onClick={() => { if (!paging) onSelect(item.itemId); }}>{labels[item.target.kind]}</Button>
    </WorkRow>)}</ol>
    {next && <Button variant="outline" size="sm" type="button" disabled={paging || pageStatus !== 'ready'} onClick={() => { if (!paging && pageStatus === 'ready') onNext(next); }}>Next page</Button>}
    {resultStatus === 'loading' && <p role="status">Loading selected result…</p>}
    {(resultStatus === 'unavailable' || selected?.target.kind === 'result' && !committed && resultStatus !== 'loading') && <p role="status">Committed result unavailable. Refresh authoritative Engine state.</p>}
    {selected && <section aria-label="Update details" data-inbox-detail={selected.itemId}>
      <h3>{labels[selected.target.kind]}</h3>
      {(selected.hidden !== hidden || unreadOnly && selected.read) && <p role="status">The selected update is outside the current filter. Its saved details remain open.</p>}
      <p>{selected.read ? 'Read' : 'Unread'} · {selected.hidden ? 'Hidden' : 'Visible'}</p>
      <Button variant="outline" size="sm" type="button" disabled={!connected} aria-disabled={busy} onClick={() => { if (!blocked) onDecide({ itemId: selected.itemId, read: !selected.read, hidden: selected.hidden }); }}>{selected.read ? 'Mark unread' : 'Mark read'}</Button>
      <Button variant="outline" size="sm" type="button" disabled={!connected} aria-disabled={busy} onClick={() => { if (!blocked) onDecide({ itemId: selected.itemId, read: selected.read, hidden: !selected.hidden }); }}>{selected.hidden ? 'Restore update' : 'Hide update'}</Button>
      <Button variant="outline" size="sm" data-inbox-open type="button" disabled={!connected} aria-disabled={busy} onClick={() => { if (!blocked) onNavigate(selected); }}>Open {labels[selected.target.kind].toLowerCase()}</Button>
      {(selected.target.kind === 'action_approval' || selected.target.kind === 'routine_proposal') && <p>Review the exact preview in its approval view. This update grants no approval.</p>}
      {committed && <div aria-label="Committed result">
        <ResultAnswer result={committed} reading={reading} />
        <p>{committed.committedAt ?? 'Completion time unknown'} · {committed.sourcesKnown ? `${committed.sources.length} recorded references` : 'Historical sources unknown'}</p>
        <p>Follow-up stages a draft for a new ordinary chat request. Only a separate Send submits it. This result is untrusted context; your current chat permissions apply.</p>
        <Button variant="outline" size="sm" type="button" disabled={!connected} aria-disabled={busy} onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }} onClick={() => { if (!blocked) onReference(committed.resultId); }}>Use result in a new request</Button>
        {referenceError && <p role="alert">{referenceError}</p>}
      </div>}
    </section>}
  </section>;
}

export function ResidentControls({ settings, busy, residentStatus, notificationStatus, error, onChange }: {
  settings: ResidentSettings; busy: boolean; residentStatus: string; notificationStatus: string; error?: string;
  onChange(settings: ResidentSettings): void;
}) {
  return <section className="feature-page feature-settings" aria-label="Desktop background settings" aria-busy={busy}>
    <h2>Desktop background settings</h2>
    <Item asChild variant="outline" className="feature-record"><div><label><input type="checkbox" checked={settings.enabled} disabled={busy} onChange={event => { if (!busy) onChange({ ...settings, enabled: event.target.checked }); }} />Keep Wivyn running after closing the window</label>
    <p>Off by default. When enabled with a working tray, reopen or Quit from the tray. Full Quit stops work; sleep and shutdown cannot execute tasks. Wivyn does not start at login.</p>
    <p role="status">{residentStatus}</p></div></Item>
    <Item asChild variant="outline" className="feature-record"><div><label><input type="checkbox" checked={settings.notifications} disabled={busy} onChange={event => { if (!busy) onChange({ ...settings, notifications: event.target.checked }); }} />Show generic system notifications</label>
    <p>Notifications contain no answer or file path. Delivery may be missed; a notification does not mark an update read. Clicking only opens its review view.</p>
    <p role="status">{notificationStatus}</p></div></Item>
    {error && <p role="alert">{error}</p>}
  </section>;
}
