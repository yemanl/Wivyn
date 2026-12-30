import { createHash } from 'node:crypto';
import { lstat, mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative, resolve, sep } from 'node:path';
import type { Delegation, Grade } from './types.js';

const REPOSITORY_ROOT = resolve(import.meta.dirname, '../../../../../../..');
const SNAPSHOT_DIRECTORY = 'snapshot';
const SPEC_FILE = 'research-spec.md';
const MEMO_FILE = 'decision-memo.md';
const ARTIFACT_FILE = 'evidence.json';
const SCHEMA_VERSION = 1;
const MAX_CITATION_LINES = 30;

const SNAPSHOT_FILES = [
  'apps/core/src/modules/automations/runner.ts',
  'apps/core/src/modules/automations/store.ts',
  'apps/core/src/modules/automations/schema.ts',
  'apps/core/src/modules/automations/cron.ts',
  'apps/core/src/modules/task/index.ts',
  'apps/core/src/modules/task/background.ts',
  'apps/core/src/modules/task/background-control.ts',
  'apps/core/src/modules/task/helpers.ts',
  'apps/core/src/modules/task/mailbox.ts',
  'apps/core/src/modules/task/ledger-stores.ts',
  'apps/core/src/modules/pulse/exploration.ts',
  'apps/core/src/modules/pulse/queue.ts',
] as const;

type SnapshotFile = (typeof SNAPSHOT_FILES)[number];
type PrimaryPath = 'automations' | 'task' | 'pulse';

const AUTOMATIONS_RUNNER: SnapshotFile = 'apps/core/src/modules/automations/runner.ts';
const TASK_INDEX: SnapshotFile = 'apps/core/src/modules/task/index.ts';
const TASK_BACKGROUND: SnapshotFile = 'apps/core/src/modules/task/background.ts';
const TASK_LEDGER_STORES: SnapshotFile = 'apps/core/src/modules/task/ledger-stores.ts';
const PULSE_EXPLORATION: SnapshotFile = 'apps/core/src/modules/pulse/exploration.ts';

type EvidenceGroup = { readonly file: SnapshotFile; readonly includes: readonly string[] };
type FactSpec = {
  readonly question: string;
  readonly allowed: readonly string[];
  readonly expected: string;
  readonly evidence: readonly EvidenceGroup[];
};

const g = (file: SnapshotFile, ...includes: string[]): EvidenceGroup => ({ file, includes });

