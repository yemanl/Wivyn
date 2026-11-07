import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createModels } from '@earendil-works/pi-ai';
import { createRegistry, Harness, type Extension, type Wrap } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { invoke, serve, trellis as trellisContract, VineError, VineNameSchema, type Call, type VineEvent, type VineStatus } from '@wivyn/accord';
import { lockDataDirectory } from './lock.js';
import { importUserVine, scanUserVines, type UserVineSource } from './user-vines.js';
import { effectOf, type Provides, type Vine, type VineContext, type VineFactory, type VineTool } from '@wivyn/vine';


/** What a Vine adds, by name: the window lists it, and offers to run a method that takes no input. */
function partsOf(vine: Vine): Pick<VineStatus, 'tools' | 'sections' | 'hooks' | 'methods'> {
  return {
    tools: (vine.tools ?? []).map(tool => ({ name: tool.name, effect: effectOf(tool) })),
    sections: (vine.sections ?? []).map(section => section.key),
    hooks: (vine.hooks ?? []).flatMap(hook => Object.keys(hook.handlers).map(handler => `${hook.task}.${handler}`)),
    methods: Object.entries(vine.methods ?? {}).map(([name, method]) => ({ name, bare: method.input.safeParse({}).success })),
  };
}
export type TrellisOptions = {
  /** The Wivyn home; user Vines load from its `extensions` folder. */
  readonly home: string;
  /** Holds `rings.sqlite` and the `engine.lock` that keeps a second Heartwood out. */
  readonly dataDirectory: string;
  /** Built-in Vines in install order: their sections render in this order, and they start in it. */
  readonly vines: readonly VineFactory[];
  /** Load `~/.wivyn/extensions` and reload it on change. */
  readonly userVines?: boolean;
  readonly onEvent?: (event: VineEvent) => void;
};

type Loaded = { readonly vine: Vine; readonly source: VineStatus['source']; readonly key: string; readonly digest?: string; stopped: boolean };

const USER_POLL_MS = 750;

/**
 * The only host (ADR-0017). Trellis loads Vines, installs their extension parts into one registry, opens the Harness
 * with the options they provide, starts them, dispatches method calls, forwards events and hot-replaces user Vines.
 * It holds no feature logic.
 */
