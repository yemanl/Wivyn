import type { ConversationId, EntryId, Extension, Harness, HarnessOptions, HarnessSettings, ToolRegistration, Wrap } from '@earendil-works/pi-durable';
import type { Models } from '@earendil-works/pi-ai/models';
import type { MethodTable } from '@wivyn/protocol';
import type { RuntimeChannel } from './channels.js';

/**
 * `runtime/module.ts`: everything a core module is written with (ADR-0019). The core is a fixed set of modules; nothing is
 * loaded from the home at run time.
 */
export { defineDoc, defineDocFamily, defineTool, hook, section, type ConversationId } from '@earendil-works/pi-durable';
/** The context of a commit or read a Module makes on its own, outside a tool call: in a method, a timer or `start`. */
export { BACKGROUND_CONTEXT } from '@earendil-works/chord/context';
export { Type } from 'typebox';
export { z } from 'zod';
export { method, ModuleError } from '@wivyn/protocol';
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
 * A Pi Durable tool with Wivyn's metadata.
 * - `waitsOnOwner`: a call waits for the owner's answer, as `ask_owner` does, so subagents never get it.
 * - `mutatesState`: changes conversation or process state (`todo_write`, `plan_ready`, `process_kill`, `process_output`),
 *   so read-only `explore` subagents and raw plan checks do not treat `effect: 'none'` alone as side-effect-free.
 * - `allowInPlan`: predicate on arguments for tools whose read-only safety depends on arguments (`task` with `kind: 'explore'`).
 */
export type ModuleTool = ToolRegistration & {
  readonly effect?: Effect;
  readonly content?: ToolContent;
  readonly waitsOnOwner?: boolean;
  readonly mutatesState?: boolean;
  readonly allowInPlan?: (args: Record<string, unknown>) => boolean;
};
/** Wraps every installed tool with this effect, whichever Module registers it. */
export type EffectWrap = { readonly effect: Effect; wrap(tool: ModuleTool): ModuleTool };
/** Wraps every installed tool across all Modules, including deferred MCP tools (`control.addTools`) and resumed replays. */
export type AllWrap = { readonly all: true; wrap(tool: ModuleTool): ModuleTool };

/**
 * The apis Modules offer each other, by Module name. A Module with an `api` declares its type beside its code, so
 * `ctx.use(name)` is typed by the name alone and no Module imports another:
 * `declare module './module.js' { interface ModuleApis { notes: NotesApi } }`.
 */
export interface ModuleApis {}

/**
 * The points Modules contribute to, by point name, with what a contribution is. The Module that owns a point declares it
 * beside its code, the same way as an api: `declare module './module.js' { interface ContributionPoints { 'notes.tag': Tagger } }`.
 */
export interface ContributionPoints {}

export type PlacedInputSubmission = {
  readonly entry: EntryId;
  readonly status: 'placed' | 'done' | 'unanswered';
  readonly answer?: EntryId | undefined;
  readonly reason?: string | undefined;
};

export type PlacedSubmissions = {
  /** Placed `type: 'input'` submissions keyed by entry ID; establishes request boundaries and direct Pi settlement. */
  readonly inputs: ReadonlyMap<EntryId, PlacedInputSubmission>;
  /** Placed `type: 'write'` submissions; excluded from internalFeedback without creating request boundaries. */
  readonly writes: ReadonlySet<EntryId>;
};

