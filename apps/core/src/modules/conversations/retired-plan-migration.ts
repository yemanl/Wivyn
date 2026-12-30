import { AgentDoc, type AgentState, type Conversation, type Tx } from '@earendil-works/pi-durable';
import {
  FOLLOWUP_TASK_TOOL,
  INTERRUPT_AGENT_TOOL,
  SPAWN_AGENT_TOOL,
} from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, defineDoc, type ModuleContext } from '../../runtime/module.js';
import { Registry } from './registry.js';

export const RETIRED_PLAN_TOOL = 'plan_ready';

export const LEGACY_PLANNING_CHILD_INSTRUCTION =
  'Your parent is currently in Plan Mode: you are restricted to read-only inspection and search.';

export const RETIRED_TOOL_NAMES: ReadonlySet<string> = new Set([
  RETIRED_PLAN_TOOL,
  'agent_branch',
  'send_input',
  'close_agent',
  'resume_agent',
]);

const FALLBACK_CHILD_BLOCKED_TOOLS: ReadonlySet<string> = new Set([
  SPAWN_AGENT_TOOL,
  FOLLOWUP_TASK_TOOL,
  INTERRUPT_AGENT_TOOL,
]);

export type ModelTools = AgentState['modelTools'];
export type AgentTools = AgentState['tools'];

export type LegacyPlanState = {
  on: boolean;
  removed: string[];
  ready: string | null;
  text?: string | null;
  steps?: string[];
};

/**
 * Migration-local token matching the retired `wivyn.plan` v1 document's kind, version,
 * scope, history (`rewindable`), and fork (`asOf`) semantics so persisted mid-planning
 * conversations and historical forks can restore hidden tools atomically.
 */
