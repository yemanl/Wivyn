import { homedir } from 'node:os';
import { relative } from 'node:path';
import { AgentDoc, GenerationTask, LiveDoc, ToolTask } from '@earendil-works/pi-durable';
import type { ExecutionEnv } from '@earendil-works/pi-durable/env';
import { BACKGROUND_CONTEXT as context, defineDoc, defineVine, effectOf, hook, type ConversationId, type VineTool } from '@wivyn/vine';
import { CAPTURE_LIMIT, captureGitAllowed, capturePathAllowed, captureProject, captureText, fileDiff, isGitProject, projectChanges, type Baseline, type FileChange, type ProjectCapture, type TurnDelta } from './capture.js';

export type { TurnDelta } from './capture.js';

type TurnCapture = { requestId: string; project: ProjectCapture | null; intents: FileChange[]; uncertain: boolean; delta: TurnDelta | null };
const TurnChangesDoc = defineDoc<{ turns: TurnCapture[] }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.turn-changes', version: 1, scope: 'conversation', history: 'latest', fork: 'initial', initial: () => ({ turns: [] }),
});

/**
 * Each settled turn's files as they were before it, kept apart from the deltas the transcript reads often. A fork
 * starts with its source's, so the turns it carries over can still be undone. Only the newest turns are kept.
 */
const TurnBaselineDoc = defineDoc<{ turns: (Baseline & { requestId: string; incomplete: boolean })[] }>({ checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.turn-baselines', version: 1, scope: 'conversation', history: 'latest', fork: 'current', initial: () => ({ turns: [] }),
});
const BASELINE_TURNS = 200;

/** What other Vines get from `use('changes')`. */
export type ChangesApi = {
  /** Each settled turn's file changes, settling any turn that just ended first. */
  turns(conversationId: ConversationId): Promise<(TurnDelta & { requestId: string })[]>;
  /**
   * The files as they were before the first of `requestIds`, the turns to undo, oldest first: each file those turns
   * changed with its text before the first of them that changed it (null: it did not exist). `missed` are files they
   * changed whose earlier text is unknown; `incomplete` says they may have changed files nobody saw, as a shell
   * outside Git can, or a turn has no baseline (still running, or older than the kept ones).
   */
  baseline(conversationId: ConversationId, requestIds: readonly string[]): Promise<Baseline & { incomplete: boolean }>;
};

declare module '@wivyn/vine' {
  interface VineApis { changes: ChangesApi }
}

/** How often a turn that just ended is settled, so its project snapshot is taken before the owner edits on. */
const SETTLE_MS = 100;

/**
 * Changes: the files each turn changed. A conversation with a git project is snapshotted before the turn and again
 * after it (`project` scope); otherwise the writes of every `files` tool are observed through the environment
 * (`tools` scope), and any `unknown` tool marks the turn incomplete.
 */