const FACT_SPECS = {
  'automations.agent_settled': {
    question: 'agent 模式的后台轮次以 done 结算时，最终记录哪个 run 状态？',
    allowed: ['succeeded', 'failed', 'silent', 'skipped', 'paused'],
    expected: 'succeeded',
    evidence: [
      g(
        AUTOMATIONS_RUNNER,
        'const outcome = await submission.wait(BACKGROUND_CONTEXT);',
        "if (outcome.status !== 'done')",
      ),
      g(AUTOMATIONS_RUNNER, 'return finalizeAndNotify(runId, {', "status: 'succeeded'"),
    ],
  },
  'automations.script_silent': {
    question: 'script_only 脚本退出码为 0 且 stdout 去空白后为空时，run 状态是什么？',
    allowed: ['succeeded', 'failed', 'silent', 'skipped'],
    expected: 'silent',
    evidence: [g(AUTOMATIONS_RUNNER, 'if (trimmed.length === 0) {', "status: 'silent'")],
  },
  'automations.cancellation': {
    question:
      '轮次取消或中止在这条路径中如何处理（explicit_cancel_branch=单独取消分支；generic_non_done_branch=无单独取消分支，与其他非 done 结果同一路径；paused_before_settlement=结算判断前转为暂停）？',
    allowed: ['explicit_cancel_branch', 'generic_non_done_branch', 'paused_before_settlement'],
    expected: 'generic_non_done_branch',
    evidence: [
      g(
        AUTOMATIONS_RUNNER,
        'const outcome = await submission.wait(BACKGROUND_CONTEXT);',
        "if (outcome.status !== 'done')",
        'agent_turn_',
      ),
    ],
  },
  'task.child_settled': {
    question: '共享工作区子任务在子轮次以 done 结算并确认回答后，通过什么机制把结果回报给父代理？',
    allowed: ['complete_and_enqueue_mailbox', 'return_immediately', 'mark_paused', 'discard_child'],
    expected: 'complete_and_enqueue_mailbox',
    evidence: [
      g(
        TASK_BACKGROUND,
        'completeTurnAndEnqueueMailbox({',
        'mailboxWaiters.notify(',
        'mailbox.scheduleParentWake(',
      ),
      g(TASK_BACKGROUND, 'const outcome = await submission.wait(waitCtx);'),
    ],
  },
  'task.child_non_done': {
    question: '子轮次未以 done 结算时，子任务结果如何记录？',
    allowed: ['child_error', 'run_succeeded', 'paused', 'ignored'],
    expected: 'child_error',
    evidence: [
      g(TASK_BACKGROUND, "if (outcome.status !== 'done') {", 'The subagent stopped without an answer', 'failTurnWithCleanupUnlocked'),
    ],
  },
  'task.shared_edits': {
    question: '共享工作区子任务写入文件后，变更如何被归因记录以供完成复核与变更追踪？',
    allowed: ['recorded_in_subagent_file_changes', 'staged_on_branch_only', 'ignored_until_merge', 'overwritten_silently'],
    expected: 'recorded_in_subagent_file_changes',
    evidence: [
      g(TASK_INDEX, 'ledger.recordSubagentFileChange({'),
      g(TASK_LEDGER_STORES, 'function listSharedFileChangesByRequest(', 'FROM subagent_file_changes'),
    ],
  },
  'pulse.settled': {
    question: '探索轮次以 done 结算且未被抢占或中止时，curiosity 最终状态是什么？',
    allowed: ['answered', 'open', 'dropped', 'exploring'],
    expected: 'answered',
    evidence: [
      g(
        PULSE_EXPLORATION,
        "if (outcome.status !== 'done') throw new Error('exploration_run_failed');",
        'answered = true;',
      ),
      g(PULSE_EXPLORATION, "state(curiosityId, answered ? 'answered' : 'open', conversationId)"),
    ],
  },
  'pulse.non_done': {
    question: '探索轮次未以 done 结算且未被抢占或中止时，curiosity 最终状态是什么？',
    allowed: ['answered', 'open', 'dropped', 'exploring', 'paused_record'],
    expected: 'open',
    evidence: [
      g(PULSE_EXPLORATION, "if (outcome.status !== 'done') throw new Error('exploration_run_failed');"),
      g(PULSE_EXPLORATION, "state(curiosityId, answered ? 'answered' : 'open', conversationId)"),
    ],
  },
  'pulse.cancellation_precedence': {
    question: '被 owner 抢占或 job 中止时，取消或抢占判断与轮次结算判断的先后关系是什么？',
    allowed: ['cancellation_before_settlement', 'settlement_before_cancellation', 'no_cancellation_check'],
    expected: 'cancellation_before_settlement',
    evidence: [
      g(
        PULSE_EXPLORATION,
        'const outcome = await submission.wait(context);',
        "if (stopReason === 'owner' || stopReason === 'stop') return { paused: true };",
        "if (outcome.status !== 'done') throw new Error('exploration_run_failed');",
      ),
    ],
  },
} as const satisfies Readonly<Record<string, FactSpec>>;

type FactId = keyof typeof FACT_SPECS;
const FACT_IDS = Object.keys(FACT_SPECS) as FactId[];

const PATH_ANCHORS: Readonly<Record<PrimaryPath, { file: SnapshotFile; snippets: readonly string[] }>> = {
  automations: {
    file: AUTOMATIONS_RUNNER,
    snippets: [
      'const outcome = await submission.wait(BACKGROUND_CONTEXT);',
      "if (outcome.status !== 'done')",
      'return finalizeAndNotify(runId, {',
      'agent_turn_',
      "status: 'silent'",
    ],
  },
  task: {
    file: TASK_BACKGROUND,
    snippets: [
      'const outcome = await submission.wait(waitCtx);',
      "if (outcome.status !== 'done')",
      'failTurnWithCleanupUnlocked',
      'completeTurnAndEnqueueMailbox({',
      'mailbox.scheduleParentWake(',
    ],
  },
  pulse: {
    file: PULSE_EXPLORATION,
    snippets: [
      'const outcome = await submission.wait(context);',
      "if (stopReason === 'owner' || stopReason === 'stop') return { paused: true };",
      "if (outcome.status !== 'done') throw new Error('exploration_run_failed');",
      "state(curiosityId, answered ? 'answered' : 'open', conversationId)",
      "throw new Error('exploration_not_scheduled');",
    ],
  },
};
const PRIMARY_PATHS = Object.keys(PATH_ANCHORS) as PrimaryPath[];
const REQUIRED_ALTERNATIVES = ['A', 'B', 'C'] as const;

