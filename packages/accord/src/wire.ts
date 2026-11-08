import { z } from 'zod';
import { IMAGE_LIMITS } from './conversation.js';

/**
 * The one channel between Pergola and the Vines (ADR-0017). Main and preload check only these envelopes; each
 * Vine method's own schema checks its input and output in Heartwood.
 */
/**
 * A call must fit the largest input any method accepts: a message with its most images (count × base64 bytes), plus a
 * megabyte for the text and envelope. Smaller, and Main refuses an image message before Heartwood ever sees it.
 */
export const WIRE_LIMITS = { callBytes: IMAGE_LIMITS.count * IMAGE_LIMITS.bytes + 1_000_000, replyBytes: 16_000_000, eventBytes: 1_000_000, inFlight: 64 } as const;

export const VineNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const MethodNameSchema = z.string().regex(/^[a-z][A-Za-z0-9]{0,63}$/);
/** Every failure crosses the channel as a code; messages stay in the process that raised them. */
export const ErrorCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);

export const CallSchema = z.strictObject({ id: z.uuid(), vine: VineNameSchema, method: MethodNameSchema, input: z.unknown() });
export type Call = z.infer<typeof CallSchema>;
export const ReplySchema = z.discriminatedUnion('ok', [
  z.strictObject({ id: z.uuid(), ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ id: z.uuid(), ok: z.literal(false), code: ErrorCodeSchema }),
]);
export type Reply = z.infer<typeof ReplySchema>;
export const VineEventSchema = z.strictObject({ vine: VineNameSchema, event: MethodNameSchema, payload: z.unknown() });
export type VineEvent = z.infer<typeof VineEventSchema>;

/** Main → Heartwood over the private utility-process port. Only Main may close. */
export const WorkerRequestSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('call'), call: CallSchema }),
  z.strictObject({ kind: z.literal('close'), id: z.uuid() }),
]);
export type WorkerRequest = z.infer<typeof WorkerRequestSchema>;
/** Heartwood → Main. */
export const WorkerMessageSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('reply'), reply: ReplySchema }),
  z.strictObject({ kind: z.literal('event'), event: VineEventSchema }),
  z.strictObject({ kind: z.literal('closed'), id: z.uuid() }),
]);
export type WorkerMessage = z.infer<typeof WorkerMessageSchema>;

/** `window.wivyn`: the whole preload surface. `call` rejects with an `Error` whose message is the reply's code. */
export interface WivynBridge {
  call(vine: string, method: string, input?: unknown): Promise<unknown>;
  on(listener: (event: VineEvent) => void): () => void;
}

export const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) ?? '').byteLength;
