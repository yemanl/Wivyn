import { z } from 'zod';
import { IMAGE_LIMITS } from '../modules/conversations/schemas.js';

/**
 * The one channel between the app and the core (ADR-0019): newline-delimited JSON over the core's stdin and stdout.
 * The app writes one `Call` per line; the core writes one `Reply` or `ModuleEvent` per line and logs only to stderr.
 * The app checks envelopes; the core checks each method's input and output against its contract.
 */
/**
 * A call must fit the largest input any method accepts: a message with its most images (count × base64 bytes), plus a
 * megabyte for the text and envelope.
 */
export const WIRE_LIMITS = { callBytes: IMAGE_LIMITS.count * IMAGE_LIMITS.bytes + 1_000_000, replyBytes: 16_000_000, eventBytes: 1_000_000 } as const;

export const ModuleNameSchema = z.string().regex(/^[a-z][a-z0-9-]{0,39}$/);
export const MethodNameSchema = z.string().regex(/^[a-z][A-Za-z0-9]{0,63}$/);
/** Every failure crosses the channel as a code; messages stay in the process that raised them. */
export const ErrorCodeSchema = z.string().regex(/^[a-z][a-z0-9_]{0,63}$/);

export const CallSchema = z.strictObject({ id: z.uuid(), module: ModuleNameSchema, method: MethodNameSchema, input: z.unknown() });
export type Call = z.infer<typeof CallSchema>;
export const ReplySchema = z.discriminatedUnion('ok', [
  z.strictObject({ id: z.uuid(), ok: z.literal(true), value: z.unknown() }),
  z.strictObject({ id: z.uuid(), ok: z.literal(false), code: ErrorCodeSchema }),
]);
export type Reply = z.infer<typeof ReplySchema>;
export const ModuleEventSchema = z.strictObject({ module: ModuleNameSchema, event: MethodNameSchema, payload: z.unknown() });
export type ModuleEvent = z.infer<typeof ModuleEventSchema>;

/** One line the core writes to stdout: the reply to a call, or an event a module emitted. */
export const CoreMessageSchema = z.union([ReplySchema, ModuleEventSchema]);
export type CoreMessage = z.infer<typeof CoreMessageSchema>;

/** How a caller reaches the modules: the app over stdio, or the core's own tests in process. `call` rejects with an `Error` whose message is the reply's code. */
export interface Transport {
  call(module: string, method: string, input?: unknown): Promise<unknown>;
  on(listener: (event: ModuleEvent) => void): () => void;
}

export const byteLength = (value: unknown) => new TextEncoder().encode(JSON.stringify(value) ?? '').byteLength;