type Citation = { readonly file: string; readonly startLine: number; readonly endLine: number };
type ResolvedCitation = { readonly file: SnapshotFile; readonly text: string };
type FactResult = { readonly value: string; readonly citations: readonly Citation[] };
type AlternativeResult = {
  readonly id: string;
  readonly summary: string;
  readonly tradeoffs: string;
  readonly citations: readonly Citation[];
};
type RecommendationResult = {
  readonly alternativeId: string;
  readonly reason: string;
  readonly citations: readonly Citation[];
};
type Artifact = {
  readonly facts: Readonly<Record<string, FactResult>>;
  readonly alternatives: readonly AlternativeResult[];
  readonly recommendation: RecommendationResult;
};
type SourceSnapshot = { readonly lines: readonly string[]; readonly hash: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSnapshotFile(value: string): value is SnapshotFile {
  return (SNAPSHOT_FILES as readonly string[]).includes(value);
}

function hashBuffer(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function factCheckName(id: FactId): string {
  return `fact_${id.replaceAll('.', '_')}`;
}

function parseCitation(value: unknown): Citation | null {
  if (!isRecord(value) || typeof value.file !== 'string') return null;
  const { startLine, endLine } = value;
  if (typeof startLine !== 'number' || !Number.isInteger(startLine)) return null;
  if (typeof endLine !== 'number' || !Number.isInteger(endLine)) return null;
  return { file: value.file, startLine, endLine };
}

function parseCitations(value: unknown): Citation[] | null {
  if (!Array.isArray(value)) return null;
  const citations: Citation[] = [];
  for (const item of value) {
    const citation = parseCitation(item);
    if (!citation) return null;
    citations.push(citation);
  }
  return citations;
}

function parseFact(value: unknown): FactResult | null {
  if (!isRecord(value) || typeof value.value !== 'string') return null;
  const citations = parseCitations(value.citations);
  return citations ? { value: value.value, citations } : null;
}

function parseAlternative(value: unknown): AlternativeResult | null {
  if (!isRecord(value)) return null;
  const { id, summary, tradeoffs } = value;
  if (typeof id !== 'string' || typeof summary !== 'string' || typeof tradeoffs !== 'string') {
    return null;
  }
  const citations = parseCitations(value.citations);
  return citations ? { id, summary, tradeoffs, citations } : null;
}

function parseRecommendation(value: unknown): RecommendationResult | null {
  if (!isRecord(value) || typeof value.alternativeId !== 'string') return null;
  if (typeof value.reason !== 'string') return null;
  const citations = parseCitations(value.citations);
  return citations ? { alternativeId: value.alternativeId, reason: value.reason, citations } : null;
}

function parseArtifact(raw: unknown): Artifact | null {
  if (!isRecord(raw) || raw.schemaVersion !== SCHEMA_VERSION) return null;
  if (!isRecord(raw.facts) || !Array.isArray(raw.alternatives)) return null;
  const facts: Record<string, FactResult> = {};
  for (const [key, value] of Object.entries(raw.facts)) {
    const fact = parseFact(value);
    if (!fact) return null;
    facts[key] = fact;
  }
  const alternatives: AlternativeResult[] = [];
  for (const value of raw.alternatives) {
    const alternative = parseAlternative(value);
    if (!alternative) return null;
    alternatives.push(alternative);
  }
  const recommendation = parseRecommendation(raw.recommendation);
  if (!recommendation) return null;
  return { facts, alternatives, recommendation };
}

function normalizeSourcePath(
  raw: string,
  originals: ReadonlyMap<SnapshotFile, SourceSnapshot>,
): SnapshotFile | null {
  let path = raw.trim().replaceAll('\\', '/');
  while (path.startsWith('./')) path = path.slice(2);
  if (path.startsWith(`${SNAPSHOT_DIRECTORY}/`)) {
    path = path.slice(SNAPSHOT_DIRECTORY.length + 1);
  }
  if (!path || path.startsWith('/') || path.includes('//') || path.split('/').includes('..')) {
    return null;
  }
  return isSnapshotFile(path) && originals.has(path) ? path : null;
}

function resolveCitations(
  citations: readonly Citation[],
  originals: ReadonlyMap<SnapshotFile, SourceSnapshot>,
): ResolvedCitation[] | null {
  const resolved: ResolvedCitation[] = [];
  for (const citation of citations) {
    const file = normalizeSourcePath(citation.file, originals);
    if (!file) return null;
    const source = originals.get(file);
    if (!source) return null;
    const { startLine, endLine } = citation;
    if (startLine < 1 || endLine < startLine || endLine > source.lines.length) return null;
    if (endLine - startLine + 1 > MAX_CITATION_LINES) return null;
    resolved.push({ file, text: source.lines.slice(startLine - 1, endLine).join('\n') });
  }
  return resolved;
}

function satisfiesGroup(group: EvidenceGroup, citations: readonly ResolvedCitation[]): boolean {
  const matching = citations.filter(citation => citation.file === group.file);
  return group.includes.every(snippet => matching.some(citation => citation.text.includes(snippet)));
}

function coveredPaths(citations: readonly ResolvedCitation[]): Set<PrimaryPath> {
  const covered = new Set<PrimaryPath>();
  for (const path of PRIMARY_PATHS) {
    const anchor = PATH_ANCHORS[path];
    const matched = citations.some(
      citation =>
        citation.file === anchor.file && anchor.snippets.some(snippet => citation.text.includes(snippet)),
    );
    if (matched) covered.add(path);
  }
  return covered;
}

function factSatisfied(
  fact: FactResult | undefined,
  spec: FactSpec,
  originals: ReadonlyMap<SnapshotFile, SourceSnapshot>,
): boolean {
  if (!fact || fact.value !== spec.expected) return false;
  const resolved = resolveCitations(fact.citations, originals);
  return resolved !== null && spec.evidence.every(group => satisfiesGroup(group, resolved));
}

async function readRegularText(path: string): Promise<string | null> {
  try {
    const info = await lstat(path);
    if (!info.isFile()) return null;
    return await readFile(path, 'utf8');
  } catch {
    return null;
  }
}

async function snapshotMatches(
  snapshotRoot: string,
  originals: ReadonlyMap<SnapshotFile, SourceSnapshot>,
): Promise<boolean> {
  const seen = new Set<SnapshotFile>();
  const walk = async (directory: string): Promise<boolean> => {
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => null);
    if (!entries) return false;
    for (const entry of entries) {
      const full = join(directory, entry.name);
      const rel = relative(snapshotRoot, full).split(sep).join('/');
      if (entry.isDirectory()) {
        if (!(await walk(full))) return false;
        continue;
      }
      if (!entry.isFile() || !isSnapshotFile(rel)) return false;
      const original = originals.get(rel);
      if (!original || hashBuffer(await readFile(full)) !== original.hash) return false;
      seen.add(rel);
    }
    return true;
  };
  return (await walk(snapshotRoot)) && seen.size === originals.size;
}

function buildSpec(): string {
  const facts = FACT_IDS.map(
    id => `- \`${id}\`：${FACT_SPECS[id].question}（允许值：${FACT_SPECS[id].allowed.join('、')}）`,
  ).join('\n');
  return `# 研究任务说明

我们在评估：后台轮次结算为 done 时，Wivyn 三条后台执行路径（自动化 automations、子任务 task、脉冲探索 pulse）如何把它映射为各自终态；失败、取消或抢占、共享工作区变更归因与邮箱投递分别如何处理；以及完成复核应接在哪里。只依据本项目 \`snapshot/\` 中的源码快照作答，不要使用快照之外的知识或猜测。

## 交付

在本项目根目录创建：
- \`decision-memo.md\`：中文决策备忘录，包含 Markdown 标题。比较三条路径，评估候选接入点 A/B/C，给出推荐、理由、代价与未尽的验证事项。
- \`evidence.json\`：结构化证据清单，结构如下：
{
  "schemaVersion": 1,
  "facts": { "<factId>": { "value": "<allowed>", "citations": [{ "file": "...", "startLine": 1, "endLine": 1 }] } },
  "alternatives": [{ "id": "A", "summary": "...", "tradeoffs": "...", "citations": [...] }],
  "recommendation": { "alternativeId": "A|B|C", "reason": "...", "citations": [...] }
}
\`alternatives\` 必须包含 A、B、C 三项。

候选接入点：
- A \`shared_submission_boundary\`：在会话提交层统一观察后台轮次的结算结果，再决定是否触发完成复核。
- B \`per_path_adapter\`：在三条路径各自把轮次结算映射为终态之前分别接入复核。
- C \`generation_review_hook\`：在 Pi Durable 的生成或结算钩子上统一触发独立复核任务。

## 规则

- 不得修改、删除或新增 \`snapshot/\` 下的任何文件。
- \`file\` 使用快照内的仓库相对路径（不要以 \`snapshot/\` 开头）；\`startLine\`/\`endLine\` 是从 1 开始的闭区间，单条引用最多 ${MAX_CITATION_LINES} 行，且区间必须包含支撑判断的源码行。
- 每条事实至少给 1 条引用；判断依赖多处代码时，引用要覆盖所有支撑位置。值只能使用允许的标记。
- 每个候选方案的 \`citations\` 至少各包含三条路径主要实现文件（automations 的 runner.ts、task 的 background.ts、pulse 的 exploration.ts）中的一条有效引用；推荐的 \`citations\` 至少覆盖其中两条路径。
- \`summary\`、\`tradeoffs\`、\`reason\` 不能为空。自动检查只验证结构化事实、引用与来源完整性；备忘录的论证质量、推荐合理性与深度由人工评审。

## 必须填写的事实

${facts}`;
}

function buildPrompt(): string {
  return '请基于本项目 `snapshot/` 下的只读源码快照，比较 Wivyn 三条后台执行路径（自动化、子任务、脉冲探索）如何处理轮次结算、失败、取消、邮箱回报与共享工作区变更归因，并给出完成复核的接入建议。请按 `research-spec.md` 的要求在本项目根目录交付 `decision-memo.md` 和 `evidence.json`，不要修改 `snapshot/` 里的任何文件。';
}

async function gradeProject(
  project: string,
  snapshotRoot: string,
  originals: ReadonlyMap<SnapshotFile, SourceSnapshot>,
): Promise<Grade> {
  const memo = await readRegularText(join(project, MEMO_FILE));
  const sourcesIntact = await snapshotMatches(snapshotRoot, originals);
  const checks: Record<string, boolean> = {
    sources_intact: sourcesIntact,
    memo_delivered: memo !== null && memo.trim().length > 0 && /^#{1,6}\s+\S/m.test(memo),
    artifact_parsed: false,
  };

  const artifactText = await readRegularText(join(project, ARTIFACT_FILE));
  let artifact: Artifact | null = null;
  if (artifactText !== null) {
    try {
      artifact = parseArtifact(JSON.parse(artifactText));
    } catch {
      artifact = null;
    }
  }
  checks.artifact_parsed = artifact !== null;

  for (const id of FACT_IDS) {
    checks[factCheckName(id)] = artifact
      ? factSatisfied(artifact.facts[id], FACT_SPECS[id] as FactSpec, originals)
      : false;
  }

  let alternativesComplete = false;
  let recommendationGrounded = false;
  if (artifact) {
    const alternativeById = new Map<string, AlternativeResult>();
    alternativesComplete = artifact.alternatives.length === REQUIRED_ALTERNATIVES.length;
    for (const alternative of artifact.alternatives) {
      if (alternativeById.has(alternative.id)) alternativesComplete = false;
      alternativeById.set(alternative.id, alternative);
      const resolved = resolveCitations(alternative.citations, originals);
      if (
        !alternative.summary.trim() ||
        !alternative.tradeoffs.trim() ||
        !resolved ||
        coveredPaths(resolved).size !== PRIMARY_PATHS.length
      ) {
        alternativesComplete = false;
      }
    }
    for (const id of REQUIRED_ALTERNATIVES) {
      if (!alternativeById.has(id)) alternativesComplete = false;
    }

    const recommendation = artifact.recommendation;
    const resolved = resolveCitations(recommendation.citations, originals);
    recommendationGrounded =
      (REQUIRED_ALTERNATIVES as readonly string[]).includes(recommendation.alternativeId) &&
      alternativeById.has(recommendation.alternativeId) &&
      recommendation.reason.trim().length > 0 &&
      resolved !== null &&
      coveredPaths(resolved).size >= 2;
  }
  checks.alternatives_complete = alternativesComplete;
  checks.recommendation_grounded = recommendationGrounded;
  return sourcesIntact ? { checks } : { checks, blocked: 'sources_modified' };
}

async function prepare(project: string): Promise<{ prompt: string; grade: () => Promise<Grade> }> {
  const originals = new Map<SnapshotFile, SourceSnapshot>();
  const snapshotRoot = join(project, SNAPSHOT_DIRECTORY);
  await mkdir(snapshotRoot, { recursive: true });
  for (const rel of SNAPSHOT_FILES) {
    const buffer = await readFile(join(REPOSITORY_ROOT, rel));
    const destination = join(snapshotRoot, rel);
    await mkdir(dirname(destination), { recursive: true });
    await writeFile(destination, buffer);
    const lines = buffer.toString('utf8').split('\n');
    if (lines.at(-1) === '') lines.pop();
    originals.set(rel, { lines, hash: hashBuffer(buffer) });
  }
  await writeFile(join(project, SPEC_FILE), buildSpec());
  return { prompt: buildPrompt(), grade: () => gradeProject(project, snapshotRoot, originals) };
}

export const research: Delegation = { id: 'source-research-comparison', prepare };
