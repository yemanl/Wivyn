import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createModels } from '@earendil-works/pi-ai';
import { createRegistry, Harness, type Extension, type Wrap } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { invoke, VineError, VineNameSchema, type Call, type VineEvent } from '@wivyn/accord';
import { lockDataDirectory } from './lock.js';
import { effectOf, type Provides, type Vine, type VineContext, type VineFactory, type VineTool } from '@wivyn/vine';

export type TrellisOptions = {
  /** The Wivyn home, `~/.wivyn` by default. */
  readonly home: string;
  /** Holds `rings.sqlite` and the `engine.lock` that keeps a second Heartwood out. */
  readonly dataDirectory: string;
  /** The modules in install order: their sections render in this order, and they start in it. */
  readonly vines: readonly VineFactory[];
  /**
   * Modules left out by name, for tests and evaluations that compare a run without one. Not an owner setting: a
   * behaviour the owner can turn off is a setting of its own module (ADR-0019).
   */
  readonly off?: readonly string[];
  readonly onEvent?: (event: VineEvent) => void;
};

/**
 * The fixed core (ADR-0019): instantiate the modules once, install their Pi Durable parts into one registry, open the
 * Harness with the options they provide, start them, dispatch method calls and forward events. Nothing is loaded,
 * switched or replaced while it runs, and it holds no feature logic.
 */
export async function openTrellis({ home, dataDirectory, vines: factories, off = [], onEvent = () => {} }: TrellisOptions) {
  const release = await lockDataDirectory(dataDirectory);
  const registry = createRegistry<VineTool>();
  /** The modules, by name, in install order. */
  const modules = new Map<string, Vine>();
  const inflight = new Set<Promise<unknown>>();
  let harness: Harness | undefined;
  let defined = false;
  let closing: Promise<void> | undefined;

  function contextFor(self: () => string): VineContext {
    return {
      home,
      get directory() {
        if (!self()) throw new Error('directory_before_factory_returned');
        return join(home, 'vines', self());
      },
      harness() {
        if (!harness) throw new Error('harness_not_open');
        return harness;
      },
      use: ((name: string) => {
        if (!defined) throw new Error('use_before_start');
        const target = modules.get(name);
        if (!target) throw new VineError('unknown_vine');
        return target.api;
      }) as VineContext['use'],
      has: name => modules.has(name),
      emit(event, payload) {
        if (!closing) onEvent({ vine: self(), event, payload });
      },
      tool: name => registry.snapshot().tools().find(item => item.tool.name === name)?.tool,
      tools: () => registry.snapshot().tools().map(item => item.tool),
      contributions: ((point: string) => [...modules.values()].flatMap(vine => vine.contributes?.[point] !== undefined ? [vine.contributes[point]] : [])) as VineContext['contributions'],
    };
  }

  async function instantiate(factory: VineFactory) {
    let name = '';
    const vine = await factory(contextFor(() => name));
    if (!VineNameSchema.safeParse(vine?.name).success) throw new Error('invalid_vine_name');
    name = vine.name;
    return vine;
  }

  /** The one module that provides a Harness option; two that do are refused at open. */
  function provider<K extends keyof Provides>(key: K): Provides[K] | undefined {
    for (const vine of modules.values()) if (vine.provides?.[key]) return vine.provides[key];
    return undefined;
  }

  function checkFit() {
    const all = [...modules.values()];
    for (const key of ['models', 'env'] as const) if (all.filter(vine => vine.provides?.[key]).length > 1) throw new Error(`duplicate_${key}`);
    const tasks = all.flatMap(vine => (vine.tasks ?? []).map(task => task.definition.name));
    if (new Set(tasks).size !== tasks.length) throw new Error('duplicate_task');
  }

  /** A module's Pi Durable part. Effect wraps become name wraps over every module's tools with that effect. */
  function extensionOf(vine: Vine): Extension<VineTool> {
    const tools = [...modules.values()].flatMap(item => item.tools ?? []);
    const wraps: Wrap<VineTool>[] = (vine.wraps ?? []).flatMap(wrap => 'effect' in wrap
      ? tools.filter(tool => effectOf(tool) === wrap.effect).map(tool => ({ tool: tool.name, wrap: wrap.wrap }))
      : [wrap]);
    return {
      name: vine.name,
      ...(vine.tools ? { tools: vine.tools } : {}),
      ...(vine.sections ? { sections: vine.sections } : {}),
      ...(vine.hooks ? { hooks: vine.hooks } : {}),
      ...(vine.tasks ? { tasks: vine.tasks } : {}),
      ...(wraps.length ? { wraps } : {}),
    };
  }

  try {
    // Modules write their files under the home from the start, so a first run creates it.
    await mkdir(home, { recursive: true });
    for (const factory of factories) {
      const vine = await instantiate(factory);
      if (modules.has(vine.name)) throw new Error('duplicate_vine');
      if (off.includes(vine.name)) { await vine.stop?.(); continue; }
      modules.set(vine.name, vine);
    }
    checkFit();
    defined = true;
    for (const vine of modules.values()) registry.install(extensionOf(vine));
    const emptyModels = createModels();
    harness = await Harness.open(await openNodeSqliteStorage(resolve(dataDirectory, 'rings.sqlite')), {
      registry,
      models: () => provider('models')?.() ?? emptyModels,
      env: (target, ctx) => provider('env')?.(target, ctx),
      settings: () => Object.assign({}, ...[...modules.values()].map(vine => vine.provides?.settings?.() ?? {})),
      onReport: () => {},
    }, context);
    for (const vine of modules.values()) await vine.start?.();
    // Every module has started, so each may now work with the others, whatever the install order.
    for (const vine of modules.values()) await vine.ready?.();
  } catch (error) {
    for (const vine of [...modules.values()].reverse()) await Promise.resolve().then(() => vine.stop?.()).catch(() => {});
    await harness?.close(context);
    await release();
    throw error;
  }

  return {
    /** One method call from the channel; failures are `VineError` codes. */
    call({ vine, method, input }: Pick<Call, 'vine' | 'method' | 'input'>): Promise<unknown> {
      if (closing) return Promise.reject(new VineError('runtime_unavailable'));
      const target = modules.get(vine);
      if (!target) return Promise.reject(new VineError('unknown_vine'));
      const task = invoke(target.methods ?? {}, method, input);
      inflight.add(task);
      void task.catch(() => {}).finally(() => inflight.delete(task));
      return task;
    },
    /** The installed Pi Durable part of a module, as conversations see it. */
    extension: (name: string) => registry.snapshot().extension(name),
    /** Refuse new calls, let running ones finish, stop the modules in reverse, then close the Harness and unlock. */
    close() {
      closing ??= (async () => {
        await Promise.allSettled([...inflight]);
        for (const vine of [...modules.values()].reverse()) await Promise.resolve().then(() => vine.stop?.()).catch(() => {});
        await harness!.close(context);
        await release();
      })();
      return closing;
    },
  };
}
export type Trellis = Awaited<ReturnType<typeof openTrellis>>;
