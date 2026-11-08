import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createModels } from '@earendil-works/pi-ai';
import { createRegistry, Harness, type Extension, type Wrap } from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { invoke, serve, trellis as trellisContract, VineError, VineNameSchema, type Call, type VineEvent, type VineStatus } from '@wivyn/accord';
import { lockDataDirectory } from './lock.js';
import { readSwitches, writeSwitches } from './switches.js';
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
  /** The Wivyn home: user Vines load from its `extensions` folder, the owner's switches from its `vines.json`. */
  readonly home: string;
  /** Holds `rings.sqlite` and the `engine.lock` that keeps a second Heartwood out. */
  readonly dataDirectory: string;
  /** Built-in Vines in install order: their sections render in this order, and they start in it. */
  readonly vines: readonly VineFactory[];
  /** Load `~/.wivyn/extensions` and reload it on change. */
  readonly userVines?: boolean;
  readonly onEvent?: (event: VineEvent) => void;
};

/** One Vine Trellis knows, running or not. */
type Entry = {
  /** The latest instance. While the Vine is off it is kept, stopped, for its name, description and parts. */
  vine: Vine;
  readonly source: VineStatus['source'];
  /** A built-in Vine's name; a user Vine's entry in `~/.wivyn/extensions`. */
  readonly key: string;
  readonly digest?: string;
  /** A fresh instance, for turning the Vine on again after `stop` released the last one. */
  readonly revive: () => Promise<Vine>;
  running: boolean;
  stopped: boolean;
  /** Why it could not be turned on. It stays off until its file changes or the owner switches it. */
  error?: string;
};

/** How often the extensions folder and `vines.json` are read for changes. */
const POLL_MS = 750;

/**
 * The only host (ADR-0017). Trellis loads Vines, installs the running ones' extension parts into one registry, opens
 * the Harness with the options they provide, starts and stops them as the owner switches them, dispatches method calls,
 * forwards events and hot-replaces user Vines. It holds no feature logic.
 */