export async function openTrellis({ home, dataDirectory, vines: factories, userVines = true, onEvent = () => {} }: TrellisOptions) {
  const release = await lockDataDirectory(dataDirectory);
  const extensions = join(home, 'extensions');
  const registry = createRegistry<VineTool>();
  const loaded = new Map<string, Loaded>();
  /** User Vines that failed, by entry, with the digest that failed: an unchanged file is not retried. */
  const failures = new Map<string, string>();
  const inflight = new Set<Promise<unknown>>();
  let harness: Harness | undefined;
  let defined = false;
  let closing: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let userQueue = Promise.resolve();

  function contextFor(directory: string, self: () => string): VineContext {
    return {
      home,
      directory,
      harness() {
        if (!harness) throw new Error('harness_not_open');
        return harness;
      },
      use<T>(name: string) {
        if (!defined) throw new Error('use_before_start');
        const target = loaded.get(name);
        if (!target) throw new VineError('unknown_vine');
        return target.vine.api as T;
      },
      emit(event, payload) {
        if (!closing) onEvent({ vine: self(), event, payload });
      },
      tool: name => registry.snapshot().tools().find(item => item.tool.name === name)?.tool,
    };
  }

  async function instantiate(exported: Vine | VineFactory, directory: string) {
    let name = '';
    const vine = typeof exported === 'function' ? await exported(contextFor(directory, () => name)) : exported;
    if (!VineNameSchema.safeParse(vine?.name).success) throw new Error('invalid_vine_name');
    name = vine.name;
    return vine;
  }

  function provider<K extends keyof Provides>(key: K): Provides[K] | undefined {
    for (const item of loaded.values()) if (item.vine.provides?.[key]) return item.vine.provides[key];
    return undefined;
  }

  /** Throws when `vine` would take a loaded Vine's name, or a Harness option another Vine provides. */
  function checkAdmission(vine: Vine, replacing?: Loaded) {
    const others = [...loaded.values()].filter(item => item !== replacing);
    if (others.some(item => item.vine.name === vine.name)) throw new Error('duplicate_vine');
    for (const key of ['models', 'env'] as const) if (vine.provides?.[key] && others.some(item => item.vine.provides?.[key])) throw new Error(`duplicate_${key}`);
  }

  function admit(vine: Vine, item: Omit<Loaded, 'vine' | 'stopped'>) {
    checkAdmission(vine);
    loaded.set(vine.name, { vine, ...item, stopped: false });
  }

  /** The extension part of a Vine. Effect wraps become name wraps over every tool installed now. */
  function extensionOf(vine: Vine): Extension<VineTool> {
    const tools = [...loaded.values()].flatMap(item => item.vine.tools ?? []);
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

  /** Publish every installed Vine again, so effect wraps follow the tools that came or went. */
  function publish() {
    for (const item of loaded.values()) registry.install(extensionOf(item.vine));
  }

  /** Once per instantiated Vine, started or not: it releases what its factory or `start` acquired. */
  async function stop(item: Loaded) {
    if (item.stopped) return;
    item.stopped = true;
    await item.vine.stop?.();
  }

  async function unload(item: Loaded) {
    loaded.delete(item.vine.name);
    try { await stop(item); } finally { registry.uninstall(extensionOf(item.vine)); publish(); }
  }

  /** Bring `~/.wivyn/extensions` in line with the loaded user Vines: replace changed ones, drop removed ones. */
  async function syncUserVines() {
    const sources = await scanUserVines(extensions);
    const users = () => [...loaded.values()].filter(item => item.source === 'user');
    for (const item of users()) if (!sources.some(source => source.key === item.key)) await unload(item);
    for (const key of failures.keys()) if (!sources.some(source => source.key === key)) failures.delete(key);
    for (const source of sources) {
      const current = users().find(item => item.key === source.key);
      if (current?.digest === source.digest || failures.get(source.key) === source.digest) continue;
      await replaceUserVine(source, current);
    }
  }

  /**
   * Load a user Vine, replacing `current`. A version that fails to import, instantiate or fit keeps `current` running;
   * one that fails to start is unloaded.
   */
  async function replaceUserVine(source: UserVineSource, current?: Loaded) {
    let vine: Vine | undefined;
    try {
      vine = await instantiate(await importUserVine(source), source.directory);
      checkAdmission(vine, current);
    } catch {
      await Promise.resolve().then(() => vine?.stop?.()).catch(() => {});
      failures.set(source.key, source.digest);
      return;
    }
    failures.delete(source.key);
    if (current) await unload(current);
    admit(vine, { source: 'user', key: source.key, digest: source.digest });
    const item = loaded.get(vine.name)!;
    publish();
    if (harness) await startUser(item);
  }

  /** A user Vine whose `start` throws is unloaded and listed as failed. */
  async function startUser(item: Loaded) {
    try { await item.vine.start?.(); } catch {
      await unload(item).catch(() => {});
      failures.set(item.key, item.digest ?? '');
    }
  }

  function statuses(): VineStatus[] {
    const listed = [...loaded.values()].map(({ vine, source, key }): VineStatus => ({
      name: vine.name, description: vine.description ?? '', source, ...partsOf(vine),
      ...failures.has(key) ? { status: 'failed', error: '新版本没有加载成功，仍在运行上一版。' } : { status: 'loaded' },
    }));
    const failed = [...failures.keys()].filter(key => ![...loaded.values()].some(item => item.key === key)).map((key): VineStatus =>
      ({ name: key, description: '', source: 'user', status: 'failed', error: 'Vine 没有加载：检查默认导出、名称（小写，不与已有 Vine 重名）和 start。', tools: [], sections: [], hooks: [], methods: [] }));
    return [...listed, ...failed];
  }

  const host: Vine = {
    name: 'trellis',
    description: 'The host: lists every Vine and whether it loaded.',
    methods: serve(trellisContract, { vines: async () => statuses() }),
  };

  try {
    await mkdir(extensions, { recursive: true, mode: 0o700 });
    admit(host, { source: 'built-in', key: host.name });
    for (const factory of factories) {
      const vine = await instantiate(factory, home);
      admit(vine, { source: 'built-in', key: vine.name });
    }
    defined = true;
    if (userVines) await syncUserVines();
    publish();
    const emptyModels = createModels();
    harness = await Harness.open(await openNodeSqliteStorage(resolve(dataDirectory, 'rings.sqlite')), {
      registry,
      models: () => provider('models')?.() ?? emptyModels,
      env: (target, ctx) => provider('env')?.(target, ctx),
      settings: () => Object.assign({}, ...[...loaded.values()].map(item => item.vine.provides?.settings?.() ?? {})),
      onReport: () => {},
    }, context);
    for (const item of [...loaded.values()]) {
      if (item.source === 'built-in') await item.vine.start?.();
      else await startUser(item);
    }
    if (userVines) {
      timer = setInterval(() => { userQueue = userQueue.then(() => closing ? undefined : syncUserVines()).catch(() => {}); }, USER_POLL_MS);
      timer.unref();
    }
  } catch (error) {
    for (const item of [...loaded.values()].reverse()) await stop(item).catch(() => {});
    await harness?.close(context);
    await release();
    throw error;
  }

  return {
    /** One method call from the channel; failures are `VineError` codes. */
    call({ vine, method, input }: Pick<Call, 'vine' | 'method' | 'input'>): Promise<unknown> {
      if (closing) return Promise.reject(new VineError('runtime_unavailable'));
      const target = loaded.get(vine);
      if (!target) return Promise.reject(new VineError('unknown_vine'));
      const task = invoke(target.vine.methods ?? {}, method, input);
      inflight.add(task);
      void task.catch(() => {}).finally(() => inflight.delete(task));
      return task;
    },
    /** Load `~/.wivyn/extensions` now instead of at the next poll. */
    syncUserVines: () => { const task = userQueue.then(() => closing ? undefined : syncUserVines()); userQueue = task.catch(() => {}); return task; },
    vines: statuses,
    /** The installed extension part of a Vine, as conversations see it. */
    extension: (name: string) => registry.snapshot().extension(name),
    /** Refuse new calls, let running ones finish, stop the Vines in reverse, then close the Harness and unlock. */
    close() {
      closing ??= (async () => {
        clearInterval(timer);
        await userQueue;
        await Promise.allSettled([...inflight]);
        for (const item of [...loaded.values()].reverse()) await stop(item).catch(() => {});
        await harness!.close(context);
        await release();
      })();
      return closing;
    },
  };
}
export type Trellis = Awaited<ReturnType<typeof openTrellis>>;
