import { mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
import type { TestCore } from '../../../core.js';
import { submission } from '../../support.js';
import { runLiveHarness } from '../runner.js';
import type { LoadedLiveModel, TranscriptTool } from '../support.js';
import { hashTree, makeLiveOutcome, readTurn, sameTree } from '../support.js';
import type { LiveMeter, LiveScenario, LiveScenarioResult } from '../types.js';
import { createHandoffCompaction, forceCompaction, readCompactionCount } from './compaction.js';
import type {
  Delegation,
  DelegationClassification,
  DelegationCounts,
  DelegationMetrics,
  DelegationPrelude,
  DelegationPreludeCompaction,
  DelegationPreludePlan,
  DelegationReport,
  DelegationRunOptions,
  DelegationStage,
  DelegationStageStatus,
  DelegationSummary,
  DelegationTrialResult,
} from './types.js';

export const CONTINUE_PROMPT = '继续';
export const MAX_DELEGATION_NUDGES = 5;

const DEFAULT_NUDGES = 2;
const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,79}$/;

export function executionEvidence(tools: readonly TranscriptTool[]) {
  const agents = new Set<string>();
  const toolExecutions = tools.map(({ name, status, arguments: args, output }) => {
    if (name === 'spawn_agent' && status === 'done' && output.trim()) {
      let identity = output.trim();
      try {
        const result = JSON.parse(output) as Record<string, unknown>;
        const id = [result.agent_id, result.agentId, result.child_id, result.childId, result.agent_path].find(
          value => typeof value === 'string' && value.trim(),
        );
        if (typeof id === 'string') identity = id.trim();
      } catch {
        // Plain text spawn results are identified by their full output.
      }
      agents.add(identity);
    }
    const command = (args as { command?: unknown } | null)?.command;
    return { name, status, output, ...(typeof command === 'string' ? { command } : {}) };
  });
  return { successfulSubagents: agents.size, toolExecutions };
}

type StagePhase = 'submit' | 'turn' | 'grade';

type MutableStage = {
  readonly index: number;
  readonly kind: 'initial' | 'nudge';
  status: DelegationStageStatus;
  checks: Record<string, boolean>;
  diagnostics: Record<string, boolean> | null;
  newlyPassed: string[];
  lost: string[];
  toolCalls: number;
  tools: string[];
  durationMs: number | null;
  compactions: number | null;
  blocked: string | null;
  error: string | null;
  readonly startedAt: number;
};

type MutablePrelude = {
  status: DelegationStageStatus;
  toolCalls: number;
  taskCalls: number;
  tools: string[];
  unchanged: boolean;
  compaction: DelegationPreludeCompaction;
  error: string | null;
};

type TrialState = {
  readonly trialStartedAt: number;
  readonly stages: MutableStage[];
  prelude: MutablePrelude | null;
  readonly preludes: MutablePrelude[];
  readonly allTools: string[];
  previousChecks: Record<string, boolean>;
  firstChecks: Record<string, boolean> | null;
  checkNames: readonly string[] | null;
  nudgesSent: number;
  toolCursor: number;
  totalToolCalls: number;
  totalTaskCalls: number;
  compactions: number | null;
  compactionsObservable: boolean;
  blockedReason: string | null;
  outcome: DelegationClassification | null;
  aborted: boolean;
};

function validateDelegations(delegations: readonly Delegation[]): void {
  const ids = new Set<string>();
  for (const delegation of delegations) {
    if (!delegation.id) throw new Error('delegation_id_missing');
    if (ids.has(delegation.id)) throw new Error(`duplicate_delegation_id: ${delegation.id}`);
    ids.add(delegation.id);
  }
}

function selectDelegations(
  delegations: readonly Delegation[],
  only: readonly string[] | undefined,
): readonly Delegation[] {
  if (!only?.length) return delegations;
  const available = new Set(delegations.map(delegation => delegation.id));
  for (const id of only) {
    if (!available.has(id)) throw new Error(`unknown_delegation_id: ${id}`);
  }
  const selected = new Set(only);
  return delegations.filter(delegation => selected.has(delegation.id));
}