export const LegacyPlanDoc = defineDoc<LegacyPlanState>({
  kind: 'wivyn.plan',
  version: 1,
  scope: 'conversation',
  history: 'rewindable',
  fork: 'asOf',
  initial: () => ({ on: false, removed: [], ready: null, text: null, steps: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

type LegacySubagentState = {
  isSubagent?: boolean;
  parentPlanning?: boolean;
  agentId?: string | null;
  agentPath?: string | null;
};

const LegacySubagentDoc = defineDoc<LegacySubagentState>({
  kind: 'wivyn.subagent',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ isSubagent: false }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

export type RestoreWorkingModelToolsOptions = {
  /** Predicate for tools that may be kept or restored (e.g. ordinary child restrictions). */
  readonly isPermitted?: ((name: string) => boolean) | undefined;
  /** Predicate for tools from `removed` that still exist and should be restored into array filters. */
  readonly isRestorable?: ((name: string) => boolean) | undefined;
};

/**
 * Pure restoration of `AgentDoc.modelTools` using the retired `workingTools()` semantics:
 * - Array filters: remove `plan_ready` and retired tools; restore eligible `removed` names without duplicates.
 * - Object filters: subtract only planning-owned entries (`removed`) from `remove`, strip `plan_ready`
 *   and retired tools from `add`, preserve unrelated additions/removals, and return `undefined` when empty.
 */
export function restoreWorkingModelTools(
  current: ModelTools,
  removed: readonly string[],
  options: RestoreWorkingModelToolsOptions = {},
): ModelTools {
  const canKeep = (name: string) =>
    !RETIRED_TOOL_NAMES.has(name) && (options.isPermitted ? options.isPermitted(name) : true);
  const canRestore = (name: string) =>
    canKeep(name) && (options.isRestorable ? options.isRestorable(name) : true);

  if (Array.isArray(current)) {
    const kept: string[] = [];
    const seen = new Set<string>();
    for (const name of current) {
      if (!canKeep(name) || seen.has(name)) continue;
      seen.add(name);
      kept.push(name);
    }
    for (const name of removed) {
      if (!canRestore(name) || seen.has(name)) continue;
      seen.add(name);
      kept.push(name);
    }
    return kept;
  }

  if (!current) return undefined;

  const removedSet = new Set(removed);
  const nextRemove: string[] = [];
  const seenRemove = new Set<string>();
  for (const name of current.remove ?? []) {
    if (removedSet.has(name) || seenRemove.has(name)) continue;
    seenRemove.add(name);
    nextRemove.push(name);
  }

  const nextAdd: string[] = [];
  const seenAdd = new Set<string>();
  for (const name of current.add ?? []) {
    if (!canKeep(name) || seenAdd.has(name)) continue;
    seenAdd.add(name);
    nextAdd.push(name);
  }

  if (!nextRemove.length && !nextAdd.length) return undefined;
  return {
    ...(nextRemove.length ? { remove: nextRemove } : {}),
    ...(nextAdd.length ? { add: nextAdd } : {}),
  };
}

function defaultChildPermitted(ctx: ModuleContext, toolName: string): boolean {
  if (RETIRED_TOOL_NAMES.has(toolName) || FALLBACK_CHILD_BLOCKED_TOOLS.has(toolName)) {
    return false;
  }
  const tool = ctx.tool(toolName);
  if (!tool || tool.waitsOnOwner) return false;
  const owner = ctx.toolModule(toolName);
  if (owner?.rootOnly || (owner?.name === 'memory' && toolName !== 'memory_recall')) {
    return false;
  }
  return true;
}

function childPermissionCheck(ctx: ModuleContext): (toolName: string) => boolean {
  if (ctx.has('task')) {
    const taskApi = ctx.use('task');
    return toolName => !RETIRED_TOOL_NAMES.has(toolName) && taskApi.isPermittedForSubagent(toolName);
  }
  return toolName => defaultChildPermitted(ctx, toolName);
}

function sameStringArray(a: readonly string[] | undefined, b: readonly string[] | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function sameModelTools(a: ModelTools, b: ModelTools): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && sameStringArray(a, b);
  }
  if (!a || !b) return false;
  return sameStringArray(a.remove, b.remove) && sameStringArray(a.add, b.add);
}

function sameAgentTools(a: AgentTools, b: AgentTools): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && sameStringArray(a, b);
  }
  if (!a || !b) return false;
  return sameStringArray(a.remove, b.remove);
}

function applyChildToolsPolicy(
  ctx: ModuleContext,
  current: AgentTools,
  restoreOrdinaryTools = false,
): AgentTools {
  const isPermitted = childPermissionCheck(ctx);
  const installed = ctx.tools();
  if (restoreOrdinaryTools && installed.length > 0) {
    const installedPermitted = installed.filter(t => isPermitted(t.name)).map(t => t.name);
    const existingPermitted = Array.isArray(current)
      ? current.filter(name => isPermitted(name))
      : [];
    return [...new Set([...installedPermitted, ...existingPermitted])];
  }
  if (Array.isArray(current)) {
    const filtered: string[] = [];
    const seen = new Set<string>();
    for (const name of current) {
      if (!isPermitted(name) || seen.has(name)) continue;
      seen.add(name);
      filtered.push(name);
    }
    return filtered;
  }
  if (current) {
    const disallowed = installed.filter(t => !isPermitted(t.name)).map(t => t.name);
    const merged = [...new Set([...current.remove, ...disallowed])];
    return { remove: merged };
  }
  if (installed.length > 0) {
    return installed.filter(t => isPermitted(t.name)).map(t => t.name);
  }
  return current;
}

function isLegacyPlanningChildState(
  sub: LegacySubagentState | undefined,
  instructions: string | undefined,
): boolean {
  return Boolean(sub?.parentPlanning === true || instructions?.includes(LEGACY_PLANNING_CHILD_INSTRUCTION));
}

function resolveLegacyChildIdentity(
  sub: LegacySubagentState | undefined,
  instructions: string | undefined,
): { readonly taskName: string; readonly agentPath: string } {
  const fromInstructions = instructions?.match(
    /^You are a subagent running at path `([^`]+)` \(task name: `([^`]+)`\)\./m,
  );
  const agentPath =
    sub?.agentPath ??
    fromInstructions?.[1] ??
    (sub?.agentId ? `/root/${sub.agentId}` : '/root/subagent');
  const taskName =
    fromInstructions?.[2] ??
    agentPath.split('/').filter(Boolean).at(-1) ??
    sub?.agentId ??
    'subagent';
  return { taskName, agentPath };
}

function applyPulseExplorationTools(current: ModelTools): NonNullable<ModelTools> {
  const add = 'exploration_defer';
  const remove = 'routine_report_silent';
  const include = (names: readonly string[]) => [
    ...new Set([...names.filter(name => name !== remove), add]),
  ];
  if (Array.isArray(current)) {
    return include(current);
  }
  return {
    add: include(current?.add ?? []),
    remove: [...new Set([...(current?.remove ?? []).filter(name => name !== add), remove])],
  };
}

function hasLegacyPlanState(plan: LegacyPlanState | undefined): boolean {
  if (!plan) return false;
  return Boolean(
    plan.on ||
      (Array.isArray(plan.removed) && plan.removed.length > 0) ||
      plan.ready !== null ||
      (typeof plan.text === 'string' && plan.text.length > 0) ||
      (Array.isArray(plan.steps) && plan.steps.length > 0),
  );
}

function hasRetiredModelTool(modelTools: ModelTools): boolean {
  if (!modelTools) return false;
  if (Array.isArray(modelTools)) {
    return modelTools.some(name => RETIRED_TOOL_NAMES.has(name));
  }
  return Boolean(modelTools.add?.some(name => RETIRED_TOOL_NAMES.has(name)));
}

function computeSanitizedAgentState(
  ctx: ModuleContext,
  agent: Pick<AgentState, 'tools' | 'modelTools'>,
  plan: LegacyPlanState | undefined,
  options: { readonly isChild: boolean; readonly isPulse: boolean; readonly isLegacyPlanningChild?: boolean },
): {
  readonly nextTools: AgentTools;
  readonly nextModelTools: ModelTools;
  readonly toolsChanged: boolean;
  readonly modelToolsChanged: boolean;
} {
  const isPermitted = options.isChild ? childPermissionCheck(ctx) : undefined;
  const installedCount = ctx.tools().length;
  const isRestorable = (name: string) =>
    !RETIRED_TOOL_NAMES.has(name) && (installedCount === 0 || Boolean(ctx.tool(name)));

  let nextModelTools = restoreWorkingModelTools(agent.modelTools, plan?.removed ?? [], {
    isPermitted,
    isRestorable,
  });

  let nextTools: AgentTools = agent.tools;
  if (options.isChild) {
    nextTools = applyChildToolsPolicy(ctx, agent.tools, Boolean(options.isLegacyPlanningChild));
  }
  if (options.isPulse) {
    nextModelTools = applyPulseExplorationTools(nextModelTools);
  }

  return {
    nextTools,
    nextModelTools,
    toolsChanged: !sameAgentTools(agent.tools, nextTools),
    modelToolsChanged: !sameModelTools(agent.modelTools, nextModelTools),
  };
}

/**
 * Atomically sanitizes one conversation inside an active Pi Durable transaction:
 * restores any tools hidden by retired plan mode, strips `plan_ready` and retired tool names,
 * clears `wivyn.plan` state while leaving todos and transcript intact, restores ordinary child
 * tools and built-in instructions for legacy planning-created children before stripping
 * `parentPlanning`, and reapplies ordinary child restrictions or pulse exploration tool config.
 *
 * Safe and idempotent to call on startup migration, historical fork initialization, and reopen.
 */
export async function sanitizeRetiredPlanInTx(
  ctx: ModuleContext,
  tx: Tx,
  nativeId: Conversation['id'],
  options: { readonly isChild: boolean; readonly isPulse: boolean },
): Promise<boolean> {
  const plan = await tx.doc(LegacyPlanDoc, nativeId);
  const agent = await tx.doc(AgentDoc, nativeId);
  const sub = options.isChild ? await tx.doc(LegacySubagentDoc, nativeId) : undefined;
  const planNeedsClear = hasLegacyPlanState(plan);
  const retiredInModelTools = hasRetiredModelTool(agent.modelTools);
  const isLegacyPlanningChild =
    options.isChild && isLegacyPlanningChildState(sub, agent.instructions);
  const { nextTools, nextModelTools, toolsChanged, modelToolsChanged } = computeSanitizedAgentState(
    ctx,
    agent,
    plan,
    { ...options, isLegacyPlanningChild },
  );

  // Only reapply child/pulse tool config unconditionally when legacy plan state, retired tools,
  // or a legacy planning-child marker/instruction were present, or when an existing filter already
  // carries disallowed/retired entries.
  const childNeedsToolCleanup =
    options.isChild &&
    (planNeedsClear ||
      retiredInModelTools ||
      isLegacyPlanningChild ||
      (Array.isArray(agent.tools) && toolsChanged));
  const pulseNeedsReapply = options.isPulse && (planNeedsClear || retiredInModelTools);

  if (
    !planNeedsClear &&
    !modelToolsChanged &&
    !childNeedsToolCleanup &&
    !pulseNeedsReapply &&
    !isLegacyPlanningChild
  ) {
    return false;
  }

  if (modelToolsChanged || pulseNeedsReapply) {
    if (nextModelTools === undefined) delete agent.modelTools;
    else agent.modelTools = nextModelTools;
  }
  if (childNeedsToolCleanup) {
    if (nextTools === undefined) delete agent.tools;
    else agent.tools = nextTools;
  }
  if (isLegacyPlanningChild) {
    if (ctx.has('task')) {
      agent.instructions = ctx
        .use('task')
        .buildChildInstructions(resolveLegacyChildIdentity(sub, agent.instructions));
    }
    if (sub && 'parentPlanning' in sub) {
      delete (sub as Record<string, unknown>).parentPlanning;
    }
  }
  if (planNeedsClear) {
    plan.on = false;
    plan.removed = [];
    plan.ready = null;
    plan.text = null;
    plan.steps = [];
  }
  return true;
}

/**
 * Enumerates every conversation in Pi Durable (active, archived, pulse, child, and hidden)
 * and atomically restores persisted hidden tools and clears retired `wivyn.plan` documents.
 *
 * Does not rely on a global migration-complete flag; every conversation is checked directly
 * via read-only snapshots first and only mutated when legacy plan state or retired tools exist.
 */
export async function migrateRetiredPlanConversations(ctx: ModuleContext): Promise<number> {
  const harness = ctx.harness();
  const root = await harness.root(context);
  const regSnap = await harness.snapshot(Registry, context);
  const entryByNative = new Map<Conversation['id'], { parent?: string; origin?: string }>();
  const nativeIds = new Set<Conversation['id']>([root.id]);

  for (const entry of regSnap?.conversations ?? []) {
    const id = entry.nativeId as Conversation['id'];
    nativeIds.add(id);
    entryByNative.set(id, entry);
  }

  // Also scan Pi Durable directly so any hidden or unregistered conversations are covered.
  await harness.commit(async tx => {
    let cursor: Awaited<ReturnType<typeof tx.scanConversations>>['next'];
    do {
      const page = await tx.scanConversations({}, 256, cursor);
      for (const conv of page.items) {
        nativeIds.add(conv.id);
      }
      cursor = page.next;
    } while (cursor !== undefined);
  }, context);

  let migrated = 0;
  for (const nativeId of nativeIds) {
    const [planSnap, agentSnap, subSnap] = await Promise.all([
      harness.snapshot(LegacyPlanDoc, nativeId, context),
      harness.snapshot(AgentDoc, nativeId, context),
      harness.snapshot(LegacySubagentDoc, nativeId, context),
    ]);
    const entry = entryByNative.get(nativeId);
    const isChild = Boolean(entry?.parent || subSnap?.isSubagent);
    const isPulse = entry?.origin === 'pulse';

    const planNeedsClear = hasLegacyPlanState(planSnap);
    const retiredInModelTools = hasRetiredModelTool(agentSnap?.modelTools);
    const isLegacyPlanningChild =
      isChild && isLegacyPlanningChildState(subSnap, agentSnap?.instructions);
    if (!planNeedsClear && !retiredInModelTools && !isLegacyPlanningChild) {
      if (!isChild) continue;
      const { toolsChanged, modelToolsChanged } = computeSanitizedAgentState(
        ctx,
        agentSnap ?? {},
        planSnap,
        { isChild, isPulse, isLegacyPlanningChild },
      );
      if (!modelToolsChanged && !(Array.isArray(agentSnap?.tools) && toolsChanged)) continue;
    }

    const conversation = await harness.conversation(nativeId, context);
    if (!conversation) continue;
    const changed = await conversation.commit(
      tx => sanitizeRetiredPlanInTx(ctx, tx, nativeId, { isChild, isPulse }),
      context,
    );
    if (changed) migrated += 1;
  }

  return migrated;
}
