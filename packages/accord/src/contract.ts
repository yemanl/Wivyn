import { z } from 'zod';
import { ErrorCodeSchema, type VineEvent, type WivynBridge } from './wire.js';

export type MethodSpec = { input: z.ZodType; output: z.ZodType };
export type Methods = Record<string, MethodSpec>;
export type Events = Record<string, z.ZodType>;
/** A Vine's public surface, shared by the Vine that implements it and the screens that call it. */
export type Contract<M extends Methods = Methods, E extends Events = Events> = { readonly name: string; readonly methods: M; readonly events: E };

export function defineContract<const M extends Methods, const E extends Events = Record<never, never>>(contract: { name: string; methods: M; events?: E }): Contract<M, E> {
  return { name: contract.name, methods: contract.methods, events: contract.events ?? ({} as E) };
}

export type MethodInput<C extends Contract, K extends keyof C['methods']> = z.input<C['methods'][K]['input']>;
export type MethodOutput<C extends Contract, K extends keyof C['methods']> = z.output<C['methods'][K]['output']>;
export type Client<C extends Contract> = { [K in keyof C['methods']]: (input: MethodInput<C, K>) => Promise<MethodOutput<C, K>> };

/** Typed calls over the bridge. Inputs are checked before sending and replies before they are trusted. */
export function createClient<C extends Contract>(contract: C, bridge: () => WivynBridge): Client<C> {
  const client: Record<string, (input: unknown) => Promise<unknown>> = {};
  for (const [name, spec] of Object.entries(contract.methods)) {
    client[name] = async input => {
      const parsed = spec.input.safeParse(input);
      if (!parsed.success) throw new VineError('invalid_input');
      const reply = spec.output.safeParse(await bridge().call(contract.name, name, parsed.data));
      if (!reply.success) throw new VineError('invalid_output');
      return reply.data;
    };
  }
  return client as Client<C>;
}

/** Narrows a channel event to one of this contract's events, or undefined. */
export function readEvent<C extends Contract, K extends keyof C['events'] & string>(contract: C, name: K, event: VineEvent): z.output<C['events'][K]> | undefined {
  if (event.vine !== contract.name || event.event !== name) return undefined;
  const parsed = contract.events[name]!.safeParse(event.payload);
  return parsed.success ? parsed.data as z.output<C['events'][K]> : undefined;
}

const VINE_ERROR = Symbol.for('wivyn.vine-error');

/**
 * An expected failure, sent across the channel as its code. Any other exception becomes `vine_failed` and its message
 * stays in the process that raised it. Branded rather than checked with `instanceof`, so a Vine loaded as its own
 * module copy is still recognised.
 */
export class VineError extends Error {
  readonly [VINE_ERROR] = true;
  constructor(readonly code: string) { super(code); }
}
export function errorCode(error: unknown, fallback = 'vine_failed'): string {
  const code = (error as { [VINE_ERROR]?: boolean; code?: unknown } | null)?.[VINE_ERROR] ? (error as { code: unknown }).code : undefined;
  return ErrorCodeSchema.safeParse(code).success ? code as string : fallback;
}

export type Handlers<C extends Contract> = { [K in keyof C['methods']]: (input: z.output<C['methods'][K]['input']>) => Promise<z.input<C['methods'][K]['output']>> };
/** The serving half of a contract: one entry point that validates input before the handler and output after it. */
export type Implementation = { readonly name: string; call(method: string, input: unknown): Promise<unknown> };

export function implement<C extends Contract>(contract: C, handlers: Handlers<C>): Implementation {
  return {
    name: contract.name,
    async call(method, input) {
      const spec = Object.hasOwn(contract.methods, method) ? contract.methods[method]! : undefined;
      if (!spec) throw new VineError('unknown_method');
      const parsed = spec.input.safeParse(input);
      if (!parsed.success) throw new VineError('invalid_input');
      const output = spec.output.safeParse(await (handlers as Record<string, (input: unknown) => Promise<unknown>>)[method]!(parsed.data));
      if (!output.success) throw new VineError('invalid_output');
      return output.data;
    },
  };
}
