import { ChevronDown, ChevronUp, Search, X } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { Textarea } from '../../components/ui/textarea';
import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ResultReadingMemory } from './report-memory';
import type { ReactNode } from 'react';
import type { TaskResult } from '@wivyn/contracts';
import { findResult, RESULT_QUERY_LIMIT } from './result-find';

/** Keyed lifetime resets before a replacement result can be committed to the DOM. */
export function ResultAnswer({ result, reading }: { result: TaskResult; reading?: ResultReadingMemory | undefined }) {
  return <SearchableAnswer key={result.resultId} result={result} reading={reading} />;
}
function SearchableAnswer({ result, reading }: { result: TaskResult; reading?: ResultReadingMemory | undefined }) {
  const id = useId();
  const launcher = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLElement>(null);
  const composing = useRef(false);
  const [saved] = useState(() => reading?.current?.resultId === result.resultId ? reading.current : null);
  const [open, setOpen] = useState(saved?.open ?? false);
  const [query, setQuery] = useState(saved?.query ?? '');
  const [selection, setSelection] = useState({ index: saved?.occurrence ?? 0, navigation: 0 });
  const firstFocus = useRef(true);
  const firstSearch = useRef(true);
  const matches = useMemo(() => findResult(result, query), [result.answer, query]);
  const index = Math.min(selection.index, Math.max(0, matches.length - 1));
  function close() {
    setOpen(false); setQuery(''); setSelection({ index: 0, navigation: 0 });
    composing.current = false;
    launcher.current?.focus({ preventScroll: true });
  }
  function navigate(direction: number) {
    if (matches.length) setSelection(value => ({ index: (index + direction + matches.length) % matches.length, navigation: value.navigation + 1 }));
  }
  // Reopening a saved source restores reading, never an old focus request.
  useLayoutEffect(() => { if (firstFocus.current) { firstFocus.current = false; return; } if (open) input.current?.focus({ preventScroll: true }); }, [open]);
  useLayoutEffect(() => { if (saved && viewport.current) { viewport.current.scrollTop = saved.top; viewport.current.scrollLeft = saved.left; } }, []);
  // Only explicit Find actions move the inner viewport. Polls and identical DTOs
  // never scroll/focus; scrollIntoView would move unrelated ancestor panels.
  useLayoutEffect(() => {
    if (firstSearch.current) { firstSearch.current = false; return; }
    const element = viewport.current, mark = active.current;
    if (!open || !query || !element || !mark) return;
    const view = element.getBoundingClientRect(), target = mark.getBoundingClientRect();
    if (target.top < view.top || target.bottom > view.bottom) {
      element.scrollTop += target.top - view.top - Math.max(0, (element.clientHeight - target.height) / 2);
    }
  }, [query, selection.navigation]);
  function rememberReading() {
    if (reading) reading.current = { resultId: result.resultId, open, query, occurrence: index, top: viewport.current?.scrollTop ?? 0, left: viewport.current?.scrollLeft ?? 0 };
  }
  useLayoutEffect(rememberReading, [open, query, index, selection.navigation]);
  const text: ReactNode[] = [];
  let offset = 0;
  matches.forEach((match, occurrence) => {
    text.push(result.answer.slice(offset, match.start));
    text.push(<mark key={match.start} className="rounded-[3px] bg-find/35 text-inherit data-[active=true]:bg-find-active data-[active=true]:text-find-active-foreground" data-result-offset={match.start} data-active={occurrence === index}
      aria-current={occurrence === index ? 'true' : undefined} ref={occurrence === index ? active : undefined}>{result.answer.slice(match.start, match.end)}</mark>);
    offset = match.end;
  });
  text.push(result.answer.slice(offset));
  return <div className="result-answer flex min-w-0 flex-col gap-2" data-result-id={result.resultId}>
    <Button variant="ghost" size="xs" className="-ml-1.5 self-start text-subtle-foreground" ref={launcher} type="button" aria-expanded={open} aria-controls={`${id}-find`} onClick={() => { setOpen(true); input.current?.focus({ preventScroll: true }); }}><Search aria-hidden="true" />Find in result</Button>
    {open && <div id={`${id}-find`} className="result-find flex items-center gap-1 rounded-lg border border-input bg-popover p-1 pl-3" role="search" aria-label="Find in result"
      onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }}
      onKeyDown={event => {
        if (event.key !== 'Enter' && event.key !== 'Escape' && event.key !== ' ') return;
        if (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229) {
          event.stopPropagation();
          if (event.target instanceof HTMLButtonElement) event.preventDefault();
          return;
        }
        if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); }
        if (event.key === 'Enter' && event.target === input.current) { event.preventDefault(); event.stopPropagation(); navigate(event.shiftKey ? -1 : 1); }
      }}>
      <label htmlFor={`${id}-query`} className="sr-only">Find saved result text</label>
      <Textarea ref={input} id={`${id}-query`} rows={1} placeholder="Find" className="h-7 min-h-7 flex-1 resize-none overflow-hidden border-0 bg-transparent px-0 py-1 text-sm leading-5 shadow-none [field-sizing:fixed] focus-visible:ring-0 dark:bg-transparent" maxLength={RESULT_QUERY_LIMIT} value={query} aria-describedby={`${id}-count`} onChange={event => {
        if (event.target.value.length <= RESULT_QUERY_LIMIT) { setQuery(event.target.value); setSelection(value => ({ index: 0, navigation: value.navigation + 1 })); }
      }} />
      <span id={`${id}-count`} role="status" aria-live="polite" className="px-1 text-xs whitespace-nowrap text-subtle-foreground tabular-nums">{!query ? 'Enter text to find' : !matches.length ? 'No matches' : `${index + 1} of ${matches.length}`}</span>
      <Button variant="ghost" size="icon-sm" aria-label="Previous" type="button" disabled={!matches.length} onClick={() => { if (!composing.current) navigate(-1); }}><ChevronUp aria-hidden="true" /></Button>
      <Button variant="ghost" size="icon-sm" aria-label="Next" type="button" disabled={!matches.length} onClick={() => { if (!composing.current) navigate(1); }}><ChevronDown aria-hidden="true" /></Button>
      <Button variant="ghost" size="icon-sm" aria-label="Close Find" type="button" onClick={() => { if (!composing.current) close(); }}><X aria-hidden="true" /></Button>
    </div>}
    <div ref={viewport} className="result-scroll" onScroll={rememberReading} role="region" aria-label="Scrollable committed answer" tabIndex={0}>{text}</div>
  </div>;
}
