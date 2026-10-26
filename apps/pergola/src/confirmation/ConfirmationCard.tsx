import { useEffect, useId, useReducer, useRef, useState, type ReactNode } from 'react';
import { CheckIcon, CircleAlertIcon, ClockIcon, LoaderIcon, MinusIcon, XIcon } from 'lucide-react';
import {
  Confirmation, ConfirmationAction, ConfirmationActions, ConfirmationDescription, ConfirmationRequest, ConfirmationTitle,
} from '@/components/ui/confirmation';
import { Dango } from '@/dango/Dango';
import type { Mood } from '@/dango/sprite';
import { cn } from '@/lib/utils';
import { AnswerGuard, HOLD_MS, type Answer } from './answer-guard';
import { statusText, type ConfirmationModel, type Effect } from './model';

const signColor: Record<Effect['sign'], string> = { '+': 'text-success', '~': 'text-waiting', '−': 'text-destructive' };
const tones = {
  waiting: { color: 'text-waiting', Icon: ClockIcon },
  live: { color: 'text-live', Icon: LoaderIcon },
  success: { color: 'text-success', Icon: CheckIcon },
  quiet: { color: 'text-subtle-foreground', Icon: MinusIcon },
  risk: { color: 'text-destructive', Icon: CircleAlertIcon },
};

/** Re-renders each second until `until`, so the countdown and the expiry take effect on time. */
function useNow(until: number | null) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    if (until === null || now >= until) return;
    const timer = setTimeout(() => setNow(Date.now()), Math.min(1_000, until - now));
    return () => clearTimeout(timer);
  }, [until, now]);
  return now;
}

function useAnswerGuard(model: ConfirmationModel, onAnswer: (answer: Answer) => Promise<void>) {
  const send = useRef(onAnswer);
  useEffect(() => { send.current = onAnswer; });
  const [, rerender] = useReducer((n: number) => n + 1, 0);
  // One guard per card: callers key the card by the record it confirms.
  const [guard] = useState(() => new AnswerGuard({
    send: answer => send.current(answer), onChange: rerender, expiresAt: model.expiresAt, holdToApprove: model.irreversible,
  }));
  useEffect(() => () => guard.holdEnd(), [guard]);
  return guard;
}

// The dango only mirrors the status line beside it: waiting for the owner, at work, or how it ended.
const moods = { waiting: 'acting', live: 'acting', success: 'settled', quiet: 'stopped', risk: 'failed' } as const satisfies Record<keyof typeof tones, Mood>;
const moodOf = (status: ConfirmationModel['status'] | 'expired'): Mood => status === 'pending' ? 'waiting' : moods[statusText[status].tone];

const remaining = (ms: number) => {
  const s = Math.ceil(ms / 1_000);
  return s >= 60 ? `${Math.floor(s / 60)} 分 ${s % 60} 秒后过期` : `${s} 秒后过期`;
};

/**
 * The one confirmation card for every restricted action. Answers reach `onAnswer` only through
 * AnswerGuard, i.e. from the owner's own click or hold. `preview` shows exactly what will be
 * written, e.g. a file Action's content, between the effects and the terms.
 */