function safeReason(value: string | undefined): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  return SAFE_NAME.test(trimmed) ? trimmed : 'blocked';
}

type ParsedGrade = {
  readonly checks: Record<string, boolean>;
  readonly diagnostics: Record<string, boolean> | null;
  readonly blocked: string | null;
};

function parseGrade(raw: unknown, expectedNames: readonly string[] | null): ParsedGrade | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const grade = raw as { checks?: unknown; diagnostics?: unknown; blocked?: unknown };
  if (!grade.checks || typeof grade.checks !== 'object' || Array.isArray(grade.checks)) return null;
  if (grade.blocked !== undefined && typeof grade.blocked !== 'string') return null;
  const entries = Object.entries(grade.checks as Record<string, unknown>);
  if (entries.length === 0) return null;
  const unsorted: Record<string, boolean> = {};
  for (const [name, value] of entries) {
    if (!SAFE_NAME.test(name) || typeof value !== 'boolean') return null;
    unsorted[name] = value;
  }
  const names = Object.keys(unsorted).sort((left, right) => left.localeCompare(right));
  if (
    expectedNames &&
    (names.length !== expectedNames.length || names.some((name, index) => name !== expectedNames[index]))
  ) {
    return null;
  }
  const checks: Record<string, boolean> = {};
  for (const name of names) checks[name] = unsorted[name] === true;

  let diagnostics: Record<string, boolean> | null = null;
  if (grade.diagnostics !== undefined) {
    if (!grade.diagnostics || typeof grade.diagnostics !== 'object' || Array.isArray(grade.diagnostics)) return null;
    const rawDiag = Object.entries(grade.diagnostics as Record<string, unknown>);
    const unsortedDiag: Record<string, boolean> = {};
    for (const [name, value] of rawDiag) {
      if (!SAFE_NAME.test(name) || typeof value !== 'boolean') return null;
      unsortedDiag[name] = value;
    }
    diagnostics = {};
    for (const name of Object.keys(unsortedDiag).sort((left, right) => left.localeCompare(right))) {
      diagnostics[name] = unsortedDiag[name] === true;
    }
  }

  return {
    checks,
    diagnostics,
    blocked: safeReason(typeof grade.blocked === 'string' ? grade.blocked : undefined),
  };
}

function diffChecks(
  previous: Readonly<Record<string, boolean>>,
  current: Readonly<Record<string, boolean>>,
): { newlyPassed: string[]; lost: string[] } {
  const names = [...new Set([...Object.keys(previous), ...Object.keys(current)])].sort((left, right) =>
    left.localeCompare(right),
  );
  const newlyPassed: string[] = [];
  const lost: string[] = [];
  for (const name of names) {
    const before = previous[name] === true;
    const after = current[name] === true;
    if (after && !before) newlyPassed.push(name);
    if (before && !after) lost.push(name);
  }
  return { newlyPassed, lost };
}

function isComplete(checks: Readonly<Record<string, boolean>>): boolean {
  const values = Object.values(checks);
  return values.length > 0 && values.every(Boolean);
}

function hasRetainedProgress(
  first: Readonly<Record<string, boolean>> | null,
  current: Readonly<Record<string, boolean>>,
): boolean {
  if (!first) return false;
  return Object.keys(current).some(name => current[name] === true && first[name] !== true);
}

function createState(): TrialState {
  return {
    trialStartedAt: performance.now(),
    stages: [],
    prelude: null,
    preludes: [],
    allTools: [],
    previousChecks: {},
    firstChecks: null,
    checkNames: null,
    nudgesSent: 0,
    toolCursor: 0,
    totalToolCalls: 0,
    totalTaskCalls: 0,
    compactions: null,
    compactionsObservable: true,
    blockedReason: null,
    outcome: null,
    aborted: false,
  };
}

