import type { Extension, Harness, HarnessOptions, HarnessSettings, ToolRegistration, Wrap } from '@earendil-works/pi-durable';
import type { Models } from '@earendil-works/pi-ai/models';
import type { MethodTable } from '@wivyn/accord';

/**
 * What a tool may do to files. `files`: it writes only through the conversation's environment, so writes can be
 * observed. `none`: it never changes files. `unknown`, the default: anything, so turn changes stay conservative.
 */
export type Effect = 'none' | 'files' | 'unknown';
/** How the transcript shows a tool's output when it is neither a diff nor JSON. */
export type ToolContent = 'terminal' | 'file';
/** A Pi Durable tool with Wivyn's metadata. */
export type VineTool = ToolRegistration & { readonly effect?: Effect; readonly content?: ToolContent };
/** Wraps every installed tool with this effect, whichever Vine registers it, now or after a reload. */
export type EffectWrap = { readonly effect: Effect; wrap(tool: VineTool): VineTool };

export type VineContext = {
  /** The Wivyn home, `~/.wivyn` by default. */
  readonly home: string;
  /** A user Vine's own folder or file; a built-in Vine's is its name under `<home>/vines`. */
  readonly directory: string;
  /** The open Harness. Available once Trellis has opened it, before any `start`. */
  harness(): Harness;
  /** Another Vine's `api`. Available from `start` on, and in methods, hooks and tools. */
  use<T>(name: string): T;
  /** Send an event to the window as `{ vine, event, payload }`. */
  emit(event: string, payload: unknown): void;
  /** An installed tool with its metadata, whichever Vine registers it. */
  tool(name: string): VineTool | undefined;
};

/** Harness options a Vine supplies. `models` and `env` come from one Vine each; every Vine's `settings` merge. */
export type Provides = {
  readonly models?: () => Models;
  readonly env?: NonNullable<HarnessOptions['env']>;
  readonly settings?: () => HarnessSettings;
};

/**
 * A Vine: a Pi Durable extension (the model half) plus methods, an `api` for other Vines, Harness options and a
 * lifecycle (the host half). Built-in and user Vines share this one shape (ADR-0017).
 */
export type Vine = Omit<Extension<VineTool>, 'wraps'> & {
  readonly description?: string;
  readonly wraps?: readonly (Wrap<VineTool> | EffectWrap)[];
  readonly methods?: MethodTable;
  readonly api?: unknown;
  readonly provides?: Provides;
  start?(): void | Promise<void>;
  stop?(): void | Promise<void>;
};
export type VineFactory = (context: VineContext) => Vine | Promise<Vine>;

/** Identity that types a Vine module's default export. */
export function defineVine(factory: VineFactory): VineFactory {
  return factory;
}

export const effectOf = (tool: VineTool | undefined): Effect => tool?.effect ?? 'unknown';
