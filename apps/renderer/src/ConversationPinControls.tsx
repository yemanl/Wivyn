import { Button } from './components/ui/button';
import { Pin, PinOff } from 'lucide-react';
import { HeaderAction } from './shell/HeaderAction';
import { useCallback, useRef } from 'react';
import type { PinPresentation } from './conversation-pins';

export function ConversationPinControls({ pins, pinned, disabled, onSet, onRetry }: {
  pins: PinPresentation;
  pinned: boolean;
  disabled: boolean;
  onSet(pinned: boolean): void;
  onRetry(): void;
}) {
  const composing = useRef(false);
  const primary = useRef<HTMLButtonElement>(null);
  const retry = useRef<HTMLButtonElement | null>(null);
  // React detaches the ref before removing the node. Restore only focus still
  // owned by that node; an awaited reply must not redirect the user's new focus.
  const retryRef = useCallback((node: HTMLButtonElement | null) => {
    const previous = retry.current;
    retry.current = node;
    if (!node && previous && previous.ownerDocument.activeElement === previous) {
      primary.current?.focus({ preventScroll: true });
    }
  }, []);
  const unavailable = disabled || !pins.available;
  return <div className="conversation-pin-actions contents" onCompositionStart={() => { composing.current = true; }} onCompositionEnd={() => { composing.current = false; }} onKeyDown={event => {
    if ((event.key === 'Enter' || event.key === ' ') && (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) { event.preventDefault(); event.stopPropagation(); }
  }} onKeyUp={event => {
    if ((event.key === 'Enter' || event.key === ' ') && (composing.current || event.nativeEvent.isComposing || event.nativeEvent.keyCode === 229)) { event.preventDefault(); event.stopPropagation(); }
  }}>
    <HeaderAction ref={primary} label={pinned ? 'Unpin conversation' : 'Pin conversation'} icon={pinned ? PinOff : Pin} disabled={unavailable} aria-disabled={pins.saving || !!pins.uncertain || !!pins.orderUncertain} onClick={() => {
      if (!unavailable && !composing.current && !pins.saving && !pins.uncertain && !pins.orderUncertain) onSet(!pinned);
    }} />
    {(pins.uncertain || pins.orderUncertain) && <Button variant="ghost" size="sm" className="text-accent" ref={retryRef} type="button" disabled={unavailable} aria-disabled={pins.saving || !pins.retryEligible} onClick={() => {
      if (!unavailable && !composing.current && !pins.saving && pins.retryEligible) onRetry();
    }}>{pins.orderUncertain ? 'Retry original pin order' : 'Retry original pin change'}</Button>}
  </div>;
}
