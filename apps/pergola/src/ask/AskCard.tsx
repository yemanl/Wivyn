import { useId, useState } from 'react';
import { CheckIcon } from 'lucide-react';
import { Confirmation, ConfirmationAction, ConfirmationActions, ConfirmationDescription, ConfirmationTitle } from '@/components/ui/confirmation';
import { Textarea } from '@/components/ui/textarea';
import { cn } from '@/lib/utils';
import type { Ask } from '@wivyn/accord';

/**
 * "Wivyn 问你": the one card through which Wivyn asks the owner something and waits for the answer (`ask_owner`).
 * `sending` locks the card while an answer is on its way, `disabled` while Heartwood is unreachable; `notice` says
 * why the last answer did not land.
 */
export function AskCard({ ask, onAnswer, sending = false, disabled = false, notice }: { ask: Ask; onAnswer?: (answer: string) => void; sending?: boolean; disabled?: boolean; notice?: string | undefined }) {
  const titleId = useId();
  const [choice, setChoice] = useState<string | null>(null);
  const [text, setText] = useState('');
  const open = ask.status === 'open';
  const answer = (ask.allowText && text.trim()) || choice;
  const locked = sending || disabled;

  return (
    <Confirmation open={open} aria-labelledby={titleId}>
      <div className="flex items-center gap-2 text-xs">
        <span className="rounded-md bg-highlight px-1.5 py-0.5 font-medium text-highlight-foreground">Wivyn 问你</span>
        {open && <span className="text-waiting">等你回答后继续</span>}
      </div>
      <div className="flex flex-col gap-1">
        <ConfirmationTitle id={titleId}>{ask.question}</ConfirmationTitle>
        {ask.detail && <ConfirmationDescription className="whitespace-pre-wrap select-text">{ask.detail}</ConfirmationDescription>}
      </div>
      {open && ask.options.length > 0 && (
        <div role="radiogroup" aria-label="选项" className="flex flex-col gap-1">
          {ask.options.map(option => {
            const selected = choice === option.label && !text.trim();
            return (
              <button key={option.label} type="button" role="radio" aria-checked={selected} disabled={locked} onClick={() => { setChoice(option.label); setText(''); }}
                className={cn('flex items-start gap-2.5 rounded-lg border px-3 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring',
                  selected ? 'border-primary bg-highlight' : 'border-input hover:bg-accent')}>
                <span className={cn('mt-0.5 grid size-4 shrink-0 place-items-center rounded-full border', selected ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
                  {selected && <CheckIcon className="size-3" aria-hidden="true" />}
                </span>
                <span className="flex min-w-0 flex-col">
                  <span className="text-foreground">{option.label}</span>
                  {option.description && <span className="text-xs text-subtle-foreground">{option.description}</span>}
                </span>
              </button>
            );
          })}
        </div>
      )}
      {open && ask.allowText && (
        <Textarea aria-label="你的回答" placeholder={ask.options.length ? '或者直接写下你的想法' : '写下你的回答'} value={text} disabled={locked}
          onChange={event => setText(event.currentTarget.value)} className="min-h-12 text-sm" />
      )}
      {ask.status === 'answered' && (
        <p className="flex items-center gap-1.5 text-sm text-success" role="status"><CheckIcon className="size-3.5" aria-hidden="true" />你的回答：<span className="text-foreground">{ask.answer}</span></p>
      )}
      {ask.status === 'cancelled' && <p className="text-sm text-subtle-foreground" role="status">这一轮已停止，问题没有回答。</p>}
      {open && notice && <p className="text-sm text-waiting" role="status">{notice}</p>}
      <ConfirmationActions>
        <ConfirmationAction disabled={!answer || locked} onClick={() => answer && onAnswer?.(answer)}>{sending ? '正在送达…' : '回答'}</ConfirmationAction>
      </ConfirmationActions>
    </Confirmation>
  );
}
