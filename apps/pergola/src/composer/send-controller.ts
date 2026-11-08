import type { Submission } from '@wivyn/accord';
import type { Vines } from '@/lib/bridge';
import type { DraftImage } from './images';

export const MAX_MESSAGE = 4000;
/** Send decisions need only the turn ledger, not transcript items. */
const TURNS_ONLY = { limit: 0 };

export type SendPort = Pick<Vines['conversations'], 'submit' | 'snapshot' | 'cancel'>;

/** Why a message was confirmed not saved. The draft stays editable and the next send draws a new ID. */
export type NotSent = 'agent_not_configured' | 'conversation_archived' | 'images_not_supported' | 'too_large' | 'other';

export type SendPhase =
  | { kind: 'idle' }
  | { kind: 'sending'; submission: Submission }
  /** The reply was lost. Waiting for a snapshot read that started after it, before deciding anything. */
  | { kind: 'checking'; submission: Submission }
  /** Not saved as far as a snapshot shows, but it may still arrive: only the identical request may be sent again. */
  | { kind: 'unresolved'; submission: Submission }
  | { kind: 'not_sent'; reason: NotSent };

export type ComposerState = {
  draft: string;
  /** Images that go with the draft. */
  images: readonly DraftImage[];
  phase: SendPhase;
  /** Last admitted submission: the turn the stop button targets until a snapshot shows it terminal. */
  turn?: Submission | undefined;
  /** The engine affirmed no outstanding work; suppresses stale pending signals until the next send. */
  quiet?: true | undefined;
  /** A stop is in flight. `verify` marks a lost reply that is re-checked by request ID. */
  stopping?: { requestId: string; verify: boolean } | undefined;
};

const IDLE: ComposerState = { draft: '', images: [], phase: { kind: 'idle' } };
/** Heartwood refused before saving anything. Every other failure leaves it unknown whether the message got in. */
const REFUSED: Record<string, NotSent> = { agent_not_configured: 'agent_not_configured', conversation_archived: 'conversation_archived', images_not_supported: 'images_not_supported', call_too_large: 'too_large', unknown_conversation: 'other', request_id_conflict: 'other', invalid_input: 'other' };
const refusal = (error: unknown) => error instanceof Error && Object.hasOwn(REFUSED, error.message) ? REFUSED[error.message] : undefined;

/** The draft is locked while a submission is in flight or unresolved: it may be resent only as it was. */
export const isLocked = (phase: SendPhase) => phase.kind === 'sending' || phase.kind === 'checking' || phase.kind === 'unresolved';

/**
 * Per-conversation drafts and the send of each. A lost reply never leads to a resend with a new ID: a fresh snapshot
 * decides whether the message was saved. If not, the owner may resend it unchanged; Heartwood admits a request ID at
 * most once, so a resend of a message that did get in meanwhile converges instead of duplicating it.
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

  /** The draft and its images once `submission` is saved: cleared when they were what was sent, kept otherwise. */
  private unsent(id: string, submission: Submission): Pick<ComposerState, 'draft' | 'images'> {
    const { draft, images } = this.get(id);
    return draft.trim() === submission.message ? { draft: '', images: [] } : { draft, images };
  }

  setDraft(id: string, draft: string) {
    if (isLocked(this.get(id).phase)) return;
    this.set(id, { draft, phase: { kind: 'idle' } });
  }

  setImages(id: string, images: readonly DraftImage[]) {
    if (isLocked(this.get(id).phase)) return;
    this.set(id, { images, phase: { kind: 'idle' } });
  }

  /** Send the draft with its images, or `text` alone in their place; a draft that was not what was sent stays. */
  async send(id: string, text?: string) {
    const { phase, draft, images } = this.get(id);
    const message = (text ?? draft).trim();
    if (isLocked(phase) || !message || message.length > MAX_MESSAGE) return;
    const shown = text === undefined ? images.map(({ mediaType, data }) => ({ mediaType, data })) : [];
    // Trimmed here as the contract trims, so the saved message compares equal to what was sent.
    await this.submit({ schemaVersion: 1, requestId: this.newId(), conversationId: id, message, ...(shown.length ? { images: shown } : {}) } as Submission);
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
      await this.port.submit(submission);
      this.set(id, { ...this.unsent(id, submission), phase: { kind: 'idle' }, turn: submission, quiet: undefined });
    } catch (error) {
      const reason = refusal(error);
      if (reason) return this.set(id, { phase: { kind: 'not_sent', reason } });
      this.set(id, { phase: { kind: 'checking', submission } });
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
      const { outcome } = await this.port.cancel({ conversationId: id, requestId });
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
    let snapshot;
    try { snapshot = await this.port.snapshot({ conversationId: id, page: TURNS_ONLY }); } catch { return; }
    if (this.get(id).stopping !== stopping) return;
    const turn = snapshot.turns.find(item => item.requestId === stopping.requestId);
    if (turn && turn.status !== 'pending') this.set(id, { stopping: undefined, turn: undefined, quiet: true });
  }

  /** Decide a lost reply from a snapshot read started now. A failed read decides nothing; call again later. */
  async check(id: string) {
    const phase = this.get(id).phase;
    if (phase.kind !== 'checking') return;
    const { submission } = phase;
    let snapshot;
    try { snapshot = await this.port.snapshot({ conversationId: id, page: TURNS_ONLY }); } catch { return; }
    if (this.get(id).phase !== phase) return;
    const saved = snapshot.turns.find(turn => turn.requestId === submission.requestId);
    // Confirmed saved means the engine holds it as a live turn: the stop button targets it.
    if (saved?.message === submission.message) this.set(id, { ...this.unsent(id, submission), phase: { kind: 'idle' }, turn: submission, quiet: undefined });
    else this.set(id, { phase: { kind: 'unresolved', submission } });
  }
}
