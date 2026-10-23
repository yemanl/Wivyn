export type Answer = 'approve' | 'deny';
export type AnswerPhase =
  | { kind: 'open' }
  | { kind: 'sending'; answer: Answer }
  | { kind: 'sent'; answer: Answer }
  // The reply was lost: the Engine may or may not have the answer, so only the same answer may be resent.
  | { kind: 'lost'; answer: Answer };

/** How long the owner holds the approve control for an irreversible effect. */
export const HOLD_MS = 1_200;

type Timers = { set: (run: () => void, ms: number) => unknown; clear: (handle: unknown) => void };
const realTimers: Timers = { set: (run, ms) => setTimeout(run, ms), clear: handle => clearTimeout(handle as ReturnType<typeof setTimeout>) };

export type AnswerGuardOptions = {
  send: (answer: Answer) => Promise<void>;
  onChange: () => void;
  expiresAt: number | null;
  /** Irreversible effects: approval only through a completed hold, so a stray click cannot approve. */
  holdToApprove: boolean;
  now?: () => number;
  timers?: Timers;
};

/**
 * The owner's answer to one confirmation. The safety rule lives here: only a trusted input event
 * (a real click, key or held press, never a script, the Agent or page text) can answer; one answer
 * is in flight at a time; an expired confirmation takes no answer; and after a lost reply the
 * identical answer is resent, never a different one.
 */
export class AnswerGuard {
  phase: AnswerPhase = { kind: 'open' };
  private hold: unknown = null;
  private readonly now: () => number;
  private readonly timers: Timers;

  constructor(private readonly options: AnswerGuardOptions) {
    this.now = options.now ?? Date.now;
    this.timers = options.timers ?? realTimers;
  }

  get holding() {
    return this.hold !== null;
  }

  expired() {
    return this.options.expiresAt !== null && this.now() >= this.options.expiresAt;
  }

  /** A click on an answer. Returns whether it was accepted. */
  press(answer: Answer, trusted: boolean): boolean {
    if (answer === 'approve' && this.options.holdToApprove) return false;
    return this.answer(answer, trusted);
  }

  /** Starts a held press; the answer is sent only if the hold lasts HOLD_MS without release. */
  holdStart(answer: Answer, trusted: boolean) {
    if (!trusted || this.hold !== null || !this.accepts(answer)) return;
    this.hold = this.timers.set(() => { this.hold = null; this.answer(answer, true); }, HOLD_MS);
    this.options.onChange();
  }

  holdEnd() {
    if (this.hold === null) return;
    this.timers.clear(this.hold);
    this.hold = null;
    this.options.onChange();
  }

  private accepts(answer: Answer) {
    const { phase } = this;
    if (this.expired() || phase.kind === 'sending' || phase.kind === 'sent') return false;
    return phase.kind !== 'lost' || phase.answer === answer;
  }

  private answer(answer: Answer, trusted: boolean) {
    if (!trusted || !this.accepts(answer)) return false;
    this.set({ kind: 'sending', answer });
    this.options.send(answer).then(
      () => this.set({ kind: 'sent', answer }),
      () => this.set({ kind: 'lost', answer }),
    );
    return true;
  }

  private set(phase: AnswerPhase) {
    this.phase = phase;
    this.options.onChange();
  }
}
