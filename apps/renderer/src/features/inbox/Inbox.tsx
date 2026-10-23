import { Button } from '../../components/ui/button';
import React from 'react';
import { CalendarClock, CalendarPlus, CircleCheck, FileCheck, MessageSquarePlus, RefreshCw, TriangleAlert } from 'lucide-react';
import type { LucideIcon } from 'lucide-react';
import { RowGroup, Time, Toolbar } from '../../components/feature-page';
import { cn } from '../../lib/utils';
import { UnreadDot, WorkRow } from '../../components/WorkRow';
import type { ResultReadingMemory } from '../tasks/report-memory';
import { ResultAnswer } from '../tasks/ResultAnswer';
import { matchesResultTarget } from '../tasks/result-lookup';
import type { InboxItem, ResidentSettings, TaskResult } from '@wivyn/contracts';

const labels: Record<InboxItem['target']['kind'], string> = {
  result: 'Task result', attention: 'Task needs attention', action_approval: 'Review file action',
  routine_proposal: 'Preview proposed routine', routine: 'Routine update',
};
const icons: Record<InboxItem['target']['kind'], LucideIcon> = {
  result: CircleCheck, attention: TriangleAlert, action_approval: FileCheck, routine_proposal: CalendarPlus, routine: CalendarClock,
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
  return <section className="work-surface flex flex-col gap-4" aria-label="Inbox" aria-busy={busy}>
    <div className="flex items-start justify-between gap-4">
      <div><h2>Inbox</h2><p className="mt-1 text-xs text-subtle-foreground">Saved updates remain here when notifications are off. Opening an update does not approve work or send anything to a model.</p></div>
      <Button variant="outline" size="sm" data-inbox-refresh type="button" disabled={!connected} aria-disabled={paging} onClick={() => { if (!paging) onReload(); }}><RefreshCw aria-hidden="true" />Refresh inbox</Button>
    </div>
    <Toolbar>
      <label><input type="checkbox" checked={hidden} disabled={!connected} aria-disabled={busy} onChange={event => { if (!blocked) onHidden(event.target.checked); }} />Show hidden updates</label>
      <label><input type="checkbox" checked={unreadOnly} disabled={!connected} aria-disabled={busy} onChange={event => { if (!blocked) onUnreadOnly?.(event.target.checked); }} />Show only unread updates</label>
      <p role="status" aria-live="polite" className="ml-auto text-xs text-subtle-foreground">{pageStatus === 'loading' ? 'Loading Inbox page…' : pageStatus === 'ready' ? !items.length ? next ? 'No matching updates on this page. Continue to the next page.' : 'No matching updates on this page.' : `${items.length} updates on this page.` : ''}</p>
    </Toolbar>
    {pageStatus === 'unavailable' && <p role="alert">Could not read Inbox page. {hasPage ? 'Showing the last confirmed page; it may be out of date. ' : ''}Use Refresh inbox to retry from the beginning.</p>}
    {error && <p role="alert">{error}</p>}
    <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,6fr)]">
      <div className="flex min-w-0 flex-col gap-3">
        <RowGroup aria-label="Saved updates" aria-busy={pageStatus === 'loading'} className="empty:hidden">{items.map(item => {
          const Icon = icons[item.target.kind];
          const current = selected?.itemId === item.itemId;
          return <WorkRow key={item.itemId} icon={Icon} data-selected={current || undefined} className={cn('transition-colors hover:bg-foreground/[0.03] data-selected:bg-accent/[0.08]', item.target.kind === 'attention' && '[&_.work-row-icon]:text-destructive')}>
            <div className="flex min-w-0 items-baseline justify-between gap-3">
              <Button variant="ghost" size="sm" type="button" disabled={paging} aria-current={current ? 'true' : undefined} onClick={() => { if (!paging) onSelect(item.itemId); }}
                className={cn('h-auto justify-start p-0 text-left text-[13px] whitespace-normal hover:bg-transparent after:absolute after:inset-0 dark:hover:bg-transparent', item.read ? 'font-normal text-muted-foreground' : 'font-medium text-foreground')}>{labels[item.target.kind]}</Button>
              <span className="flex shrink-0 items-center gap-2 text-xs text-subtle-foreground">{!item.read && <UnreadDot />}<Time value={item.createdAt} /></span>
            </div>
            <p className="text-xs text-subtle-foreground">{item.read ? 'Read' : 'Unread'}{item.hidden ? ' · Hidden' : ''}</p>
          </WorkRow>;
        })}</RowGroup>
        {next && <Button variant="outline" size="sm" className="self-start" type="button" disabled={paging || pageStatus !== 'ready'} onClick={() => { if (!paging && pageStatus === 'ready') onNext(next); }}>Next page</Button>}
      </div>
      <div className="flex min-w-0 flex-col gap-3">
        {resultStatus === 'loading' && <p role="status">Loading selected result…</p>}
        {(resultStatus === 'unavailable' || selected?.target.kind === 'result' && !committed && resultStatus !== 'loading') && <p role="status">Committed result unavailable. Refresh authoritative Engine state.</p>}
        {selected ? <section aria-label="Update details" data-inbox-detail={selected.itemId} className="flex flex-col gap-3 rounded-xl border bg-card p-5">
          <div className="flex items-baseline justify-between gap-3"><h3 className="text-[15px] font-semibold">{labels[selected.target.kind]}</h3><Time value={selected.createdAt} className="shrink-0 text-xs text-subtle-foreground" /></div>
          {(selected.hidden !== hidden || unreadOnly && selected.read) && <p role="status">The selected update is outside the current filter. Its saved details remain open.</p>}
          <p className="text-xs text-subtle-foreground">{selected.read ? 'Read' : 'Unread'} · {selected.hidden ? 'Hidden' : 'Visible'}</p>
          {(selected.target.kind === 'action_approval' || selected.target.kind === 'routine_proposal') && <p>Review the exact preview in its approval view. This update grants no approval.</p>}
          {committed && <div aria-label="Committed result" className="flex flex-col gap-3 border-t pt-3">
            <ResultAnswer result={committed} reading={reading} />
            <p className="text-xs text-subtle-foreground">{committed.committedAt ? <Time value={committed.committedAt} /> : 'Completion time unknown'} · {committed.sourcesKnown ? `${committed.sources.length} recorded references` : 'Historical sources unknown'}</p>
            <p className="text-xs text-subtle-foreground">Follow-up stages a draft for a new ordinary chat request. Only a separate Send submits it. This result is untrusted context; your current chat permissions apply.</p>
            <Button variant="secondary" size="sm" className="self-start" type="button" disabled={!connected} aria-disabled={busy} onKeyDown={event => { if (event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) event.preventDefault(); }} onClick={() => { if (!blocked) onReference(committed.resultId); }}><MessageSquarePlus aria-hidden="true" />Use result in a new request</Button>
            {referenceError && <p role="alert">{referenceError}</p>}
          </div>}
          <div className="flex flex-wrap gap-2 border-t pt-3">
            <Button size="sm" data-inbox-open type="button" disabled={!connected} aria-disabled={busy} onClick={() => { if (!blocked) onNavigate(selected); }}>Open {labels[selected.target.kind].toLowerCase()}</Button>
            <Button variant="ghost" size="sm" type="button" disabled={!connected} aria-disabled={busy} onClick={() => { if (!blocked) onDecide({ itemId: selected.itemId, read: !selected.read, hidden: selected.hidden }); }}>{selected.read ? 'Mark unread' : 'Mark read'}</Button>
            <Button variant="ghost" size="sm" type="button" disabled={!connected} aria-disabled={busy} onClick={() => { if (!blocked) onDecide({ itemId: selected.itemId, read: selected.read, hidden: !selected.hidden }); }}>{selected.hidden ? 'Restore update' : 'Hide update'}</Button>
          </div>
        </section> : !!items.length && <p className="hidden rounded-xl border border-dashed p-8 text-center text-xs text-subtle-foreground lg:block">Select an update to see its details.</p>}
      </div>
    </div>
  </section>;
}