export type ModuleContext = {
  /** The Wivyn home, `~/.wivyn` by default on Stable. */
  readonly home: string;
  /** The runtime data directory (`<dataDirectory>`, holding `wivyn.sqlite`, `modules/`, and `tool-output/`). */
  readonly dataDirectory?: string | undefined;
  /**
   * A built-in Module's instance-bound runtime folder (`<dataDirectory>/modules/<name>`, ADR-0020), known once its
   * factory has returned; the Module creates it when it needs it.
   */
  readonly directory: string;
  /** The active runtime channel (`stable`, `nightly`, `dev` or `uitest`), when launched under one. */
  readonly channel?: RuntimeChannel | undefined;
  /**
   * The current time in epoch milliseconds. Every time a Module reasons about (dates in the prompt, timestamps it
   * saves, durations it reports) comes from here, so tests and evaluations can run the core on a fake clock.
   */
  now(): number;
  /** The open Harness. Available once Runtime has opened it, before any `start`. */
  harness(): Harness;
  harnessSettings?(): HarnessSettings;
  /**
   * Placed `input` and `write` submissions recorded in Pi Durable's submissions table across `conversationIds`
   * (including ancestor conversations of a fork). Used to independently verify placed Pi submissions, establish
   * direct Pi input request boundaries, and resolve direct Pi settlement without relying solely on Admissions.
   */
  placedSubmissions?(conversationIds: readonly ConversationId[]): Promise<PlacedSubmissions>;
  /**
   * Another Module's `api`, typed by its name in `ModuleApis`; `unknown` for a Module that declares none there. Available
   * from `start` on, and in methods, hooks and tools.
   */
  use<N extends keyof ModuleApis>(name: N): ModuleApis[N];
  use(name: string): unknown;
  /** Whether another module is in the core, for one that works with it but does not need it (tests leave some out). */
  has(name: string): boolean;
  /** Send an event to the window as `{ module, event, payload }`. */
  emit(event: string, payload: unknown): void;
  /** An installed tool with its metadata, whichever Module registers it. */
  tool(name: string): ModuleTool | undefined;
  toolModule(name: string): { name: string; rootOnly: boolean } | undefined;
  /** Every installed tool with its metadata, in install order, for a Module that picks tools by what they do. */
  tools(): readonly ModuleTool[];
  /** Replace this Module's own registered tools in place (e.g. MCP hot-reload). */
  replaceTools(tools: readonly ModuleTool[]): void;
  /**
   * What every module contributes to `point` (see `Module.contributes`), in install order. Typed by the point's name in
   * `ContributionPoints`.
   */
  contributions<P extends keyof ContributionPoints>(point: P): readonly ContributionPoints[P][];
  contributions(point: string): readonly unknown[];
};

/** Harness options a Module supplies. `models` and `env` come from one Module each; every Module's `settings` merge. */
export type Provides = {
  readonly models?: () => Models;
  readonly env?: NonNullable<HarnessOptions['env']>;
  readonly settings?: () => HarnessSettings;
};

/**
 * A Module: a Pi Durable extension (the model half) plus methods, an `api` for other Modules, Harness options and a
 * lifecycle (the host half). Every core module has this shape (ADR-0019).
 */
export type Module = Omit<Extension<ModuleTool>, 'wraps'> & {
  /** Reserved for root-session tools and sections; enforcement belongs to the child-isolation slice. */
  readonly rootOnly?: boolean;
  readonly description?: string;
  readonly wraps?: readonly (Wrap<ModuleTool> | EffectWrap | AllWrap)[];
  readonly methods?: MethodTable;
  readonly api?: unknown;
  readonly provides?: Provides;
  /**
   * What this Module adds to points other Modules own, keyed by point, such as `conversations.input`, which adds to what the
   * model reads of the owner's messages. The owning Module declares the point in `ContributionPoints` and reads every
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
export type ModuleFactory = (context: ModuleContext) => Module | Promise<Module>;

/** Identity that types a Module module's default export: a Module, or a function of the context that returns one. */
// The factory overload comes first: a function has a `name` too, so it would also match a plain Module.
export function defineModule(factory: ModuleFactory): ModuleFactory;
export function defineModule(module: Module): Module;
export function defineModule(module: Module | ModuleFactory): Module | ModuleFactory {
  return module;
}

export const effectOf = (tool: ModuleTool | undefined): Effect => tool?.effect ?? 'unknown';

/** Whether `tool` is purely observational: changes neither files nor conversation/process state and never waits on the owner. */
export const isExploreSafe = (tool: ModuleTool | undefined): boolean =>
  Boolean(tool && effectOf(tool) === 'none' && !tool.waitsOnOwner && !tool.mutatesState);

/** Maximum character length for internal routine trigger messages (prompt + bounded event payload + instructions). */
export const ROUTINE_TRIGGER_MAX_MESSAGE_CHARS = 26_000;
