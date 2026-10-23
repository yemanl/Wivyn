import { useLayoutEffect, useRef } from 'react';
import { useStickToBottomContext } from 'use-stick-to-bottom';
import type { ReadingPosition } from './model';

type Props = { ready: boolean; conversationId: string; positions: Map<string, ReadingPosition> };

export function TranscriptReadingPosition({ ready, conversationId, positions }: Props) {
  const context = useStickToBottomContext();
  const restored = useRef(false);
  const initial = useRef(positions.get(conversationId));
  const current = useRef(context);
  current.current = context;

  useLayoutEffect(() => {
    if (!ready || restored.current) return;
    const frame = requestAnimationFrame(() => {
      const { scrollRef, contentRef, stopScroll, scrollToBottom } = current.current;
      const viewport = scrollRef.current;
      if (!viewport) return;
      const position = initial.current;
      if (!position || position.kind === 'latest') void scrollToBottom({ animation: 'instant' });
      else {
        stopScroll();
        const anchor = position.anchor ? [...(contentRef.current?.querySelectorAll<HTMLElement>('[data-request-id]') ?? [])].find(item => item.dataset.requestId === position.anchor) : null;
        viewport.scrollTop = anchor ? viewport.scrollTop + anchor.getBoundingClientRect().top - viewport.getBoundingClientRect().top - position.offset : position.top;
      }
      restored.current = true;
    });
    return () => cancelAnimationFrame(frame);
  }, [ready]);

  useLayoutEffect(() => {
    const viewport = context.scrollRef.current;
    if (!viewport) return;
    let frame: number | undefined;
    const save = () => {
      if (!restored.current) return;
      const { state, contentRef } = current.current;
      if (state.isAtBottom) { positions.set(conversationId, { kind: 'latest' }); return; }
      const top = viewport.getBoundingClientRect().top;
      const anchor = [...(contentRef.current?.querySelectorAll<HTMLElement>('[data-request-id]') ?? [])].find(item => item.getBoundingClientRect().bottom > top);
      positions.set(conversationId, { kind: 'reading', top: viewport.scrollTop, anchor: anchor?.dataset.requestId ?? null, offset: anchor ? anchor.getBoundingClientRect().top - top : 0 });
    };
    const onScroll = () => { cancelAnimationFrame(frame ?? 0); frame = requestAnimationFrame(save); };
    viewport.addEventListener('scroll', onScroll, { passive: true });
    return () => { cancelAnimationFrame(frame ?? 0); save(); viewport.removeEventListener('scroll', onScroll); };
  }, [conversationId, positions]);
  return null;
}
