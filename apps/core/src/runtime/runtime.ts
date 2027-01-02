import { mkdir } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createModels } from '@earendil-works/pi-ai';
import {
  createRegistry,
  Harness,
  type ConversationId,
  type Cursor,
  type EntryId,
  type Extension,
  type Storage,
  type Wrap,
} from '@earendil-works/pi-durable';
import { openNodeSqliteStorage } from '@earendil-works/pi-durable/storage/sqlite/node';
import { BACKGROUND_CONTEXT as context } from '@earendil-works/chord/context';
import { invoke, ModuleError, ModuleNameSchema, type Call, type ModuleEvent } from '@wivyn/protocol';
import { claimChannelDataDirectory, validateRuntimePaths, type RuntimeChannel } from './channels.js';
import { lockDataDirectory, lockHomeDirectory } from './lock.js';
import {
  effectOf,
  type Provides,
  type Module,
  type ModuleContext,
  type ModuleFactory,
  type ModuleTool,
  type PlacedInputSubmission,
  type PlacedSubmissions,
} from './module.js';

export type RuntimeOptions = {
  /** The Wivyn home, `~/.wivyn` by default on Stable. */
  readonly home: string;
  /** Holds `wivyn.sqlite`, `modules/<name>` runtime state, and `engine.lock`. */
  readonly dataDirectory: string;
  /** Optional channel identity (`stable`, `nightly`, `dev`, `uitest`) for cross-channel path guards (ADR-0020). */
  readonly channel?: RuntimeChannel | undefined;
  /** Override for user home root in path conflict checks (tests only). */
  readonly userHome?: string | undefined;
  /** The modules in install order: their sections render in this order, and they start in it. */
  readonly modules: readonly ModuleFactory[];
  /**
   * Modules left out by name, for tests and evaluations that compare a run without one. Not an owner setting: a
   * behaviour the owner can turn off is a setting of its own module (ADR-0019).
   */
  readonly off?: readonly string[];
  /** The clock every Module reads through `ModuleContext.now`; the system clock unless a test or evaluation fakes it. */
  readonly now?: () => number;
  readonly onEvent?: (event: ModuleEvent) => void;
};

/**
 * The fixed core (ADR-0019): instantiate the modules once, install their Pi Durable parts into one registry, open the
 * Harness with the options they provide, start them, dispatch method calls and forward events. Nothing is loaded,
 * switched or replaced while it runs, and it holds no feature logic.
 */