export async function openTrellis({ home, dataDirectory, vines: factories, userVines = true, onEvent = () => {} }: TrellisOptions) {
  const release = await lockDataDirectory(dataDirectory);
  const extensions = join(home, 'extensions');
  const registry = createRegistry<VineTool>();
  /** Every Vine Trellis knows, by name, in install order: Trellis, the built-in Vines, then the owner's. */
  const entries = new Map<string, Entry>();
  /** The running Vines, in the order they started. */
  const loaded = new Map<string, Entry>();
  /** User Vines whose newest version failed to load, by entry, with its digest: an unchanged file is not retried. */
  const failures = new Map<string, string>();
  const inflight = new Set<Promise<unknown>>();
  let switchedOff = new Set<string>();
  let harness: Harness | undefined;
  let defined = false;
  let closing: Promise<void> | undefined;
  let timer: NodeJS.Timeout | undefined;
  let queue = Promise.resolve();

  function contextFor(directory: (name: string) => string, self: () => string): VineContext {
    return {
      home,
      get directory() { return directory(self()); },
      harness() {
        if (!harness) throw new Error('harness_not_open');
        return harness;
      },
      use: ((name: string) => {
        if (!defined) throw new Error('use_before_start');
        const target = loaded.get(name);
        if (!target) throw new VineError(entries.has(name) ? 'vine_off' : 'unknown_vine');
        return target.vine.api;
      }) as VineContext['use'],
      has: name => loaded.has(name),
      emit(event, payload) {
        if (!closing) onEvent({ vine: self(), event, payload });
      },
      tool: name => registry.snapshot().tools().find(item => item.tool.name === name)?.tool,
      tools: () => registry.snapshot().tools().map(item => item.tool),
      contributions: ((point: string) => [...entries.values()].flatMap(entry => loaded.has(entry.vine.name) && entry.vine.contributes?.[point] !== undefined ? [entry.vine.contributes[point]] : [])) as VineContext['contributions'],
    };
  }

  /** A built-in Vine's directory is its name under `<home>/vines`, known once its factory has returned. */
  function builtInDirectory(name: string) {
    if (!name) throw new Error('directory_before_factory_returned');
    return join(home, 'vines', name);
  }

  async function instantiate(exported: Vine | VineFactory, directory: (name: string) => string) {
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

  /** Only a built-in Vine can be essential: the owner can always turn off what they added. */
  const essential = (entry: Entry) => entry.source === 'built-in' && entry.vine.essential === true;

  /** Throws when `vine` would provide a Harness option or a task that a running Vine other than `replacing` does. */
  function checkFit(vine: Vine, replacing?: Entry) {
    const others = [...loaded.values()].filter(item => item !== replacing).map(item => item.vine);
    for (const key of ['models', 'env'] as const) if (vine.provides?.[key] && others.some(other => other.provides?.[key])) throw new Error(`duplicate_${key}`);
    const tasks = new Set(others.flatMap(other => (other.tasks ?? []).map(task => task.definition.name)));
    if ((vine.tasks ?? []).some(task => tasks.has(task.definition.name))) throw new Error('duplicate_task');
  }

  /** The extension part of a Vine. Effect wraps become name wraps over every tool running now. */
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

  /**
   * Make the registry hold exactly the running Vines, in install order, so a Vine turned on again takes its old place
   * in the prompt. Every one is installed again, so effect wraps follow the tools that came or went.
   */
  function publish() {
    const next = [...entries.values()].filter(entry => entry.running).map(entry => extensionOf(entry.vine));
    const installed = registry.snapshot().installed();
    let kept = 0;
    while (kept < Math.min(next.length, installed.length) && installed[kept]!.name === next[kept]!.name) kept++;
    for (const extension of installed.slice(kept)) registry.uninstall(extension);
    for (const extension of next) registry.install(extension);
  }

  /** Once per instance, started or not: it releases what its factory or `start` acquired. */
  async function stop(entry: Entry) {
    if (entry.stopped) return;
    entry.stopped = true;
    await entry.vine.stop?.();
  }

  function failure(entry: Entry, error: unknown) {
    const retry = entry.source === 'user' ? '修改文件后会重试。' : '关掉再打开可以重试。';
    const code = error instanceof Error ? error.message : '';
    return code.startsWith('duplicate_') ? `没有开启：与正在运行的 Vine 冲突（${code}）。${retry}` : `没有开启：加载或 start 失败。${retry}`;
  }

  /**
   * Turn one Vine on: a fresh instance when the last one was stopped, installed and, once the Harness is open, started.
   * False when it failed; it then stays off with the reason. A built-in Vine that fails before the Harness opens stops
   * Heartwood instead.
   */
  async function wake(entry: Entry): Promise<boolean> {
    try {
      if (entry.stopped) {
        const vine = await entry.revive();
        if (vine.name !== entry.vine.name) { await Promise.resolve().then(() => vine.stop?.()).catch(() => {}); throw new Error('renamed_vine'); }
        entry.vine = vine;
        entry.stopped = false;
      }
      checkFit(entry.vine);
    } catch (error) {
      if (entry.source === 'built-in' && !harness) throw error;
      entry.error = failure(entry, error);
      return false;
    }
    entry.running = true;
    loaded.set(entry.vine.name, entry);
    publish();
    return harness ? start(entry) : true;
  }

  /**
   * Start a running Vine and, unless the others are starting too (`together`), tell it they run. One whose `start`
   * throws is turned off with the reason.
   */
  async function start(entry: Entry, { together = false } = {}): Promise<boolean> {
    try { await entry.vine.start?.(); } catch (error) {
      await sleep(entry, { started: false });
      entry.error = failure(entry, error);
      return false;
    }
    return together || ready(entry);
  }

  /** Tell a started Vine every other one runs. One whose `ready` throws is turned off with the reason. */
  async function ready(entry: Entry): Promise<boolean> {
    try { await entry.vine.ready?.(); return true; } catch (error) {
      await sleep(entry);
      entry.error = failure(entry, error);
      return false;
    }
  }

  /**
   * Turn one running Vine off: retire it unless its `start` failed, then stop it and uninstall it. A `retire` or `stop`
   * that throws leaves it off all the same.
   */
  async function sleep(entry: Entry, { started = true } = {}) {
    if (started && harness) await Promise.resolve().then(() => entry.vine.retire?.()).catch(() => {});
    loaded.delete(entry.vine.name);
    entry.running = false;
    await stop(entry).catch(() => {});
    publish();
  }

  /**
   * The Vines that should run: the essential ones, and the rest unless the owner switched them off or they failed;
   * then, until nothing changes, without those whose required Vines will not run.
   */
  function wanted(): Set<string> {
    const names = new Set([...entries.values()].filter(entry => essential(entry) || (!entry.error && !switchedOff.has(entry.vine.name))).map(entry => entry.vine.name));
    for (let changed = true; changed;) {
      changed = false;
      for (const name of names) {
        if (!(entries.get(name)!.vine.requires ?? []).every(required => names.has(required))) { names.delete(name); changed = true; }
      }
    }
    return names;
  }

  /**
   * Bring the running Vines in line with `wanted`: turn off those that should not run, newest first, then turn on
   * those that should, each after the Vines it requires. Instances that stay off are stopped.
   */
  async function arrange(): Promise<void> {
    const want = wanted();
    for (const entry of [...loaded.values()].reverse()) if (!want.has(entry.vine.name)) await sleep(entry);
    let failed = false;
    for (let woke = true; woke;) {
      woke = false;
      for (const entry of entries.values()) {
        if (entry.running || entry.error || !want.has(entry.vine.name)) continue;
        if (!(entry.vine.requires ?? []).every(required => loaded.has(required))) continue;
        if (await wake(entry)) woke = true; else failed = true;
      }
    }
    for (const entry of entries.values()) if (!entry.running) await stop(entry).catch(() => {});
    // A Vine that failed takes the Vines that require it off with it.
    if (failed) await arrange();
  }

  /** Forget a user Vine whose file is gone or replaced. */
  async function forget(entry: Entry) {
    if (entry.running) await sleep(entry); else await stop(entry);
    entries.delete(entry.vine.name);
  }

  /** Bring the user Vines in line with `~/.wivyn/extensions`: replace changed ones, forget removed ones. */
  async function refreshUserVines() {
    const sources = await scanUserVines(extensions);
    const users = () => [...entries.values()].filter(entry => entry.source === 'user');
    for (const entry of users()) if (!sources.some(source => source.key === entry.key)) await forget(entry);
    for (const key of failures.keys()) if (!sources.some(source => source.key === key)) failures.delete(key);
    for (const source of sources) {
      const current = users().find(entry => entry.key === source.key);
      if (current?.digest === source.digest || failures.get(source.key) === source.digest) continue;
      await replaceUserVine(source, current);
    }
  }

  /**
   * Load a new version of a user Vine in place of `current`. A version that fails to import or instantiate, takes
   * another Vine's name, or would not fit beside the running Vines leaves `current` as it is.
   */
  async function replaceUserVine(source: UserVineSource, current?: Entry) {
    const load = async () => instantiate(await importUserVine(source), () => source.directory);
    let vine: Vine | undefined;
    try {
      vine = await load();
      const holder = entries.get(vine.name);
      if (holder && holder !== current) throw new Error('duplicate_vine');
      if (!switchedOff.has(vine.name)) checkFit(vine, current);
    } catch {
      await Promise.resolve().then(() => vine?.stop?.()).catch(() => {});
      failures.set(source.key, source.digest);
      return;
    }
    failures.delete(source.key);
    if (current) await forget(current);
    entries.set(vine.name, { vine, source: 'user', key: source.key, digest: source.digest, revive: load, running: false, stopped: false });
  }

  /** Read `vines.json` and, when enabled, the extensions folder, then arrange. */
  async function reload() {
    const off = await readSwitches(home);
    if (off) switchedOff = new Set(off);
    if (userVines) await refreshUserVines();
    await arrange();
  }

  /** Turn a Vine on or off for good: `vines.json` remembers it. */
  async function toggle({ name, on }: { name: string; on: boolean }) {
    const entry = entries.get(name);
    if (!entry) throw new VineError('unknown_vine');
    if (essential(entry)) throw new VineError('essential_vine');
    const off = new Set(switchedOff);
    if (on) off.delete(name); else off.add(name);
    await writeSwitches(home, off);
    switchedOff = off;
    delete entry.error;
    await arrange();
    return null;
  }

  function statuses(): VineStatus[] {
    const listed = [...entries.values()].map((entry): VineStatus => {
      const { vine, source, key, running } = entry;
      const failed = entry.error ?? (failures.has(key) ? (running ? '新版本没有加载成功，仍在运行上一版。' : '新版本没有加载成功。') : undefined);
      return {
        name: vine.name, description: vine.description ?? '', source, ...partsOf(vine),
        off: !essential(entry) && switchedOff.has(vine.name), switchable: !essential(entry), requires: [...vine.requires ?? []],
        ...failed ? { status: 'failed', error: failed } : { status: running ? 'loaded' : 'off' },
      };
    });
    const failed = [...failures.keys()].filter(key => ![...entries.values()].some(entry => entry.key === key)).map((key): VineStatus => ({
      name: key, description: '', source: 'user', status: 'failed', error: 'Vine 没有加载：检查默认导出、名称（小写，不与已有 Vine 重名）和 start。',
      off: false, switchable: false, requires: [], tools: [], sections: [], hooks: [], methods: [],
    }));
    return [...listed, ...failed];
  }

  /** Run one change to the Vines after the ones before it, and tell the window when the list changed. */
  function serial<T>(task: () => Promise<T>): Promise<T> {
    const run = queue.then(async () => {
      const before = JSON.stringify(statuses());
      try { return await task(); } finally {
        if (!closing && JSON.stringify(statuses()) !== before) onEvent({ vine: 'trellis', event: 'changed', payload: {} });
      }
    });
    queue = run.then(() => {}, () => {});
    return run;
  }

  const host: Vine = {
    name: 'trellis',
    description: 'The host: lists every Vine, and turns them on and off.',
    essential: true,
    methods: serve(trellisContract, { vines: async () => statuses(), switch: input => serial(() => toggle(input)) }),
  };

  try {
    await mkdir(extensions, { recursive: true, mode: 0o700 });
    entries.set(host.name, { vine: host, source: 'built-in', key: host.name, revive: async () => host, running: false, stopped: false });
    for (const factory of factories) {
      const vine = await instantiate(factory, builtInDirectory);
      if (entries.has(vine.name)) throw new Error('duplicate_vine');
      entries.set(vine.name, { vine, source: 'built-in', key: vine.name, revive: () => instantiate(factory, builtInDirectory), running: false, stopped: false });
    }
    defined = true;
    await reload();
    const emptyModels = createModels();
    harness = await Harness.open(await openNodeSqliteStorage(resolve(dataDirectory, 'rings.sqlite')), {
      registry,
      models: () => provider('models')?.() ?? emptyModels,
      env: (target, ctx) => provider('env')?.(target, ctx),
      settings: () => Object.assign({}, ...[...loaded.values()].map(item => item.vine.provides?.settings?.() ?? {})),
      onReport: () => {},
    }, context);
    let failed = false;
    for (const entry of [...loaded.values()]) {
      if (entry.source === 'built-in') await entry.vine.start?.();
      else if (!await start(entry, { together: true })) failed = true;
    }
    // Every Vine has started, so each may now work with the others, whatever the install order.
    for (const entry of [...loaded.values()]) {
      if (entry.source === 'built-in') await entry.vine.ready?.();
      else if (!await ready(entry)) failed = true;
    }
    if (failed) await arrange();
    timer = setInterval(() => { if (!closing) void serial(reload).catch(() => {}); }, POLL_MS);
    timer.unref();
  } catch (error) {
    for (const entry of [...loaded.values()].reverse()) await stop(entry).catch(() => {});
    for (const entry of entries.values()) await stop(entry).catch(() => {});
    await harness?.close(context);
    await release();
    throw error;
  }

  return {
    /** One method call from the channel; failures are `VineError` codes. */
    call({ vine, method, input }: Pick<Call, 'vine' | 'method' | 'input'>): Promise<unknown> {
      if (closing) return Promise.reject(new VineError('runtime_unavailable'));
      const target = loaded.get(vine);
      if (!target) return Promise.reject(new VineError(entries.has(vine) ? 'vine_off' : 'unknown_vine'));
      const task = invoke(target.vine.methods ?? {}, method, input);
      inflight.add(task);
      void task.catch(() => {}).finally(() => inflight.delete(task));
      return task;
    },
    /** Read `~/.wivyn/extensions` and `vines.json` now instead of at the next poll. */
    reload: () => serial(async () => { if (!closing) await reload(); }),
    vines: statuses,
    /** The installed extension part of a Vine, as conversations see it. */
    extension: (name: string) => registry.snapshot().extension(name),
    /** Refuse new calls, let running ones finish, stop the Vines in reverse, then close the Harness and unlock. */
    close() {
      closing ??= (async () => {
        clearInterval(timer);
        await queue;
        await Promise.allSettled([...inflight]);
        for (const entry of [...loaded.values()].reverse()) await stop(entry).catch(() => {});
        await harness!.close(context);
        await release();
      })();
      return closing;
    },
  };
}
export type Trellis = Awaited<ReturnType<typeof openTrellis>>;
