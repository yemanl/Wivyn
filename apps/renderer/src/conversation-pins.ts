import { samePinOrder } from './conversation-pin-order.js';
import { ConversationPinsSchema, ConversationPinsReorderSchema } from '@wivyn/contracts';
import type { ConversationPins, ConversationPinSet, ConversationPinsPort, ConversationPinsReorder } from '@wivyn/contracts';

export interface PinPresentation {
  confirmed?: ConversationPins | undefined;
  available: boolean;
  saving: boolean;
  retryEligible: boolean;
  uncertain?: ConversationPinSet | undefined;
  orderUncertain?: ConversationPinsReorder | undefined;
  message: string;
}
// Independent of selection, drafts, history and Find. Only native confirmations rank rows.
export class ConversationPinsController {
  state: PinPresentation = { available: false, saving: false, retryEligible: false, message: 'Loading pin state…' };
  private epoch = 0;
  private reading = 0;
  private publishedRead = 0;
  constructor(private port: ConversationPinsPort, private publish: (state: PinPresentation) => void) {}
  private emit(patch: Partial<PinPresentation>) { this.state = { ...this.state, ...patch }; this.publish(this.state); }
  private confirm(value: unknown) {
    const next = ConversationPinsSchema.parse(value);
    if (this.state.confirmed && next.revision < this.state.confirmed.revision) return false;
    this.emit({ confirmed: next, available: true });
    return true;
  }
  disconnected() {
    this.epoch++;
    this.emit({ available: false, retryEligible: false, message: this.state.confirmed ? 'Pin state unavailable. Showing last confirmed pins.' : 'Pin state unavailable.' });
  }
  async read() {
    if (this.state.saving) return;
    const epoch = this.epoch, sequence = ++this.reading;
    // Only a fresh authoritative read may authorize a retry, never an unsettled write.
    if (this.state.orderUncertain) this.emit({ retryEligible: false, message: 'Pin order unknown. Checking the original desired order…' });
    if (this.state.uncertain) this.emit({ retryEligible: false, message: 'Pin change unknown. Checking the original conversation…' });
    try {
      const result = await this.port.read();
      if (epoch !== this.epoch || this.state.saving || sequence < this.publishedRead) return;
      if (!this.confirm(result)) return;
      this.publishedRead = sequence;
      const order = this.state.orderUncertain;
      if (order) {
        if (result.manualOrder && samePinOrder(result.conversationIds, order.conversationIds)) this.emit({ orderUncertain: undefined, retryEligible: false, message: '' });
        else if (result.revision === order.expectedRevision && result.conversationIds.length === order.conversationIds.length && order.conversationIds.every(id => result.conversationIds.includes(id))) this.emit({ retryEligible: true, message: 'Pin order not confirmed. Retry the original desired order explicitly.' });
        else this.emit({ orderUncertain: undefined, retryEligible: false, message: 'Saved pins changed. Review the current order before reordering again.' });
        return;
      }
      const uncertain = this.state.uncertain;
      if (uncertain && result.conversationIds.includes(uncertain.conversationId) !== uncertain.pinned) {
        this.emit({ retryEligible: true, message: 'Pin change not confirmed. Retry the original desired state explicitly.' });
      } else this.emit({ uncertain: undefined, retryEligible: false, message: !uncertain && (this.state.message.startsWith('Pin limit reached') || this.state.message.startsWith('Saved pins changed')) ? this.state.message : '' });
    } catch {
      if (epoch === this.epoch && !this.state.saving && sequence >= this.publishedRead) {
        this.publishedRead = sequence;
        this.emit({ available: false, retryEligible: false, message: this.state.confirmed ? 'Pin state unavailable. Showing last confirmed pins.' : 'Pin state unavailable.' });
      }
    }
  }
  async set(input: ConversationPinSet, retry = false) {
    if (this.state.orderUncertain || this.state.saving || !this.state.available || !this.state.confirmed) return;
    if (retry && !this.state.uncertain) return;
    if (this.state.uncertain && (!retry || !this.state.retryEligible || input.conversationId !== this.state.uncertain.conversationId || input.pinned !== this.state.uncertain.pinned)) return;
    // Copy both fields before the first await. Selection changes cannot retarget this operation.
    const desired = { conversationId: input.conversationId, pinned: input.pinned };
    const epoch = ++this.epoch;
    this.emit({ saving: true, retryEligible: false, uncertain: desired, message: 'Saving pin change…' });
    try {
      const result = await this.port.set(desired);
      if (epoch !== this.epoch) throw new Error();
      if (!this.confirm(result) || result.conversationIds.includes(desired.conversationId) !== desired.pinned) throw new Error();
      this.emit({ uncertain: undefined, message: '' });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'capacity' || code === 'unknown_conversation' || code === 'invalid_request') {
        this.emit({ uncertain: undefined, message: code === 'capacity' ? 'Pin limit reached (32). Unpin a conversation before pinning another.' : 'Could not change pins for the original conversation.' });
        // A definite refusal needs no retry, but still refresh authority.
      } else this.emit({ message: this.state.available ? 'Pin change unknown. Checking the original conversation…' : 'Pin state unavailable. Showing last confirmed pins; original change remains unknown.' });
    } finally {
      this.emit({ saving: false });
    }
    await this.read();
  }
  async reorder(input: ConversationPinsReorder, retry = false) {
    const parsed = ConversationPinsReorderSchema.safeParse(input);
    const current = this.state.confirmed;
    if (!parsed.success || this.state.saving || !this.state.available || !current || this.state.uncertain) return;
    const pending = this.state.orderUncertain;
    if (retry && !pending || pending && (!retry || !this.state.retryEligible || input.expectedRevision !== pending.expectedRevision || !samePinOrder(input.conversationIds, pending.conversationIds))) return;
    if (!pending && (input.expectedRevision !== current.revision || input.conversationIds.length !== current.conversationIds.length || input.conversationIds.some(id => !current.conversationIds.includes(id)))) return;
    const desired = parsed.data;
    const epoch = ++this.epoch;
    this.emit({ saving: true, retryEligible: false, orderUncertain: desired, message: 'Saving pin order…' });
    try {
      const result = await this.port.reorder(desired);
      if (epoch !== this.epoch) throw new Error();
      if (!this.confirm(result) || !result.manualOrder || !samePinOrder(result.conversationIds, desired.conversationIds)) throw new Error();
      this.emit({ orderUncertain: undefined, message: '' });
    } catch (error) {
      const code = error instanceof Error ? error.message : '';
      if (code === 'pins_conflict' || code === 'invalid_request') this.emit({ orderUncertain: undefined, message: 'Saved pins changed. Review the current order before reordering again.' });
      else this.emit({ message: 'Pin order unknown. Checking the original desired order…' });
    } finally { this.emit({ saving: false }); }
    await this.read();
  }

}