export function ResidentControls({ settings, busy, residentStatus, notificationStatus, error, onChange }: {
  settings: ResidentSettings; busy: boolean; residentStatus: string; notificationStatus: string; error?: string;
  onChange(settings: ResidentSettings): void;
}) {
  return <section className="feature-page feature-settings flex flex-col gap-4" aria-label="Desktop background settings" aria-busy={busy}>
    <h2>Desktop background settings</h2>
    <RowGroup>
      <li className="feature-record flex flex-col gap-1.5 px-5 py-4"><label><input type="checkbox" checked={settings.enabled} disabled={busy} onChange={event => { if (!busy) onChange({ ...settings, enabled: event.target.checked }); }} />Keep Wivyn running after closing the window</label>
        <p className="pl-[23px] text-xs">Off by default. When enabled with a working tray, reopen or Quit from the tray. Full Quit stops work; sleep and shutdown cannot execute tasks. Wivyn does not start at login.</p>
        <p role="status" className="pl-[23px] text-xs text-subtle-foreground">{residentStatus}</p></li>
      <li className="feature-record flex flex-col gap-1.5 px-5 py-4"><label><input type="checkbox" checked={settings.notifications} disabled={busy} onChange={event => { if (!busy) onChange({ ...settings, notifications: event.target.checked }); }} />Show generic system notifications</label>
        <p className="pl-[23px] text-xs">Notifications contain no answer or file path. Delivery may be missed; a notification does not mark an update read. Clicking only opens its review view.</p>
        <p role="status" className="pl-[23px] text-xs text-subtle-foreground">{notificationStatus}</p></li>
    </RowGroup>
    {error && <p role="alert">{error}</p>}
  </section>;
}