export async function openRuntime({
  home: rawHome,
  dataDirectory: rawDataDirectory,
  channel,
  userHome,
  modules: factories,
  off = [],
  now = Date.now,
  onEvent = () => {},
}: RuntimeOptions) {
  const { home, dataDirectory, canonicalHome, canonicalDataDirectory } = await validateRuntimePaths({
    home: rawHome,
    dataDirectory: rawDataDirectory,
    ...(channel ? { channel } : {}),
    ...(userHome ? { userHome } : {}),
  });
  const releaseData = await lockDataDirectory(canonicalDataDirectory);
  let releaseHome: (() => Promise<void>) | undefined;
  try {
    releaseHome = await lockHomeDirectory(canonicalHome);
  } catch (error) {
    await releaseData();
    throw error;
  }
  const release = async () => {
    await releaseHome?.();
    await releaseData();
  };
  const registry = createRegistry<ModuleTool>();
  /** The modules, by name, in install order. */
  const modules = new Map<string, Module>();
  let toolCache: { byName: Map<string, ModuleTool>; ownerByName: Map<string, { name: string; rootOnly: boolean }>; all: ModuleTool[] } | undefined;
  const invalidateToolCache = () => { toolCache = undefined; };
  const getToolCache = () => {
    if (toolCache) return toolCache;
    const items = registry.snapshot().tools();
    const byName = new Map<string, ModuleTool>();
    const ownerByName = new Map<string, { name: string; rootOnly: boolean }>();
    const all: ModuleTool[] = new Array(items.length);
    for (let i = 0; i < items.length; i++) {
      const item = items[i]!;
      all[i] = item.tool;
      byName.set(item.tool.name, item.tool);
      const owner = item.extension.name;
      ownerByName.set(item.tool.name, { name: owner, rootOnly: Boolean(modules.get(owner)?.rootOnly) });
    }
    toolCache = { byName, ownerByName, all };
    return toolCache;
  };
  const inflight = new Set<Promise<unknown>>();
  let storage: Storage | undefined;
  let harness: Harness | undefined;
  let defined = false;
  let closing: Promise<void> | undefined;

  const harnessSettings = () => Object.assign({}, ...[...modules.values()].map(module => module.provides?.settings?.() ?? {}));

  function contextFor(self: () => string): ModuleContext {
    return {
      home,
      dataDirectory,
      channel,
      now,
      get directory() {
        if (!self()) throw new Error('directory_before_factory_returned');
        return join(dataDirectory, 'modules', self());
      },
      harnessSettings,
      harness() {
        if (!harness) throw new Error('harness_not_open');
        return harness;
      },
      async placedSubmissions(conversationIds: readonly ConversationId[]): Promise<PlacedSubmissions> {
        if (!storage) throw new Error('harness_not_open');
        const inputs = new Map<EntryId, PlacedInputSubmission>();
        const writes = new Set<EntryId>();
        for (const conversationId of new Set(conversationIds)) {
          let cursor: Cursor | undefined;
          do {
            const page = await storage.scanSubmissions({ conversationId }, 500, cursor, context);
            for (const record of page.items) {
              if (record.type === 'input' && record.entry !== undefined) {
                inputs.set(record.entry, {
                  entry: record.entry,
                  status: record.status,
                  ...(record.status === 'done' ? { answer: record.answer } : {}),
                  ...(record.status === 'unanswered' ? { reason: record.reason } : {}),
                });
              } else if (record.type === 'write' && record.entry !== undefined) {
                writes.add(record.entry);
              }
            }
            cursor = page.next;
          } while (cursor !== undefined);
        }
        return { inputs, writes };
      },
      use: ((name: string) => {
        if (!defined) throw new Error('use_before_start');
        const target = modules.get(name);
        if (!target) throw new ModuleError('unknown_module');
        return target.api;
      }) as ModuleContext['use'],
      has: name => modules.has(name),
      emit(event, payload) {
        if (!closing) onEvent({ module: self(), event, payload });
      },
      tool: name => getToolCache().byName.get(name),
      tools: () => getToolCache().all,
      replaceTools(nextTools) {
        const name = self();
        if (!name || !defined) throw new Error('replace_tools_before_start');
        const current = modules.get(name);
        if (!current) return;
        const updated: Module = { ...current, tools: [...nextTools] };
        modules.set(name, updated);
        registry.install(extensionOf(updated));
        for (const other of modules.values()) {
          if (other.name === name || !other.wraps?.length) continue;
          if (other.wraps.some(wrap => 'all' in wrap || 'effect' in wrap)) {
            registry.install(extensionOf(other));
          }
        }
        invalidateToolCache();
      },
      toolModule(name) {
        return getToolCache().ownerByName.get(name);
      },
      contributions: ((point: string) => [...modules.values()].flatMap(module => module.contributes?.[point] !== undefined ? [module.contributes[point]] : [])) as ModuleContext['contributions'],
    };
  }

  async function instantiate(factory: ModuleFactory) {
    let name = '';
    const module = await factory(contextFor(() => name));
    if (!ModuleNameSchema.safeParse(module?.name).success) throw new Error('invalid_module_name');
    name = module.name;
    return module;
  }

  /** The one module that provides a Harness option; two that do are refused at open. */
  function provider<K extends keyof Provides>(key: K): Provides[K] | undefined {
    for (const module of modules.values()) if (module.provides?.[key]) return module.provides[key];
    return undefined;
  }

  function checkFit() {
    const all = [...modules.values()];
    for (const key of ['models', 'env'] as const) if (all.filter(module => module.provides?.[key]).length > 1) throw new Error(`duplicate_${key}`);
    const tasks = all.flatMap(module => (module.tasks ?? []).map(task => task.definition.name));
    if (new Set(tasks).size !== tasks.length) throw new Error('duplicate_task');
  }

const TAIL_SECTION_ORDER: readonly string[] = [
  'skills',
  'mcp',
  'channels',
  'typed_memory',
  'schedule',
  'environment',
];

function tailSectionRank(key: string): number {
  const idx = TAIL_SECTION_ORDER.indexOf(key);
  if (idx !== -1) return idx;
  // Unknown tail sections appear right before `environment` so `environment` stays strictly last.
  return TAIL_SECTION_ORDER.indexOf('environment') - 0.5;
}

  /** Wraps a module's prompt sections with the rootOnly guard when applicable. */
  function wrapSections(module: Module, list: NonNullable<Extension<ModuleTool>['sections']>) {
    if (!module.rootOnly) return [...list];
    return list.map(part => ({
      ...part,
      async render(input: Parameters<typeof part.render>[0], renderCtx: Parameters<typeof part.render>[1]) {
        type RootLookup = {
          idOf(native: unknown): Promise<string | undefined>;
          inputState(id: string): Promise<{ root: boolean }>;
        };
        const conversations = modules.get('conversations')?.api as RootLookup | undefined;
        if (!conversations) return undefined;
        const id = await conversations.idOf(input.conversationId);
        if (!id || !(await conversations.inputState(id)).root) return undefined;
        return part.render(input, renderCtx);
      },
    }));
  }

  /** A module's Pi Durable part. Effect wraps and universal `all` wraps expand over every module's matching tools. */
  function extensionOf(module: Module): Extension<ModuleTool> {
    const tools = [...modules.values()].flatMap(item => item.tools ?? []);
    const wraps: Wrap<ModuleTool>[] = (module.wraps ?? []).flatMap(wrap =>
      'all' in wrap
        ? tools.map(tool => ({ kind: 'tool' as const, tool: tool.name, wrap: wrap.wrap }))
        : 'effect' in wrap
          ? tools
              .filter(tool => effectOf(tool) === wrap.effect)
              .map(tool => ({ kind: 'tool' as const, tool: tool.name, wrap: wrap.wrap }))
          : [wrap],
    );
    return {
      name: module.name,
      ...(module.tools ? { tools: module.tools } : {}),
      ...(module.sections ? { sections: wrapSections(module, module.sections) } : {}),
      ...(module.hooks ? { hooks: module.hooks } : {}),
      ...(module.tasks ? { tasks: module.tasks } : {}),
      ...(wraps.length ? { wraps } : {}),
    };
  }

  try {
    // Modules write their files under the home from the start, so a first run creates it.
    await mkdir(home, { recursive: true, mode: 0o700 });
    if (channel) await claimChannelDataDirectory(dataDirectory, channel);
    for (const factory of factories) {
      const module = await instantiate(factory);
      if (modules.has(module.name)) throw new Error('duplicate_module');
      if (off.includes(module.name)) { await module.stop?.(); continue; }
      modules.set(module.name, module);
    }
    checkFit();
    defined = true;
    for (const module of modules.values()) registry.install(extensionOf(module));
    const tailEntries = [...modules.values()].flatMap(module =>
      module.tailSections?.length ? wrapSections(module, module.tailSections) : [],
    );
    if (tailEntries.length > 0) {
      const orderedTail = tailEntries
        .map((part, index) => ({ part, index, rank: tailSectionRank(part.key) }))
        .sort((a, b) => a.rank - b.rank || a.index - b.index)
        .map(entry => entry.part);
      registry.install({ name: '__tail__', sections: orderedTail });
    }
    invalidateToolCache();
    const emptyModels = createModels();
    storage = await openNodeSqliteStorage(resolve(dataDirectory, 'wivyn.sqlite'));
    harness = await Harness.open(storage, {
      registry,
      models: () => provider('models')?.() ?? emptyModels,
      env: (target, ctx) => provider('env')?.(target, ctx),
      settings: harnessSettings,
      onReport: () => {},
    }, context);
    for (const module of modules.values()) await module.start?.();
    // Every module has started, so each may now work with the others, whatever the install order.
    for (const module of modules.values()) await module.ready?.();
  } catch (error) {
    for (const module of [...modules.values()].reverse()) await Promise.resolve().then(() => module.stop?.()).catch(() => {});
    await harness?.close(context);
    await release();
    throw error;
  }

  return {
    /** One method call from the channel; failures are `ModuleError` codes. */
    call({ module, method, input }: Pick<Call, 'module' | 'method' | 'input'>): Promise<unknown> {
      if (closing) return Promise.reject(new ModuleError('runtime_unavailable'));
      const target = modules.get(module);
      if (!target) return Promise.reject(new ModuleError('unknown_module'));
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
        for (const module of [...modules.values()].reverse()) await Promise.resolve().then(() => module.stop?.()).catch(() => {});
        await harness!.close(context);
        await release();
      })();
      return closing;
    },
  };
}
export type Runtime = Awaited<ReturnType<typeof openRuntime>>;
