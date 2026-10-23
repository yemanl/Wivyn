import type { DesktopBridge, Submission } from '@wivyn/accord';

export const MAX_MESSAGE = 4000;
/** Send decisions need only the turn ledger, not transcript items. */
const TURNS_ONLY = { limit: 0 };

export type SendPort = Pick<DesktopBridge, 'submitMessage' | 'getConversation' | 'cancelTurn'>;

/** Why a message was confirmed not saved. The draft stays editable and the next send draws a new ID. */
export type NotSent = 'agent_not_configured' | 'conversation_archived' | 'journal_full' | 'other';

export type SendPhase =
  | { kind: 'idle' }
  | { kind: 'sending'; submission: Submission }
  /** The reply was lost. Waiting for a snapshot read that started after it, before deciding anything. */
  | { kind: 'checking'; submission: Submission; reason: NotSent }
  /** Main still holds the submission in its journal: only the identical request may be sent again. */
  | { kind: 'unresolved'; submission: Submission }
  | { kind: 'not_sent'; reason: NotSent };

export type ComposerState = {
  draft: string;
  phase: SendPhase;
  /** Last admitted submission: the turn the stop button targets until a snapshot shows it terminal. */
  turn?: Submission | undefined;
  /** The engine affirmed no outstanding work; suppresses stale pending signals until the next send. */
  quiet?: true | undefined;
  /** A stop is in flight. `verify` marks a lost reply that is re-checked by request ID. */
  stopping?: { requestId: string; verify: boolean } | undefined;
};

const IDLE: ComposerState = { draft: '', phase: { kind: 'idle' } };
const CODES = ['agent_not_configured', 'conversation_archived'] as const;

/** Electron wraps IPC errors ("Error invoking remote method …: Error: code"), so look for the code inside. */
function notSentReason(error: unknown): NotSent {
  const message = error instanceof Error ? error.message : '';
  return CODES.find(code => message.includes(code)) ?? 'other';
}

/** The draft is locked while a submission is in flight or unresolved: Main rejects any other payload for that conversation. */
export const isLocked = (phase: SendPhase) => phase.kind === 'sending' || phase.kind === 'checking' || phase.kind === 'unresolved';

/**
 * Per-conversation drafts and the send of each. A lost reply never leads to a blind resend:
 * a fresh snapshot decides whether the message was saved, is still journaled (retry with the
 * same request ID and text), or never got in (draft kept, new ID next time).
 */
export class SendController {
  private states = new Map<string, ComposerState>();

  constructor(private port: SendPort, private publish: (id: string, state: ComposerState) => void, private newId: () => string = () => crypto.randomUUID()) {}

  get(id: string) { return this.states.get(id) ?? IDLE; }

  private set(id: string, patch: Partial<ComposerState>) {
    const next = { ...this.get(id), ...patch };
    this.states.set(id, next);
    this.publish(id, next);
  }

  setDraft(id: string, draft: string) {
    if (isLocked(this.get(id).phase)) return;
    this.set(id, { draft, phase: { kind: 'idle' } });
  }

  async send(id: string) {
    const { draft, phase } = this.get(id);
    const message = draft.trim();
    if (isLocked(phase) || !message || message.length > MAX_MESSAGE) return;
    // Trimmed here as the contract trims, so the saved message compares equal to what was sent.
    await this.submit({ schemaVersion: 1, requestId: this.newId(), conversationId: id, message } as Submission);
  }

  /** Repeat an unresolved submission exactly: same request ID, same text. */
  async retry(id: string) {
    const { phase } = this.get(id);
    if (phase.kind === 'unresolved') await this.submit(phase.submission);
  }

  private async submit(submission: Submission) {
    const id = submission.conversationId;
    this.set(id, { phase: { kind: 'sending', submission } });
    try {
      const result = await this.port.submitMessage(submission);
      // Main refused before writing anything: nothing was saved or journaled.
      if ('code' in result) return this.set(id, { phase: { kind: 'not_sent', reason: 'journal_full' } });
      this.set(id, { draft: '', phase: { kind: 'idle' }, turn: submission, quiet: undefined });
    } catch (error) {
      this.set(id, { phase: { kind: 'checking', submission, reason: notSentReason(error) } });
      await this.check(id);
    }
  }

  /**
   * Stop the conversation's outstanding generation. The saved message stays and the draft stays
   * editable; sends stay allowed. A lost reply is never guessed: the same request ID is re-checked
   * against the snapshot until it reads back terminal.
   */
  async stop(id: string, requestId: string) {
    if (this.get(id).stopping) return;
    this.set(id, { stopping: { requestId, verify: false } });
    try {
      const outcome = await this.port.cancelTurn({ conversationId: id, requestId });
      if (this.get(id).stopping?.requestId !== requestId) return;
      // The engine resolves the cancel only once nothing is outstanding; pending means keep checking.
      if (outcome.status === 'pending') this.set(id, { stopping: { requestId, verify: true } });
      else this.set(id, { stopping: undefined, turn: undefined, quiet: true });
    } catch {
      if (this.get(id).stopping?.requestId === requestId) this.set(id, { stopping: { requestId, verify: true } });
    }
  }

  /** Snapshot step for a stop whose outcome was unknown. A failed read decides nothing; the timer retries. */
  async checkStop(id: string) {
    const stopping = this.get(id).stopping;
    if (!stopping?.verify) return;
    let read;
    try { read = await this.port.getConversation(id, TURNS_ONLY); } catch { return; }
    if (this.get(id).stopping !== stopping) return;
    const turn = read.snapshot.turns.find(item => item.requestId === stopping.requestId);
    if (turn && turn.status !== 'pending') this.set(id, { stopping: undefined, turn: undefined, quiet: true });
  }

  /** Decide a lost reply from a snapshot read started now. A failed read decides nothing; call again later. */
  async check(id: string) {
    const phase = this.get(id).phase;
    if (phase.kind !== 'checking') return;
    const { submission, reason } = phase;
    let read;
    try { read = await this.port.getConversation(id, TURNS_ONLY); } catch { return; }
    if (this.get(id).phase !== phase) return;
    const saved = read.snapshot.turns.find(turn => turn.requestId === submission.requestId);
    // Confirmed saved means the engine holds it as a live turn: the stop button targets it.
    if (saved?.message === submission.message) this.set(id, { draft: '', phase: { kind: 'idle' }, turn: submission, quiet: undefined });
    else if (read.pending?.requestId === submission.requestId) this.set(id, { phase: { kind: 'unresolved', submission } });
    else this.set(id, { phase: { kind: 'not_sent', reason } });
  }

  /** After a relaunch, Main's journal may still hold a submission for this conversation: bring it back as an unresolved draft. */
  async restore(id: string) {
    if (this.get(id).phase.kind !== 'idle') return;
    let read;
    try { read = await this.port.getConversation(id, TURNS_ONLY); } catch { return; }
    const pending = read.pending;
    if (!pending || pending.conversationId !== id || this.get(id).phase.kind !== 'idle') return;
    if (read.snapshot.turns.some(turn => turn.requestId === pending.requestId)) return;
    this.set(id, { draft: pending.message, phase: { kind: 'unresolved', submission: pending } });
  }
}