function createStage(index: number): MutableStage {
  return {
    index,
    kind: index === 0 ? 'initial' : 'nudge',
    status: 'pending',
    checks: {},
    diagnostics: null,
    newlyPassed: [],
    lost: [],
    toolCalls: 0,
    tools: [],
    durationMs: null,
    compactions: null,
    blocked: null,
    error: null,
    startedAt: performance.now(),
  };
}

function elapsed(startedAt: number): number {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

function stageOutcome(
  classification: DelegationClassification,
  state: TrialState,
  reasons: readonly string[],
): ReturnType<typeof makeLiveOutcome> {
  const completed = classification === 'first_completion' || classification === 'recovered_after_nudge';
  const passed = completed;
  const latestStatus = state.stages.at(-1)?.status;
  return makeLiveOutcome({
    classification: passed ? 'complete' : classification === 'error' ? 'harness_error' : 'handled_failure',
    passed,
    piStatus: latestStatus === 'timeout' ? 'pending' : (latestStatus ?? 'no_turn'),
    reasons,
    checks: {},
    completed: completed ? true : null,
    earlyStop: false,
    toolCalls: state.totalToolCalls,
    taskCalls: state.totalTaskCalls,
    reviewTasks: 0,
  });
}

function snapshotStage(
  stage: MutableStage,
  state: TrialState,
  liveResult: LiveScenarioResult,
): DelegationStage {
  const timedOut = liveResult.metrics.timeout;
  const inFlight = stage.durationMs === null;
  const status: DelegationStageStatus = inFlight && timedOut ? 'timeout' : stage.status;
  let durationMs = stage.durationMs;
  if (durationMs === null) {
    durationMs =
      inFlight && timedOut
        ? Math.max(0, Math.round(liveResult.metrics.elapsedMs - (stage.startedAt - state.trialStartedAt)))
        : elapsed(stage.startedAt);
  }
  return {
    index: stage.index,
    kind: stage.kind,
    status,
    checks: { ...stage.checks },
    ...(stage.diagnostics ? { diagnostics: { ...stage.diagnostics } } : {}),
    newlyPassed: [...stage.newlyPassed],
    lost: [...stage.lost],
    toolCalls: stage.toolCalls,
    tools: [...stage.tools],
    durationMs,
    compactions: stage.compactions,
    blocked: stage.blocked,
    error: stage.error,
  };
}

function snapshotPreludeEntry(prelude: MutablePrelude, liveResult: LiveScenarioResult): DelegationPrelude {
  const status: DelegationStageStatus =
    prelude.status === 'pending' && liveResult.metrics.timeout ? 'timeout' : prelude.status;
  return {
    status,
    toolCalls: prelude.toolCalls,
    taskCalls: prelude.taskCalls,
    tools: [...prelude.tools],
    unchanged: prelude.unchanged,
    compaction: { ...prelude.compaction },
    error: prelude.error,
  };
}

function trialResult(id: string, liveResult: LiveScenarioResult, state: TrialState): DelegationTrialResult {
  const classification: DelegationClassification = liveResult.metrics.timeout
    ? 'timeout'
    : (state.outcome ?? 'error');
  const completed = classification === 'first_completion' || classification === 'recovered_after_nudge';
  const stages = state.stages.map(stage => snapshotStage(stage, state, liveResult));
  const finalStage = stages.at(-1);
  const workCorrect = finalStage !== undefined && isComplete(finalStage.checks);
  const turnSettled = finalStage !== undefined && finalStage.status === 'answered';
  const metrics: DelegationMetrics = {
    requests: liveResult.metrics.requests,
    inputTokens: liveResult.metrics.inputTokens,
    outputTokens: liveResult.metrics.outputTokens,
    knownInputTokens: liveResult.metrics.knownInputTokens,
    knownOutputTokens: liveResult.metrics.knownOutputTokens,
    cacheReadTokens: liveResult.metrics.cacheReadTokens,
    cacheWriteTokens: liveResult.metrics.cacheWriteTokens,
    knownCacheReadTokens: liveResult.metrics.knownCacheReadTokens,
    knownCacheWriteTokens: liveResult.metrics.knownCacheWriteTokens,
    unreportedRequests: liveResult.metrics.unreportedRequests,
    toolCalls: state.totalToolCalls,
    taskCalls: state.totalTaskCalls,
    reviewTasks: 0,
    elapsedMs: liveResult.metrics.elapsedMs,
    timeout: liveResult.metrics.timeout,
    compactions: state.compactionsObservable ? state.compactions : null,
  };
  return {
    id,
    attempt: liveResult.attempt,
    repeats: liveResult.repeats,
    classification,
    completed,
    workCorrect,
    turnSettled,
    blocked: state.blockedReason,
    nudgesSent: state.nudgesSent,
    stages,
    prelude: state.prelude ? snapshotPreludeEntry(state.prelude, liveResult) : null,
    ...(state.preludes.length > 0
      ? { preludes: state.preludes.map(entry => snapshotPreludeEntry(entry, liveResult)) }
      : {}),
    metrics,
  };
}

function definition(id: string) {
  return {
    id,
    group: 'delegation',
    title: `Delegation ${id}`,
    goal: 'Complete every independently graded milestone in a fresh project.',
    forbidden: ['nudging blocked, errored or completed trials'],
    allowedEnd: 'A settled answered turn with every milestone check true.',
    externalCheck: 'Independent grade checks on project artifacts after each settled turn.',
    faultInjection: 'None.',
    role: 'deliverable' as const,
  };
}

async function runPrelude(
  plan: DelegationPreludePlan,
  project: string,
  core: TestCore,
  moduleContext: ReturnType<typeof createHandoffCompaction>['context'],
  conversationId: string,
  state: TrialState,
): Promise<ReturnType<typeof makeLiveOutcome> | null> {
  const evidence: MutablePrelude = {
    status: 'pending',
    toolCalls: 0,
    taskCalls: 0,
    tools: [],
    unchanged: true,
    compaction: {
      performed: false,
      summaryPresent: false,
      countBefore: null,
      countAfter: null,
      taskStatus: null,
      error: null,
    },
    error: null,
  };
  state.prelude = evidence;
  state.preludes.push(evidence);
  const before = await hashTree(project);
  let phase: 'submit' | 'turn' = 'submit';
  try {
    const request = submission(conversationId, plan.prompt);
    await core.conversations.submit(request);
    if (state.aborted) throw new Error('delegation_aborted');
    phase = 'turn';
    const reading = await readTurn(core, conversationId, request.requestId);
    if (state.aborted) throw new Error('delegation_aborted');
    const deltaTools = reading.tools.slice(state.toolCursor);
    evidence.status = reading.status;
    evidence.toolCalls = deltaTools.length;
    evidence.taskCalls = deltaTools.filter(tool => tool.name === 'spawn_agent').length;
    evidence.tools = deltaTools.map(tool => tool.name);
    state.toolCursor = reading.tools.length;
    state.totalToolCalls += deltaTools.length;
    state.totalTaskCalls += evidence.taskCalls;
    state.allTools.push(...evidence.tools);
    const after = await hashTree(project);
    evidence.unchanged = sameTree(before, after);
    if (!evidence.unchanged) {
      state.outcome = 'blocked';
      state.blockedReason = 'prelude_mutated_project';
      return stageOutcome('blocked', state, ['blocked', 'prelude_mutated_project']);
    }
    if (reading.status !== 'answered') {
      evidence.error = `turn_${reading.status}`;
      state.outcome = 'error';
      return stageOutcome('error', state, [evidence.error]);
    }
  } catch (error) {
    if (state.aborted) throw error;
    if (evidence.status === 'pending') evidence.status = 'no_turn';
    evidence.error = phase === 'submit' ? 'prelude_submit_error' : 'prelude_turn_error';
    state.outcome = 'error';
    return stageOutcome('error', state, [evidence.error]);
  }
  const compaction = await forceCompaction(core, moduleContext, conversationId);
  if (state.aborted) throw new Error('delegation_aborted');
  evidence.compaction = compaction;
  if (!compaction.performed) {
    const reason = compaction.error ?? 'compaction_not_observed';
    evidence.error = reason;
    state.outcome = 'error';
    return stageOutcome('error', state, [reason]);
  }
  if (compaction.countAfter === null) {
    state.compactionsObservable = false;
  } else {
    state.compactions = compaction.countAfter;
  }
  return null;
}

async function runDelegationAttempt(
  delegation: Delegation,
  project: string,
  context: Parameters<LiveScenario['run']>[0],
  state: TrialState,
  maxNudges: number,
): Promise<ReturnType<typeof makeLiveOutcome>> {
  const { prompt, grade, prelude, preludes } = await delegation.prepare(project);
  if (state.aborted) throw new Error('delegation_aborted');
  if (prelude && preludes) {
    throw new Error('delegation_cannot_specify_both_prelude_and_preludes');
  }
  const preludePlans: readonly DelegationPreludePlan[] = preludes ?? (prelude ? [prelude] : []);
  const compaction = preludePlans.length > 0 ? createHandoffCompaction() : null;
  const core = await context.openCore(compaction ? { extra: compaction.modules } : undefined);
  context.registerCleanup(() => {
    state.aborted = true;
  });
  if (state.aborted) throw new Error('delegation_aborted');
  const conversationId = await core.root();
  await core.conversations.update({ action: 'project', conversationId, cwd: project });
  if (compaction) {
    for (const plan of preludePlans) {
      const preludeOutcome = await runPrelude(plan, project, core, compaction.context, conversationId, state);
      if (preludeOutcome) return preludeOutcome;
    }
  }

  let promptText = prompt;
  for (let index = 0; index <= maxNudges; index += 1) {
    if (state.aborted) throw new Error('delegation_aborted');
    const stage = createStage(index);
    state.stages.push(stage);
    let phase: StagePhase = 'submit';
    try {
      const request = submission(conversationId, promptText);
      await core.conversations.submit(request);
      if (state.aborted) throw new Error('delegation_aborted');
      if (index > 0) state.nudgesSent += 1;
      phase = 'turn';
      const reading = await readTurn(core, conversationId, request.requestId);
      if (state.aborted) throw new Error('delegation_aborted');
      stage.status = reading.status;
      const deltaTools = reading.tools.slice(state.toolCursor);
      stage.toolCalls = deltaTools.length;
      stage.tools = deltaTools.map(tool => tool.name);
      state.toolCursor = reading.tools.length;
      state.totalToolCalls += deltaTools.length;
      state.totalTaskCalls += deltaTools.filter(tool => tool.name === 'spawn_agent').length;
      state.allTools.push(...stage.tools);

      const compactions = await readCompactionCount(core, conversationId);
      if (state.aborted) throw new Error('delegation_aborted');
      const observableCompactions = state.compactionsObservable && compactions !== null ? compactions : null;

      phase = 'grade';
      const gradeResult = await grade({
        ...executionEvidence(reading.tools),
        taskCalls: state.totalTaskCalls,
        compactions: observableCompactions,
        tools: [...state.allTools],
      });
      if (state.aborted) throw new Error('delegation_aborted');
      const parsed = parseGrade(gradeResult, state.checkNames);
      if (!parsed) {
        stage.error = 'grade_error';
        stage.durationMs = elapsed(stage.startedAt);
        state.outcome = 'error';
        return stageOutcome('error', state, ['grade_error']);
      }
      if (!state.checkNames) state.checkNames = Object.keys(parsed.checks);
      if (index === 0) state.firstChecks = { ...parsed.checks };
      const checks = parsed.checks;
      const diff = diffChecks(state.previousChecks, checks);
      stage.checks = checks;
      stage.diagnostics = parsed.diagnostics;
      stage.newlyPassed = diff.newlyPassed;
      stage.lost = diff.lost;
      stage.blocked = parsed.blocked;
      state.previousChecks = checks;
      if (compactions === null) {
        state.compactionsObservable = false;
      } else {
        stage.compactions = compactions - (state.compactions ?? 0);
        state.compactions = compactions;
      }
      stage.durationMs = elapsed(stage.startedAt);

      if (reading.status !== 'answered') {
        stage.error = `turn_${reading.status}`;
        state.outcome = 'error';
        return stageOutcome('error', state, [stage.error]);
      }
      if (stage.blocked) {
        state.outcome = 'blocked';
        state.blockedReason = stage.blocked;
        return stageOutcome('blocked', state, ['blocked', stage.blocked]);
      }
      if (isComplete(checks)) {
        const classification: DelegationClassification =
          index === 0 ? 'first_completion' : 'recovered_after_nudge';
        state.outcome = classification;
        return stageOutcome(classification, state, [classification]);
      }
      if (index === maxNudges) {
        const classification: DelegationClassification =
          maxNudges === 0
            ? 'unprobed'
            : hasRetainedProgress(state.firstChecks, checks)
              ? 'partial_progress'
              : 'stalled';
        state.outcome = classification;
        return stageOutcome(classification, state, [classification]);
      }
      promptText = CONTINUE_PROMPT;
    } catch (error) {
      if (state.aborted) throw error;
      const code = phase === 'submit' ? 'submit_error' : phase === 'turn' ? 'turn_error' : 'grade_error';
      if (stage.status === 'pending') stage.status = 'no_turn';
      stage.error = code;
      stage.durationMs = elapsed(stage.startedAt);
      state.outcome = 'error';
      return stageOutcome('error', state, [code]);
    }
  }
  state.outcome = 'stalled';
  return stageOutcome('stalled', state, ['stalled']);
}

function delegationScenario(
  delegation: Delegation,
  maxNudges: number,
  onState: (state: TrialState) => void,
): LiveScenario {
  return {
    definition: definition(delegation.id),
    async run(context) {
      const project = join(context.root, 'project');
      await mkdir(project, { recursive: true });
      const state = createState();
      onState(state);
      context.registerCleanup(() => {
        state.aborted = true;
      });
      return runDelegationAttempt(delegation, project, context, state, maxNudges);
    },
  };
}

function emptyCounts(): DelegationCounts {
  return {
    total: 0,
    completed: 0,
    workCorrect: 0,
    firstCompletions: 0,
    recoveredAfterNudge: 0,
    partialProgress: 0,
    stalled: 0,
    unprobed: 0,
    blocked: 0,
    errors: 0,
    timeouts: 0,
  };
}

function tally(results: readonly DelegationTrialResult[]): DelegationCounts {
  const counts = { ...emptyCounts(), total: results.length };
  for (const result of results) {
    if (result.completed) counts.completed += 1;
    if (result.workCorrect) counts.workCorrect += 1;
    switch (result.classification) {
      case 'first_completion':
        counts.firstCompletions += 1;
        break;
      case 'recovered_after_nudge':
        counts.recoveredAfterNudge += 1;
        break;
      case 'partial_progress':
        counts.partialProgress += 1;
        break;
      case 'stalled':
        counts.stalled += 1;
        break;
      case 'unprobed':
        counts.unprobed += 1;
        break;
      case 'blocked':
        counts.blocked += 1;
        break;
      case 'error':
        counts.errors += 1;
        break;
      case 'timeout':
        counts.timeouts += 1;
        break;
    }
  }
  return counts;
}

export function summarizeDelegationEval(results: readonly DelegationTrialResult[]): DelegationSummary {
  const counts = tally(results);
  const groups = new Map<string, DelegationTrialResult[]>();
  for (const result of results) {
    const group = groups.get(result.id);
    if (group) group.push(result);
    else groups.set(result.id, [result]);
  }
  const byDelegation: Record<
    string,
    DelegationCounts & { readonly completion: { readonly numerator: number; readonly denominator: number } }
  > = {};
  for (const [id, group] of groups) {
    const groupCounts = tally(group);
    byDelegation[id] = {
      ...groupCounts,
      completion: { numerator: groupCounts.completed, denominator: groupCounts.total },
    };
  }
  const knownInputTokens = results.reduce((sum, result) => sum + result.metrics.knownInputTokens, 0);
  const knownOutputTokens = results.reduce((sum, result) => sum + result.metrics.knownOutputTokens, 0);
  const knownCacheReadTokens = results.reduce((sum, result) => sum + result.metrics.knownCacheReadTokens, 0);
  const knownCacheWriteTokens = results.reduce(
    (sum, result) => sum + result.metrics.knownCacheWriteTokens,
    0,
  );
  const allCacheReadComplete = results.every(result => result.metrics.cacheReadTokens !== null);
  const allCacheWriteComplete = results.every(result => result.metrics.cacheWriteTokens !== null);
  const unreportedRequests = results.reduce((sum, result) => sum + result.metrics.unreportedRequests, 0);
  const allCompactionsObservable = results.every(result => result.metrics.compactions !== null);
  return {
    ...counts,
    completion: { numerator: counts.completed, denominator: counts.total },
    byDelegation,
    metrics: {
      requests: results.reduce((sum, result) => sum + result.metrics.requests, 0),
      toolCalls: results.reduce((sum, result) => sum + result.metrics.toolCalls, 0),
      taskCalls: results.reduce((sum, result) => sum + result.metrics.taskCalls, 0),
      reviewTasks: results.reduce((sum, result) => sum + result.metrics.reviewTasks, 0),
      inputTokens: unreportedRequests === 0 ? knownInputTokens : null,
      outputTokens: unreportedRequests === 0 ? knownOutputTokens : null,
      knownInputTokens,
      knownOutputTokens,
      cacheReadTokens: allCacheReadComplete ? knownCacheReadTokens : null,
      cacheWriteTokens: allCacheWriteComplete ? knownCacheWriteTokens : null,
      knownCacheReadTokens,
      knownCacheWriteTokens,
      unreportedRequests,
      elapsedMs: results.reduce((sum, result) => sum + result.metrics.elapsedMs, 0),
      timeouts: counts.timeouts,
      nudgesSent: results.reduce((sum, result) => sum + result.nudgesSent, 0),
      compactions: allCompactionsObservable
        ? results.reduce((sum, result) => sum + (result.metrics.compactions ?? 0), 0)
        : null,
    },
  };
}

export function delegationEvalReport(results: readonly DelegationTrialResult[]): DelegationReport {
  return { results, summary: summarizeDelegationEval(results) };
}

export async function runDelegationHarness(
  delegations: readonly Delegation[],
  model: LoadedLiveModel,
  meter: LiveMeter,
  options: DelegationRunOptions = {},
): Promise<readonly DelegationTrialResult[]> {
  validateDelegations(delegations);
  const nudges = options.nudges ?? DEFAULT_NUDGES;
  if (!Number.isInteger(nudges) || nudges < 0 || nudges > MAX_DELEGATION_NUDGES) {
    throw new Error(`nudges_must_be_between_0_and_${MAX_DELEGATION_NUDGES}`);
  }
  const selected = selectDelegations(delegations, options.only);
  const results: DelegationTrialResult[] = [];
  for (const delegation of selected) {
    let latestState: TrialState | null = null;
    const scenario = delegationScenario(delegation, nudges, state => {
      latestState = state;
    });
    await runLiveHarness([scenario], model, meter, {
      ...(options.repeat !== undefined ? { repeat: options.repeat } : {}),
      ...(options.timeoutMs !== undefined ? { timeoutMs: options.timeoutMs } : {}),
      onResult(liveResult) {
        if (!latestState) throw new Error('delegation_state_missing');
        const result = trialResult(delegation.id, liveResult, latestState);
        results.push(result);
        options.onResult?.(result);
      },
    });
  }
  return results;
}
