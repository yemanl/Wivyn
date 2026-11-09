import type { Extension, Harness, HarnessOptions, HarnessSettings, ToolRegistration, Wrap } from '@earendil-works/pi-durable';
import type { Models } from '@earendil-works/pi-ai/models';
import type { MethodTable } from '@wivyn/accord';

/**
 * `@wivyn/vine`: everything a core module is written with (ADR-0019). The core is a fixed set of modules; nothing is
 * loaded from the home at run time.
 */
export { defineDoc, defineDocFamily, defineTool, hook, section, type ConversationId } from '@earendil-works/pi-durable';
/** The context of a commit or read a Vine makes on its own, outside a tool call: in a method, a timer or `start`. */
export { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
export { Type } from '@earendil-works/pi-ai';
export { z } from 'zod';
export { method, VineError } from '@wivyn/accord';
export { promptFile } from './prompt-file.js';

/**
 * What a tool may do to files. `files`: it writes only through the conversation's environment, so writes can be
 * observed. `none`: it never changes files. `unknown`, the default: anything, so turn changes stay conservative.
 */
export type Effect = 'none' | 'files' | 'unknown';
/**
 * How the transcript shows a tool's output when it is neither a diff nor JSON. `search`: the output is what a search
 * found, one path or `path:line: text` per line, and the call's `pattern` argument is what it looked for.
 */
export type ToolContent = 'terminal' | 'file' | 'search';
/**
 * A Pi Durable tool with Wivyn's metadata. `waitsOnOwner`: a call waits for the owner's answer, as `ask_owner` does,
 * so work that runs on its own, such as a subagent, is not given the tool.
 */
export type VineTool = ToolRegistration & { readonly effect?: Effect; readonly content?: ToolContent; readonly waitsOnOwner?: boolean };
/** Wraps every installed tool with this effect, whichever Vine registers it, now or after a reload. */
export type EffectWrap = { readonly effect: Effect; wrap(tool: VineTool): VineTool };

/**
 * The apis Vines offer each other, by Vine name. A Vine with an `api` declares its type beside its code, so
 * `ctx.use(name)` is typed by the name alone and no Vine imports another:
 * `declare module '@wivyn/vine' { interface VineApis { notes: NotesApi } }`.
 */
export interface VineApis {}

/**
 * The points Vines contribute to, by point name, with what a contribution is. The Vine that owns a point declares it
 * beside its code, the same way as an api: `declare module '@wivyn/vine' { interface ContributionPoints { 'notes.tag': Tagger } }`.
 */
export interface ContributionPoints {}

export type VineContext = {
  /** The Wivyn home, `~/.wivyn` by default. */
  readonly home: string;
  /**
   * A user Vine's own folder or file. A built-in Vine's is `<home>/vines/<name>`, known once its factory has returned;
   * the Vine creates it when it needs it.
   */
  readonly directory: string;
  /** The open Harness. Available once Trellis has opened it, before any `start`. */
  harness(): Harness;
  /**
   * Another Vine's `api`, typed by its name in `VineApis`; `unknown` for a Vine that declares none there. Available
   * from `start` on, and in methods, hooks and tools.
   */
  use<N extends keyof VineApis>(name: N): VineApis[N];
  use(name: string): unknown;
  /** Whether another module is in the core, for one that works with it but does not need it (tests leave some out). */
  has(name: string): boolean;
  /** Send an event to the window as `{ vine, event, payload }`. */
  emit(event: string, payload: unknown): void;
  /** An installed tool with its metadata, whichever Vine registers it. */
  tool(name: string): VineTool | undefined;
  /** Every installed tool with its metadata, in install order, for a Vine that picks tools by what they do. */
  tools(): readonly VineTool[];
  /**
   * What every module contributes to `point` (see `Vine.contributes`), in install order. Typed by the point's name in
   * `ContributionPoints`.
   */
  contributions<P extends keyof ContributionPoints>(point: P): readonly ContributionPoints[P][];
  contributions(point: string): readonly unknown[];
};

/** Harness options a Vine supplies. `models` and `env` come from one Vine each; every Vine's `settings` merge. */
export type Provides = {
  readonly models?: () => Models;
  readonly env?: NonNullable<HarnessOptions['env']>;
  readonly settings?: () => HarnessSettings;
};

/**
 * A Vine: a Pi Durable extension (the model half) plus methods, an `api` for other Vines, Harness options and a
 * lifecycle (the host half). Every core module has this shape (ADR-0019).
 */
export type Vine = Omit<Extension<VineTool>, 'wraps'> & {
  readonly description?: string;
  readonly wraps?: readonly (Wrap<VineTool> | EffectWrap)[];
  readonly methods?: MethodTable;
  readonly api?: unknown;
  readonly provides?: Provides;
  /**
   * What this Vine adds to points other Vines own, keyed by point, such as `conversations.input`, which adds to what the
   * model reads of the owner's messages. The owning Vine declares the point in `ContributionPoints` and reads every
   * contribution with `ctx.contributions(point)`, so neither cares which starts first.
   */
  readonly contributes?: { readonly [P in keyof ContributionPoints]?: ContributionPoints[P] } & Readonly<Record<string, unknown>>;
  start?(): void | Promise<void>;
  /**
   * Called once every module has started. Work that needs other modules running goes here, such as resuming saved runs,
   * so it never depends on the install order.
   */
  ready?(): void | Promise<void>;
  stop?(): void | Promise<void>;
};
export type VineFactory = (context: VineContext) => Vine | Promise<Vine>;

/** Identity that types a Vine module's default export: a Vine, or a function of the context that returns one. */
// The factory overload comes first: a function has a `name` too, so it would also match a plain Vine.
export function defineVine(factory: VineFactory): VineFactory;
export function defineVine(vine: Vine): Vine;
export function defineVine(vine: Vine | VineFactory): Vine | VineFactory {
  return vine;
}

export const effectOf = (tool: VineTool | undefined): Effect => tool?.effect ?? 'unknown';