export function ConfirmationCard({ model, onAnswer, preview }: { model: ConfirmationModel; onAnswer: (answer: Answer) => Promise<void>; preview?: ReactNode }) {
  const titleId = useId();
  const now = useNow(model.expiresAt);
  const guard = useAnswerGuard(model, onAnswer);
  const { phase } = guard;
  const expired = model.expiresAt !== null && now >= model.expiresAt;
  // Local expiry only speaks for an unanswered card: once an answer left, only the Engine knows.
  const status = model.status === 'pending' && expired && phase.kind === 'open' ? 'expired' : model.status;
  const open = status === 'pending' && phase.kind !== 'sent';
  const busy = phase.kind === 'sending';
  // After a lost reply only the same answer stays available.
  const allows = (answer: Answer) => !busy && !expired && (phase.kind !== 'lost' || phase.answer === answer);

  return (
    <Confirmation open={open} aria-labelledby={titleId}>
      <div className="flex items-center gap-2 text-xs">
        <span className="rounded-md bg-highlight px-1.5 py-0.5 font-medium text-highlight-foreground">{model.source}</span>
        {open && model.expiresAt !== null && <span className="text-waiting">{remaining(model.expiresAt - now)}</span>}
      </div>
      <div className="flex items-start gap-3">
        <span className="grid h-11 w-13 shrink-0 place-items-center rounded-xl bg-tint"><Dango mood={moodOf(status)} playing={status === 'pending' || status === 'executing'} /></span>
        <div className="flex min-w-0 flex-col gap-1">
          <ConfirmationTitle id={titleId}>{model.title}</ConfirmationTitle>
          <ConfirmationDescription className="max-h-40 overflow-y-auto break-words whitespace-pre-wrap select-text">{model.summary}</ConfirmationDescription>
        </div>
      </div>
      {model.effects.length > 0 && (
        <ul aria-label="影响" className="flex flex-col gap-1 rounded-xl bg-well px-3.5 py-2.5 text-[13px] leading-[1.8] text-foreground">
          {model.effects.map((effect, i) => (
            <li key={i} className="flex min-w-0 gap-2">
              <span className={cn('w-3 shrink-0 text-center font-mono', signColor[effect.sign])} aria-hidden="true">{effect.sign}</span>
              <span className="min-w-0 break-words">{effect.text}</span>
            </li>
          ))}
        </ul>
      )}
      {preview}
      <ConfirmationRequest>
        {model.terms.map((term, i) => <p key={i} className="text-xs text-subtle-foreground">{term}</p>)}
      </ConfirmationRequest>
      {status === 'pending' ? <PhaseNote kind={phase.kind} expired={expired} /> : <StatusLine status={status} />}
      <ConfirmationActions>
        <ConfirmationAction variant="outline" disabled={!allows('deny')} onClick={e => guard.press('deny', e.nativeEvent.isTrusted)}>
          {model.denyLabel}
        </ConfirmationAction>
        {model.irreversible
          ? <HoldAction guard={guard} label={model.approveLabel} disabled={!allows('approve')} />
          : (
            <ConfirmationAction disabled={!allows('approve')} onClick={e => guard.press('approve', e.nativeEvent.isTrusted)}>
              {model.approveLabel}
            </ConfirmationAction>
          )}
      </ConfirmationActions>
    </Confirmation>
  );
}

function PhaseNote({ kind, expired }: { kind: AnswerGuard['phase']['kind']; expired: boolean }) {
  if (kind === 'open') return null;
  const lost = expired ? '没有收到回复，结果未知；等待 Heartwood 的记录。' : '没有收到回复，Heartwood 可能已经收到。可以原样重试。';
  const text = { sending: '正在提交…', sent: '已提交，等待 Heartwood 确认结果', lost }[kind];
  return <p role="status" className={cn('text-xs', kind === 'lost' ? 'text-destructive' : 'text-waiting')}>{text}</p>;
}

function StatusLine({ status }: { status: keyof typeof statusText }) {
  const { label, tone } = statusText[status];
  const { color, Icon } = tones[tone];
  return (
    <p role="status" className={cn('flex items-center gap-1.5 text-sm', color)}>
      <Icon className="size-3.5" aria-hidden="true" />
      {label}
    </p>
  );
}

const holdKey = (key: string) => key === ' ' || key === 'Enter';

/** Approve by holding (pointer, Space or Enter) for HOLD_MS; releasing early cancels. */
function HoldAction({ guard, label, disabled }: { guard: AnswerGuard; label: string; disabled: boolean }) {
  const hintId = useId();
  return (
    <>
      <span id={hintId} className="sr-only">按住约 {HOLD_MS / 1_000} 秒以批准，提前松开会取消</span>
      <ConfirmationAction
        disabled={disabled}
        aria-describedby={hintId}
        data-holding={guard.holding}
        className="relative overflow-hidden"
        onPointerDown={e => { if (e.button === 0) guard.holdStart('approve', e.nativeEvent.isTrusted); }}
        onPointerUp={() => guard.holdEnd()}
        onPointerLeave={() => guard.holdEnd()}
        onPointerCancel={() => guard.holdEnd()}
        onKeyDown={e => {
          if (!holdKey(e.key)) return;
          e.preventDefault();
          if (!e.repeat) guard.holdStart('approve', e.nativeEvent.isTrusted);
        }}
        onKeyUp={e => { if (holdKey(e.key)) guard.holdEnd(); }}
        onBlur={() => guard.holdEnd()}
      >
        <span
          aria-hidden="true"
          className={cn('absolute inset-0 origin-left bg-primary-pressed ease-linear', guard.holding ? 'scale-x-100 transition-transform' : 'scale-x-0')}
          style={{ transitionDuration: `${HOLD_MS}ms` }}
        />
        <span className="relative">{label}</span>
      </ConfirmationAction>
    </>
  );
}