export default defineVine(ctx => {
  let queue = Promise.resolve();
  function serialize<T>(operation: () => Promise<T>) {
    const result = queue.then(operation);
    queue = result.then(() => {}, () => {});
    return result;
  }
  /** Conversations with a turn not settled yet. */
  const open = new Set<ConversationId>();
  let timer: NodeJS.Timeout | undefined;

  async function settle(conversationId: ConversationId) {
    const harness = ctx.harness();
    const saved = await harness.snapshot(TurnChangesDoc, conversationId, context);
    let unsettled = false;
    for (const turn of saved?.turns ?? []) {
      if (turn.delta) continue;
      const record = await harness.commit(tx => tx.submissionByRequest(conversationId, turn.requestId), context);
      if (!record || record.type !== 'input' || (record.status !== 'done' && record.status !== 'unanswered')) { unsettled = true; continue; }
      const { delta, baseline } = turn.project ? await projectTurn(turn) : await toolTurn(turn);
      await harness.commit(async tx => {
        const target = (await tx.doc(TurnChangesDoc, conversationId)).turns.find(item => item.requestId === turn.requestId);
        if (!target || target.delta) return;
        target.delta = delta; target.project = null; target.intents = [];
        const baselines = (await tx.doc(TurnBaselineDoc, conversationId)).turns;
        baselines.push({ requestId: turn.requestId, ...baseline, incomplete: delta.incomplete });
        if (baselines.length > BASELINE_TURNS) baselines.splice(0, baselines.length - BASELINE_TURNS);
      }, context);
    }
    if (!unsettled) open.delete(conversationId);
  }

  /** Before the first request of a turn, remember the project as it was, or start observing writes. */
  async function beginTurn(conversationId: ConversationId) {
    const harness = ctx.harness();
    open.add(conversationId);
    const input = (await harness.snapshot(LiveDoc, conversationId, context))?.run?.inputs[0];
    if (input === undefined) return;
    const requestId = (await (await harness.submission(input, context))?.status(context))?.requestId;
    if (!requestId) return;
    await settle(conversationId);
    const saved = await harness.snapshot(TurnChangesDoc, conversationId, context);
    if (saved?.turns.some(turn => turn.requestId === requestId)) return;
    const cwd = (await harness.snapshot(AgentDoc, conversationId, context))?.cwd;
    const project = cwd ? await captureProject(cwd) : null;
    await harness.commit(async tx => { (await tx.doc(TurnChangesDoc, conversationId)).turns.push({ requestId, project, intents: [], uncertain: false, delta: null }); }, context);
  }

  async function markUncertain(conversationId: ConversationId) {
    await ctx.harness().commit(async tx => {
      const turn = (await tx.doc(TurnChangesDoc, conversationId)).turns.find(item => item.delta === null);
      if (turn && !turn.project) turn.uncertain = true;
    }, context);
  }

  return {
    name: 'changes',
    description: 'The files each turn changed.',
    hooks: [
      hook(GenerationTask, { beforeRequest: async (_request, api) => { await serialize(() => beginTurn(api.conversationId)); return undefined; } }),
      hook(ToolTask, { beforeTool: async (call, api) => {
        if (effectOf(ctx.tool(call.name)) === 'unknown') await markUncertain(api.conversationId);
        return undefined;
      } }),
    ],
    wraps: [{ effect: 'files', wrap: observeWrites }],
    api: { turns: async conversationId => serialize(async () => {
      await settle(conversationId);
      const saved = await ctx.harness().snapshot(TurnChangesDoc, conversationId, context);
      return saved?.turns.flatMap(turn => turn.delta ? [{ requestId: turn.requestId, ...turn.delta }] : []) ?? [];
    }),
    baseline: async (conversationId, requestIds) => serialize(async () => {
      await settle(conversationId);
      const saved = (await ctx.harness().snapshot(TurnBaselineDoc, conversationId, context))?.turns ?? [];
      const files = new Map<string, string | null>();
      const missed = new Set<string>();
      let incomplete = false;
      for (const requestId of requestIds) {
        const turn = saved.find(item => item.requestId === requestId);
        if (!turn) { incomplete = true; continue; }
        incomplete ||= turn.incomplete;
        // The earliest turn that touched a file decides: its text then, or nothing if that turn could not read it.
        for (const file of turn.files) if (!files.has(file.path) && !missed.has(file.path)) files.set(file.path, file.before);
        for (const path of turn.missed) if (!files.has(path)) missed.add(path);
      }
      return { files: [...files].map(([path, before]) => ({ path, before })), missed: [...missed], incomplete };
    }) } satisfies ChangesApi,
    start() {
      timer = setInterval(() => { for (const id of open) void serialize(() => settle(id)).catch(() => {}); }, SETTLE_MS);
      timer.unref();
    },
    async stop() {
      clearInterval(timer);
      await queue;
    },
  };
});

type Settled = { delta: TurnDelta; baseline: Baseline };

async function projectTurn(turn: TurnCapture): Promise<Settled> {
  const after = await captureProject(turn.project!.cwd);
  const settled = after ? await projectChanges(turn.project!, after) : { delta: { files: [], incomplete: true, skipped: 1, scope: 'project' as const }, baseline: { files: [], missed: [] } };
  if (turn.uncertain) settled.delta.incomplete = true;
  return settled;
}

