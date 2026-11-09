import { z } from 'zod';
import { ErrorCodeSchema, type ModuleEvent, type Transport } from './envelope.js';

export type MethodSpec = { input: z.ZodType; output: z.ZodType };
export type Methods = Record<string, MethodSpec>;
export type Events = Record<string, z.ZodType>;
/** A Module's public surface, shared by the Module that implements it and the screens that call it. */
export type Contract<M extends Methods = Methods, E extends Events = Events> = { readonly name: string; readonly methods: M; readonly events: E };

export function defineContract<const M extends Methods, const E extends Events = Record<never, never>>(contract: { name: string; methods: M; events?: E }): Contract<M, E> {
  return { name: contract.name, methods: contract.methods, events: contract.events ?? ({} as E) };
}

export type MethodInput<C extends Contract, K extends keyof C['methods']> = z.input<C['methods'][K]['input']>;
export type MethodOutput<C extends Contract, K extends keyof C['methods']> = z.output<C['methods'][K]['output']>;
export type EventPayload<C extends Contract, K extends keyof C['events']> = z.output<C['events'][K]>;
export type Client<C extends Contract> = { [K in keyof C['methods']]: (input: MethodInput<C, K>) => Promise<MethodOutput<C, K>> };

/** Typed calls over a transport. Inputs are checked before sending and replies before they are trusted. */
export function createClient<C extends Contract>(contract: C, transport: () => Transport): Client<C> {
  const client: Record<string, (input: unknown) => Promise<unknown>> = {};
  for (const [name, spec] of Object.entries(contract.methods)) {
    client[name] = async input => {
      const parsed = spec.input.safeParse(input);
      if (!parsed.success) throw new ModuleError('invalid_input');
      const reply = spec.output.safeParse(await transport().call(contract.name, name, parsed.data));
      if (!reply.success) throw new ModuleError('invalid_output');
      return reply.data;
    };
  }
  return client as Client<C>;
}

/** Narrows a channel event to one of this contract's events, or undefined. */
export function readEvent<C extends Contract, K extends keyof C['events'] & string>(contract: C, name: K, event: ModuleEvent): EventPayload<C, K> | undefined {
  if (event.module !== contract.name || event.event !== name) return undefined;
  const parsed = contract.events[name]!.safeParse(event.payload);
  return parsed.success ? parsed.data as EventPayload<C, K> : undefined;
}

const VINE_ERROR = Symbol.for('wivyn.module-error');

/**
 * An expected failure, sent across the channel as its code. Any other exception becomes `module_failed` and its message
 * stays in the process that raised it. Branded rather than checked with `instanceof`, so a Module loaded as its own
 * module copy is still recognised.
 */
export class ModuleError extends Error {
  readonly [VINE_ERROR] = true;
  constructor(readonly code: string) { super(code); }
}
export function errorCode(error: unknown, fallback = 'module_failed'): string {
  const code = (error as { [VINE_ERROR]?: boolean; code?: unknown } | null)?.[VINE_ERROR] ? (error as { code: unknown }).code : undefined;
  return ErrorCodeSchema.safeParse(code).success ? code as string : fallback;
}

export type Handlers<C extends Contract> = { [K in keyof C['methods']]: (input: z.output<C['methods'][K]['input']>) => Promise<z.input<C['methods'][K]['output']>> };

/** One served method: its schemas and the handler that runs between them. */
export type Method = { readonly input: z.ZodType; readonly output: z.ZodType; handle(input: never): Promise<unknown> };
export type MethodTable = Readonly<Record<string, Method>>;

/** A method of a Module without a shared contract: input is parsed before `handle`, its result after. */
export function method<I extends z.ZodType, O extends z.ZodType>(input: I, output: O, handle: (input: z.output<I>) => Promise<z.input<O>>): Method {
  return { input, output, handle };
}

/** The method table for a shared contract; every method must have a handler. */
export function serve<C extends Contract>(contract: C, handlers: Handlers<C>): MethodTable {
  return Object.fromEntries(Object.entries(contract.methods).map(([name, spec]) => [name, { ...spec, handle: handlers[name]! as Method['handle'] }]));
}

/** Run one method: `unknown_method`, `invalid_input` and `invalid_output` are the table's own failures. */
export async function invoke(methods: MethodTable, name: string, input: unknown): Promise<unknown> {
  const target = Object.hasOwn(methods, name) ? methods[name]! : undefined;
  if (!target) throw new ModuleError('unknown_method');
  const parsed = target.input.safeParse(input);
  if (!parsed.success) throw new ModuleError('invalid_input');
  const output = target.output.safeParse(await (target.handle as (input: unknown) => Promise<unknown>)(parsed.data));
  if (!output.success) throw new ModuleError('invalid_output');
  return output.data;
}

/** The serving half of a contract outside the core, such as Main's `desktop` Module or a preview. */
export type Implementation = { readonly name: string; call(method: string, input: unknown): Promise<unknown> };

export function implement<C extends Contract>(contract: C, handlers: Handlers<C>): Implementation {
  const methods = serve(contract, handlers);
  return { name: contract.name, call: (name, input) => invoke(methods, name, input) };
}
