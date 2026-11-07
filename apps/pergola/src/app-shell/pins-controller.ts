import { ConversationPinsSchema, MAX_CONVERSATION_PINS } from '@wivyn/accord';
import type { ConversationPins, ConversationPinSet, ConversationPinsReorder } from '@wivyn/accord';

export type PinsPort = {
  read(): Promise<ConversationPins>;
  set(input: ConversationPinSet): Promise<ConversationPins>;
  reorder(input: ConversationPinsReorder): Promise<ConversationPins>;
};

/** A write whose reply was lost. It is kept verbatim so a retry repeats exactly the same request. */
export type PinWrite = { kind: 'set'; input: ConversationPinSet } | { kind: 'reorder'; input: ConversationPinsReorder };

export type PinsState = {
  /** The last pins the Engine confirmed. Only these rank rows; nothing is shown optimistically. */
  confirmed: ConversationPins | null;
  available: boolean;
  saving: boolean;
  unknown: PinWrite | null;
  /** True only after a fresh read showed the unknown write did not happen. */
  retryable: boolean;
  notice: string;
};

const sameOrder = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((id, i) => id === b[i]);
const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every(id => b.includes(id));
const applied = (pins: ConversationPins, write: PinWrite) => write.kind === 'set'
  ? pins.conversationIds.includes(write.input.conversationId) === write.input.pinned
  : !!pins.manualOrder && sameOrder(pins.conversationIds, write.input.conversationIds);

const CHANGED_ELSEWHERE = '置顶已在别处改变，请按当前顺序重新排。';
const READ_FAILED = '暂时读不到置顶状态。';

/** Pin and reorder conversations: one write at a time, never a blind retry. */
export class PinsController {
  state: PinsState = { confirmed: null, available: false, saving: false, unknown: null, retryable: false, notice: '' };
  private reads = 0;

  constructor(private port: PinsPort, private publish: (state: PinsState) => void) {}

  private emit(patch: Partial<PinsState>) { this.state = { ...this.state, ...patch }; this.publish(this.state); }

  private confirm(value: unknown) {
    const pins = ConversationPinsSchema.parse(value);
    // Replies can arrive out of order; an older revision never replaces a newer one.
    if (this.state.confirmed && pins.revision < this.state.confirmed.revision) return this.state.confirmed;
    this.emit({ confirmed: pins, available: true });
    return pins;
  }

  async read() {
    if (this.state.saving) return;
    const sequence = ++this.reads;
    try {
      const value = await this.port.read();
      if (sequence !== this.reads || this.state.saving) return;
      const pins = this.confirm(value);
      if (this.state.notice === READ_FAILED) this.emit({ notice: '' });
      const unknown = this.state.unknown;
      if (!unknown) return;
      if (applied(pins, unknown)) this.emit({ unknown: null, retryable: false, notice: '' });
      // A reorder may be repeated only if nothing else changed the pins since it was sent.
      else if (unknown.kind === 'set' || pins.revision === unknown.input.expectedRevision && sameSet(pins.conversationIds, unknown.input.conversationIds)) {
        this.emit({ retryable: true, notice: '没能确认置顶是否已保存，可以重试原来的操作。' });
      } else this.emit({ unknown: null, retryable: false, notice: CHANGED_ELSEWHERE });
    } catch {
      if (sequence === this.reads && !this.state.saving) this.emit({ available: false, retryable: false, notice: READ_FAILED });
    }
  }

  set(input: ConversationPinSet) {
    if (input.pinned && (this.state.confirmed?.conversationIds.length ?? 0) >= MAX_CONVERSATION_PINS) {
      this.emit({ notice: `最多置顶 ${MAX_CONVERSATION_PINS} 个对话，先取消一个。` });
      return Promise.resolve();
    }
    return this.write({ kind: 'set', input: { conversationId: input.conversationId, pinned: input.pinned } });
  }

  reorder(conversationIds: string[]) {
    const current = this.state.confirmed;
    if (!current || !sameSet(conversationIds, current.conversationIds) || sameOrder(conversationIds, current.conversationIds)) return Promise.resolve();
    return this.write({ kind: 'reorder', input: { expectedRevision: current.revision, conversationIds: [...conversationIds] } });
  }

  /** Repeats the unknown write unchanged, and only once a read has shown it did not happen. */
  retry() {
    const unknown = this.state.unknown;
    if (!unknown || !this.state.retryable) return Promise.resolve();
    return this.write(unknown, true);
  }

  private async write(write: PinWrite, retrying = false) {
    if (this.state.saving || !this.state.available || !this.state.confirmed || this.state.unknown && !retrying) return;
    this.reads++;
    this.emit({ saving: true, unknown: write, retryable: false, notice: '' });
    try {
      const pins = this.confirm(write.kind === 'set' ? await this.port.set(write.input) : await this.port.reorder(write.input));
      if (!applied(pins, write)) throw new Error('not_applied');
      this.emit({ unknown: null });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      // Definite refusals: nothing was saved, so there is nothing to retry.
      if (code === 'capacity') this.emit({ unknown: null, notice: `最多置顶 ${MAX_CONVERSATION_PINS} 个对话，先取消一个。` });
      else if (code === 'pins_conflict') this.emit({ unknown: null, notice: CHANGED_ELSEWHERE });
      else if (code === 'unknown_conversation' || code === 'invalid_request') this.emit({ unknown: null, notice: '没能更改置顶。' });
      else this.emit({ notice: '置顶结果未知，正在核对…' });
    } finally {
      this.emit({ saving: false });
    }
    await this.read();
  }
}
