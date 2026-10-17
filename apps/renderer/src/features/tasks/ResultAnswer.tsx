import React, { useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import type { TaskResult } from '@wivyn/contracts';
import { findResult, RESULT_QUERY_LIMIT } from './result-find';

/** Keyed lifetime resets before a replacement result can be committed to the DOM. */
export function ResultAnswer({ result }: { result: TaskResult }) {
  return <SearchableAnswer key={result.resultId} result={result} />;
}
function SearchableAnswer({ result }: { result: TaskResult }) {
  const id = useId();
  const launcher = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const viewport = useRef<HTMLDivElement>(null);
  const active = useRef<HTMLElement>(null);
  const composing = useRef(false);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [selection, setSelection] = useState({ index: 0, navigation: 0 });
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
  useLayoutEffect(() => { if (open) input.current?.focus({ preventScroll: true }); }, [open]);
  // Only explicit Find actions move the inner viewport. Polls and identical DTOs
  // never scroll/focus; scrollIntoView would move unrelated ancestor panels.
  useLayoutEffect(() => {
    const element = viewport.current, mark = active.current;
    if (!open || !query || !element || !mark) return;
    const view = element.getBoundingClientRect(), target = mark.getBoundingClientRect();
    if (target.top < view.top || target.bottom > view.bottom) {
      element.scrollTop += target.top - view.top - Math.max(0, (element.clientHeight - target.height) / 2);
    }
  }, [query, selection.navigation]);
  const text: ReactNode[] = [];
  let offset = 0;
  matches.forEach((match, occurrence) => {
    text.push(result.answer.slice(offset, match.start));
    text.push(<mark key={match.start} data-result-offset={match.start} data-active={occurrence === index}
      aria-current={occurrence === index ? 'true' : undefined} ref={occurrence === index ? active : undefined}>{result.answer.slice(match.start, match.end)}</mark>);
    offset = match.end;
  });
  text.push(result.answer.slice(offset));
  return <div className="result-answer" data-result-id={result.resultId}>
    <button ref={launcher} type="button" aria-expanded={open} aria-controls={`${id}-find`} onClick={() => { setOpen(true); input.current?.focus({ preventScroll: true }); }}>Find in result</button>
    {open && <div id={`${id}-find`} className="result-find" role="search" aria-label="Find in result"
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
      <label htmlFor={`${id}-query`}>Find saved result text</label>
      <textarea ref={input} id={`${id}-query`} rows={2} maxLength={RESULT_QUERY_LIMIT} value={query} aria-describedby={`${id}-count`} onChange={event => {
        if (event.target.value.length <= RESULT_QUERY_LIMIT) { setQuery(event.target.value); setSelection(value => ({ index: 0, navigation: value.navigation + 1 })); }
      }} />
      <span id={`${id}-count`} role="status" aria-live="polite">{!query ? 'Enter text to find' : !matches.length ? 'No matches' : `${index + 1} of ${matches.length}`}</span>
      <button type="button" disabled={!matches.length} onClick={() => { if (!composing.current) navigate(-1); }}>Previous</button>
      <button type="button" disabled={!matches.length} onClick={() => { if (!composing.current) navigate(1); }}>Next</button>
      <button type="button" onClick={() => { if (!composing.current) close(); }}>Close Find</button>
    </div>}
    <div ref={viewport} className="result-scroll" role="region" aria-label="Scrollable committed answer" tabIndex={0}>{text}</div>
  </div>;
}