async function toolTurn(turn: TurnCapture): Promise<Settled> {
  const files: TurnDelta['files'] = [];
  const baseline: Baseline = { files: [], missed: [] };
  let skipped = 0;
  let remaining = 65_536;
  for (const intent of turn.intents) {
    const after = await captureText(intent.path);
    if (after !== intent.before) baseline.files.push({ path: intent.path, before: intent.before });
    if (after === undefined) { skipped++; continue; }
    if (intent.before === after) continue;
    const diff = fileDiff(intent.before, after);
    if (files.length >= 200 || diff.length > remaining) { skipped++; continue; }
    files.push({ path: intent.path, diff }); remaining -= diff.length;
  }
  return { delta: { files, incomplete: turn.uncertain || skipped > 0, skipped, scope: 'tools' }, baseline };
}

/**
 * Observe a `files` tool's writes through the environment. Each write records the file's text before it as the
 * turn's intent, so the turn's diff can be taken when it ends. Sensitive or ignored paths are never read; a write
 * that cannot be captured marks the turn incomplete, and its diff is kept out of the tool's details.
 */
function observeWrites(tool: VineTool): VineTool {
  return {
    ...tool,
    async execute(...[args, api, context]: Parameters<VineTool['execute']>) {
      const env = api.env;
      if (!env) return tool.execute(args, api, context);
      const cwd = (await api.agent(context)).cwd ?? homedir();
      const git = await isGitProject(cwd);
      const allowed = async (path: string) => {
        const local = relative(cwd, path);
        return capturePathAllowed(local.startsWith('..') ? path.replace(/^[/\\]+/, '') : local) &&
          (!git || (!local.startsWith('..') && await captureGitAllowed(cwd, path)));
      };
      const changes: FileChange[] = [];
      let excluded = false;
      const capturable = (text: string | null | undefined): text is string | null => text !== undefined && (text === null || (text.length <= CAPTURE_LIMIT && !text.includes('\0')));
      const observed = new Proxy(env, {
        get(target, key) {
          if (key !== 'writeFile') {
            const value: unknown = Reflect.get(target, key);
            return typeof value === 'function' ? value.bind(target) : value;
          }
          return async (...params: Parameters<ExecutionEnv['writeFile']>) => {
            const [path, content, ctx] = params;
            const originalPath = await target.canonicalPath(path, ctx);
            const intended = await target.absolutePath(path, ctx);
            const eligibleBefore = intended.ok && await allowed(intended.value) && (!originalPath.ok || await allowed(originalPath.value));
            if (!eligibleBefore) excluded = true;
            const info = await target.fileInfo(originalPath.ok ? originalPath.value : path, ctx);
            const previous = eligibleBefore && info.ok && info.value.size <= CAPTURE_LIMIT * 4 ? await target.readTextFile(path, ctx) : null;
            const before = previous?.ok ? previous.value : !info.ok && info.error.code === 'not_found' ? null : undefined;
            const after = typeof content === 'string' ? content : undefined;
            await api.commit(async tx => {
              const turn = (await tx.doc(TurnChangesDoc, api.conversationId)).turns.find(item => item.delta === null);
              if (!turn) return;
              if (intended.ok && intended.value.length <= 4096 && eligibleBefore && capturable(before) && capturable(after) && turn.intents.length < 200) {
                if (!turn.intents.some(item => item.path === intended.value)) turn.intents.push({ path: intended.value, before, after: null });
              } else turn.uncertain = true;
            }, context);
            const result = await target.writeFile(...params);
            const canonical = await target.canonicalPath(path, ctx);
            const absolute = await target.absolutePath(path, ctx);
            const resolved = canonical.ok ? canonical.value : absolute.ok ? absolute.value : undefined;
            const eligibleAfter = !!resolved && await allowed(resolved);
            if (!eligibleAfter) excluded = true;
            if (result.ok && resolved && eligibleBefore && eligibleAfter && resolved.length <= 4096 && capturable(before) && capturable(after)) changes.push({ path: resolved, before, after });
            return result;
          };
        },
      });
      const result = await tool.execute(args, { ...api, env: observed }, context);
      const raw = result.details && typeof result.details === 'object' && !Array.isArray(result.details) ? result.details : {};
      const details = excluded ? Object.fromEntries(Object.entries(raw).filter(([key]) => !['diff', 'patch', 'firstChangedLine'].includes(key))) : raw;
      const [only] = changes;
      return { ...result, details: { ...details, ...(!excluded && only && changes.length === 1 && typeof details.diff !== 'string' ? { diff: fileDiff(only.before, only.after) } : {}) } };
    },
  };
}
