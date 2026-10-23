import { ArrowUp, RotateCcw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { PromptInput, PromptInputFooter, PromptInputTextarea } from '@/components/ai-elements/prompt-input';
import { cn } from '@/lib/utils';

export function Composer({ draft, onDraft, onSubmit, unknown, canSend, ready, status, detail, error }: {
  draft: string; onDraft(value: string): void; onSubmit(): Promise<void>;
  unknown: boolean; canSend: boolean; ready: boolean; status: string; detail: string; error: string;
}) {
  return <footer className="writing-dock shrink-0 px-6 pt-2 pb-3">
    <div className="composer-column mx-auto flex max-w-[744px] flex-col gap-2">
      <PromptInput className="composer" maxFiles={0} onSubmit={onSubmit}>
        <label htmlFor="message" className="sr-only">Message</label>
        <PromptInputTextarea onPaste={undefined} rows={2} id="message" aria-describedby="composer-help" placeholder={unknown ? undefined : 'Write a message…'} value={draft} readOnly={unknown} maxLength={4000} autoFocus
          className="max-h-[min(18dvh,180px)] min-h-14 px-4 pt-3.5 text-[15px] leading-relaxed read-only:text-muted-foreground"
          onChange={event => onDraft(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); void onSubmit(); }
          }} />
        <PromptInputFooter className="composer-actions w-full justify-between gap-3 px-3 pb-2.5">
          <span id="composer-help" className={cn('text-xs text-subtle-foreground', !unknown && 'sr-only')}>{unknown ? 'Original message retained for safe retry' : 'Enter to send · Shift+Enter for a new line'}</span>
          <Button type="submit" size={unknown ? 'sm' : 'icon-sm'} aria-label={unknown ? undefined : 'Send'} disabled={!canSend} className="ml-auto rounded-lg disabled:bg-secondary disabled:text-subtle-foreground disabled:opacity-100">
            {unknown ? <>Retry admission<RotateCcw aria-hidden="true" /></> : <ArrowUp aria-hidden="true" />}
          </Button>
        </PromptInputFooter>
      </PromptInput>
      <div className="connection flex items-center justify-center gap-1.5 text-[11.5px] text-subtle-foreground" role="status" aria-live="polite">
        <span className={cn('status-dot size-1.5 rounded-full bg-disabled-foreground', ready && 'ready bg-ring')} aria-hidden="true" />
        <strong className={cn('font-normal', !ready && 'text-muted-foreground')}>{status}</strong>
        <span aria-hidden="true">·</span>
        <span className="status-detail">{detail}</span>
      </div>
      {error && <p className="error text-center text-xs text-destructive" role="alert">{error}</p>}
    </div>
  </footer>;
}
