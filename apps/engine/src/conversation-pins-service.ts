import { ConversationPinsReplySchema, ConversationPinsRequestSchema, MAX_PIN_BYTES } from '@wivyn/contracts';
import type { ConversationPinsPort, ConversationPinsReply } from '@wivyn/contracts';
import { ConversationPinsError } from './conversation-pins.js';

// Shared by the private worker and connected message-port regression tests.
export async function conversationPinsRequest(pins: ConversationPinsPort | undefined, input: unknown): Promise<ConversationPinsReply> {
  const request = ConversationPinsRequestSchema.parse(input);
  try {
    if (Buffer.byteLength(JSON.stringify(input)) > MAX_PIN_BYTES) throw new ConversationPinsError('invalid_request');
    if (!pins) throw new ConversationPinsError('runtime_unavailable');
    const value = request.operation === 'pins_read' ? await pins.read() : request.operation === 'pins_set' ? await pins.set(request.input) : await pins.reorder(request.input);
    const reply = ConversationPinsReplySchema.parse({ schemaVersion: 8, id: request.id, kind: request.operation, value });
    if (Buffer.byteLength(JSON.stringify(reply)) > MAX_PIN_BYTES) throw new Error();
    return reply;
  } catch (error) {
    return ConversationPinsReplySchema.parse({ schemaVersion: 8, id: request.id, kind: 'error', code: error instanceof ConversationPinsError ? error.code : 'pins_unavailable' });
  }
}
