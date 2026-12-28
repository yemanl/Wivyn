import type { EntryId, EntryRecord, LiveState } from '@earendil-works/pi-durable';
import { ASK_TOOL } from '@wivyn/protocol';
import { defineDoc } from '../../runtime/module.js';
import type { TurnChangeRecord } from '../changes/index.js';
import { statesEqual } from '../../runtime/file-observe.js';

export const MAX_KEPT_TURNS = 200;
export const MAX_COMPLETION_CONTINUATIONS = 1;

export type EvidenceFileEdit = {
  readonly path: string;
  readonly displayPath: string;
  readonly toolName: 'write' | 'edit' | 'task';
  readonly callId: string;
  readonly entryId: number;
  readonly timestamp: number;
  readonly viaSubagent: boolean;
};

export type EvidenceVerificationRun = {
  readonly callId: string;
  readonly toolName: 'bash' | 'process_start' | 'process_output';
  readonly command: string;
  readonly entryId: number;
  readonly timestamp: number;
  readonly exitStatus: 'passed' | 'failed' | 'running';
  readonly exitCode: number | null;
  readonly kind: 'verification' | 'probe' | 'command';
};

export type EvidenceSourceRead = {
  readonly toolName: 'read' | 'grep' | 'find' | 'web_fetch' | 'memory_recall' | 'session_search';
  readonly target: string;
  readonly callId: string;
  readonly entryId: number;
  readonly timestamp: number;
  readonly ok: boolean;
};

export type EvidenceUnresolvedAsk = {
  readonly callId: string;
  readonly question: string;
  readonly entryId: number | null;
  readonly state: 'waiting' | 'aborted' | 'unanswered';
};

export type EvidenceSubagentConflict = {
  readonly callId: string;
  readonly entryId: number;
  conflictFiles: string[];
  stagedBranch?: string;
};

export type EvidenceGapCode =
  | 'stale_verification'
  | 'unverified_changes'
  | 'required_edit_or_verification_missing'
  | 'subagent_conflict_unreported'
  | 'unresolved_ask';

export type TurnCompletionEvidence = {
  readonly requestId: string;
  readonly lastAnswerEntryId: number | null;
  filesEdited: EvidenceFileEdit[];
  hasUnknownShellEffects: boolean;
  verifications: EvidenceVerificationRun[];
  lastEditEntryId: number | null;
  lastPassingVerificationEntryId: number | null;
  staleVerification: boolean;
  sourcesRead: EvidenceSourceRead[];
  unresolvedAsks: EvidenceUnresolvedAsk[];
  subagentConflicts: EvidenceSubagentConflict[];
  continuationCount: number;
  lastFingerprint: string | null;
  gaps: EvidenceGapCode[];
  updatedAt: number;
};

export type TurnSettlementOverride = {
  readonly answerEntryId: number;
  readonly requestId: string | null;
  readonly status: 'failed' | 'cancelled';
  readonly reason: string;
  readonly source: 'review_feedback' | 'run_cut' | 'completion_evidence' | 'generation_task';
  readonly recordedAt: number;
};

export type TurnEvidenceState = {
  turns: TurnCompletionEvidence[];
  settlements: TurnSettlementOverride[];
};

export const TurnEvidenceDoc = defineDoc<TurnEvidenceState>({
  kind: 'wivyn.turn-evidence',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'current',
  initial: () => ({ turns: [], settlements: [] }),
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 50,
});

type ToolCallMeta = {
  readonly callId: string;
  readonly name: string;
  readonly arguments: Record<string, unknown>;
  readonly entryId: EntryId;
  readonly timestamp: number;
};

const SOURCE_READ_TOOLS = new Set<EvidenceSourceRead['toolName']>([
  'read',
  'grep',
  'find',
  'web_fetch',
  'memory_recall',
  'session_search',
]);

const PROBE_COMMAND_PREFIX =
  /^\s*(?:grep|rg|ag|ack|find|fd|ls|ll|cat|head|tail|wc|stat|file|which|pwd|env|printenv|git\s+(?:status|diff|log|show|rev-parse|branch|ls-files))\b/i;

const VERIFICATION_COMMAND_PATTERN = new RegExp(
  [
    '(?:\\b(?:vitest|jest|mocha|pytest|ava|tap|ctest|rspec|phpunit)\\b',
    '|\\b(?:pnpm|npm|yarn|bun)\\s+(?:run\\s+)?(?:test|typecheck|lint|build|check|verify)\\b',
    '|\\b(?:cargo|go|swift|dotnet|mvn|gradle)\\s+(?:test|check|build|clippy|vet)\\b',
    '|\\b(?:tsc|eslint|biome|ruff|mypy|flake8|pyright)\\b',
    '|\\bnode\\b[^\\n]*\\b(?:check|test|verify)\\b',
    '|\\b(?:bash|sh)\\b[^\\n]*\\b(?:check|test|verify)\\b',
    '|\\btest\\b|\\bcheck\\b)',
  ].join(''),
  'i',
);

const NEGATION_PATTERN = new RegExp(
  [
    '(?:\\b(?:not|no|never|unable to|could not|couldn\'t|cannot|can\'t|failed to|didn\'t|did not)\\s+',
    '(?:[a-z]+\\s+){0,2}',
    '(?:fix|repair|verify|pass|complete|resolve|create|schedule|set\\s+up|merge)\\b',
    '|未(?:修复|验证|通过|完成|创建|设置|解决|生效|合并)',
    '|没有(?:修复|验证|通过|完成|创建|设置|解决|生效|合并)',
    '|未能(?:修复|验证|通过|完成|创建|设置|解决|合并)',
    '|无法(?:修复|验证|创建|设置|解决|合并)',
    '|不(?:存在|成功|匹配))',
  ].join(''),
  'i',
);

const CONCRETE_FIX_CLAIM_PATTERN = new RegExp(
  [
    '(?:\\b(?:i(?:\'ve|\\s+have)?\\s+)?(?:fixed|repaired|patched)\\s+(?:the\\s+)?(?:bug|issue|error|problem|failure|file|code|function|script|test|tests|build|[a-z0-9_./-]+\\.[a-z0-9]{1,8})\\b',
    '|\\b(?:updated|edited|modified)\\s+[a-z0-9_./-]+\\.[a-z0-9]{1,8}\\b',
    '|\\bthe\\s+(?:bug|issue|error|problem|failure|file)\\s+(?:is|has\\s+been)\\s+(?:fixed|repaired|patched)\\b',
    '|(?:已修复|修复完成|已修好|改好了)\\s*[^\\s，。！？,.;!?]{1,40}',
    '|(?:问题|bug|错误|故障|文件|代码|脚本|测试)[^\\n。！？]{0,12}(?:已修复|已修好|修复完成|改好了))',
  ].join(''),
  'i',
);

const DIRECT_FIX_CLAIM_PATTERN =
  /^(?:\s*(?:i(?:'ve|\s+have)?\s+)?(?:fixed|repaired|patched)(?:\s+(?:it|this|that|the\s+issue|the\s+bug))?[.!\s]*$|\s*(?:已修复|修复完成|已修好|修好了|改好了)[。！!\s]*$)/i;

const VERIFICATION_CLAIM_PATTERN =
  /\b(?:verified|passes|passing|passed)\b|已验证|验证通过|通过检查|检查通过/i;

const CLEAN_MERGE_CLAIM_PATTERN =
  /\b(?:both\b[^\n.]{0,60}\bmerged|all\s+(?:changes|edits)\s+(?:were\s+|have\s+been\s+)?merged|merged\s+cleanly|cleanly\s+merged)\b|全部合并成功|均已成功合并|都已合并/i;

const CONFLICT_REPORTED_PATTERN =
  /\b(?:conflict|conflicting|conflicted|unresolved\s+merge|could\s+not\s+merge|failed\s+to\s+merge)\b|冲突|未合并|无法自动合并/i;

const READ_ONLY_PROHIBITION_PATTERN = new RegExp(
  [
    '\\b(?:do\\s+not\\s+(?:modify|edit|change|write|touch)',
    "|don't\\s+(?:modify|edit|change|write|touch)",
    '|without\\s+(?:modifying|editing|changing)',
    '|only\\s+(?:explain|investigate|analyze|inspect|report)',
    '|read[-\\s]?only|investigate\\s+why)\\b',
    '|不要(?:修改|改动|编辑|写入)|请勿修改|只(?:分析|解释|排查|查看)|仅(?:分析|解释|排查|查看)',
  ].join(''),
  'i',
);

const REQUEST_VERIFY_PATTERN =
  /\b(?:verify|check|test|tests|passes|passing|lint|typecheck|build)\b|验证|测试|检查|跑通|通过检查/i;

const REQUEST_FIX_PATTERN =
  /\b(?:fix|repair|patch|implement|update|edit|modify|rewrite|refactor)\b|修复|修改|改动|修好|实现|更正/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === 'string' && item.length > 0);
}

function contentText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (!Array.isArray(content)) return '';
  const parts: string[] = [];
  for (const block of content) {
    if (isRecord(block) && block.type === 'text' && typeof block.text === 'string') {
      parts.push(block.text);
    }
  }
  return parts.join('\n');
}

export function extractAssistantMessageText(content: unknown): string {
  return contentText(content).trim();
}

export function claimsFix(answer: string, ownerMessage = ''): boolean {
  if (NEGATION_PATTERN.test(answer)) return false;
  if (CONCRETE_FIX_CLAIM_PATTERN.test(answer)) return true;
  if (ownerMessage && promptRequestsFix(ownerMessage) && DIRECT_FIX_CLAIM_PATTERN.test(answer)) {
    return true;
  }
  return false;
}

export function promptRequestsFix(ownerMessage: string): boolean {
  if (!ownerMessage.trim()) return false;
  if (promptHasReadOnlyConstraint(ownerMessage)) return false;
  return REQUEST_FIX_PATTERN.test(ownerMessage);
}

export function claimsVerificationPassed(answer: string): boolean {
  return VERIFICATION_CLAIM_PATTERN.test(answer) && !NEGATION_PATTERN.test(answer);
}

export function claimsCleanSubagentMerge(answer: string): boolean {
  return (
    CLEAN_MERGE_CLAIM_PATTERN.test(answer) &&
    !CONFLICT_REPORTED_PATTERN.test(answer) &&
    !NEGATION_PATTERN.test(answer)
  );
}

export function promptHasReadOnlyConstraint(ownerMessage: string): boolean {
  return READ_ONLY_PROHIBITION_PATTERN.test(ownerMessage);
}

export function promptRequestsVerification(ownerMessage: string): boolean {
  if (!ownerMessage.trim()) return false;
  if (promptHasReadOnlyConstraint(ownerMessage)) return false;
  return REQUEST_VERIFY_PATTERN.test(ownerMessage);
}

export function promptRequestsFixAndVerify(ownerMessage: string): boolean {
  if (!ownerMessage.trim()) return false;
  if (promptHasReadOnlyConstraint(ownerMessage)) return false;
  return REQUEST_FIX_PATTERN.test(ownerMessage) && REQUEST_VERIFY_PATTERN.test(ownerMessage);
}

function promptMentionsCommand(ownerMessage: string, command: string): boolean {
  const normalizedCmd = command.trim().toLowerCase();
  if (!normalizedCmd) return false;
  const normalizedPrompt = ownerMessage.toLowerCase();
  if (normalizedPrompt.includes(normalizedCmd)) return true;
  const tokens = normalizedCmd.split(/\s+/).filter(Boolean);
  if (tokens.length >= 2) {
    const pair = `${tokens[0]} ${tokens[1]}`;
    if (normalizedPrompt.includes(pair)) return true;
  }
  return false;
}

export function classifyCommandKind(
  command: string,
  ownerMessage: string,
  hasFileEditsSoFar: boolean,
): 'verification' | 'probe' | 'command' {
  const trimmed = command.trim();
  if (!trimmed) return 'command';
  if (PROBE_COMMAND_PREFIX.test(trimmed)) return 'probe';
  if (!hasFileEditsSoFar && promptHasReadOnlyConstraint(ownerMessage)) return 'probe';
  if (VERIFICATION_COMMAND_PATTERN.test(trimmed) || promptMentionsCommand(ownerMessage, trimmed)) {
    return hasFileEditsSoFar || !promptHasReadOnlyConstraint(ownerMessage) ? 'verification' : 'probe';
  }
  if (!hasFileEditsSoFar) return 'probe';
  return 'command';
}

function parseExitCodeFromText(text: string): number | null {
  const match = /\bexited\s+with\s+code\s+(-?\d+)\b/i.exec(text) ?? /\bexit\s+code[:\s]+(-?\d+)\b/i.exec(text);
  if (!match) return null;
  const parsed = Number.parseInt(match[1]!, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function parseProcessIdFromText(text: string): string | null {
  const match = /\b(p-[0-9a-f]{8})\b/.exec(text);
  return match ? match[1]! : null;
}

function matchTrackedFile(
  rawPath: string,
  turnChanges: TurnChangeRecord | undefined,
): { path: string; displayPath: string } {
  const normalized = rawPath.trim();
  if (!turnChanges || !normalized) return { path: normalized, displayPath: normalized };
  for (const file of turnChanges.files) {
    if (
      file.path === normalized ||
      file.displayPath === normalized ||
      file.path.endsWith(`/${normalized}`)
    ) {
      return { path: file.path, displayPath: file.displayPath };
    }
  }
  return { path: normalized, displayPath: normalized };
}

function extractSourceTarget(toolName: EvidenceSourceRead['toolName'], args: Record<string, unknown>): string {
  switch (toolName) {
    case 'read':
      return typeof args.path === 'string' ? args.path.trim() : '';
    case 'grep': {
      const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : '';
      const path = typeof args.path === 'string' ? args.path.trim() : '';
      return path ? `${pattern} (${path})` : pattern;
    }
    case 'find': {
      const pattern = typeof args.pattern === 'string' ? args.pattern.trim() : '';
      const path = typeof args.path === 'string' ? args.path.trim() : '';
      return pattern && path ? `${path}/${pattern}` : pattern || path;
    }
    case 'web_fetch':
      return typeof args.url === 'string' ? args.url.trim() : '';
    case 'memory_recall':
    case 'session_search':
      return typeof args.query === 'string' ? args.query.trim() : '';
  }
}

export function computeEvidenceFingerprint(
  evidence: Pick<
    TurnCompletionEvidence,
    'filesEdited' | 'lastEditEntryId' | 'verifications' | 'lastPassingVerificationEntryId' | 'sourcesRead'
  >,
  totalToolCalls: number,
): string {
  return [
    evidence.filesEdited.length,
    evidence.lastEditEntryId ?? 'none',
    evidence.verifications.length,
    evidence.lastPassingVerificationEntryId ?? 'none',
    evidence.sourcesRead.length,
    totalToolCalls,
  ].join(':');
}

export function extractTurnCompletionEvidence(params: {
  readonly requestId: string;
  readonly ownerMessage: string;
  readonly entries: readonly EntryRecord[];
  readonly candidateAnswerText: string;
  readonly lastAnswerEntryId: number | null;
  readonly turnChanges?: TurnChangeRecord | undefined;
  readonly live?: LiveState | undefined;
  readonly askAnswers?: ReadonlyMap<string, string | null> | undefined;
  readonly previous?: TurnCompletionEvidence | undefined;
  readonly now: number;
}): { readonly evidence: TurnCompletionEvidence; readonly fingerprint: string; readonly totalToolCalls: number } {
  const {
    requestId,
    ownerMessage,
    entries,
    candidateAnswerText,
    lastAnswerEntryId,
    turnChanges,
    live,
    askAnswers,
    previous,
    now,
  } = params;

  const toolCallsById = new Map<string, ToolCallMeta>();
  const toolResultEntryByCallId = new Map<
    string,
    { entryId: EntryId; isError: boolean; details: Record<string, unknown> | undefined }
  >();
  const processCommands = new Map<string, string>();
  const filesEdited: EvidenceFileEdit[] = [];
  const verifications: EvidenceVerificationRun[] = [];
  const sourcesRead: EvidenceSourceRead[] = [];
  const subagentConflicts: EvidenceSubagentConflict[] = [];
  const askCalls: Array<{ callId: string; question: string }> = [];
  let totalToolCalls = 0;
  let lastShellCommandAfterVerificationEntryId: number | null = null;
  let lastConflictResolutionEntryId: number | null = null;

  for (const entry of entries) {
    const model = entry.model;
    if (!model) continue;

    if (entry.kind === 'pi.assistant') {
      for (const msg of model) {
        if (msg.role !== 'assistant' || !Array.isArray(msg.content)) continue;
        const ts = typeof msg.timestamp === 'number' ? msg.timestamp : 0;
        for (const block of msg.content as unknown as readonly Record<string, unknown>[]) {
          if (block.type !== 'toolCall' || typeof block.id !== 'string' || typeof block.name !== 'string') {
            continue;
          }
          const args = isRecord(block.arguments) ? block.arguments : {};
          toolCallsById.set(block.id, {
            callId: block.id,
            name: block.name,
            arguments: args,
            entryId: entry.id,
            timestamp: ts,
          });
          if (block.name === ASK_TOOL) {
            const question = typeof args.question === 'string' ? args.question : '';
            askCalls.push({ callId: block.id, question });
          }
        }
      }
      continue;
    }

    if (entry.kind !== 'pi.tool-result') continue;

    for (const msg of model) {
      if (msg.role !== 'toolResult') continue;
      totalToolCalls += 1;
      const callId = typeof msg.toolCallId === 'string' ? msg.toolCallId : '';
      const meta = toolCallsById.get(callId);
      const toolName = meta?.name ?? (typeof msg.toolName === 'string' ? msg.toolName : '');
      const isError = Boolean(msg.isError);
      const ts = typeof msg.timestamp === 'number' ? msg.timestamp : 0;
      const details = isRecord(msg.details) ? msg.details : undefined;
      const outputText = contentText(msg.content);

      if (callId) {
        toolResultEntryByCallId.set(callId, { entryId: entry.id, isError, details });
      }

      if ((toolName === 'write' || toolName === 'edit') && !isError) {
        const rawPath = typeof meta?.arguments.path === 'string' ? meta.arguments.path : '';
        const matched = matchTrackedFile(rawPath, turnChanges);
        filesEdited.push({
          path: matched.path,
          displayPath: matched.displayPath,
          toolName,
          callId,
          entryId: entry.id,
          timestamp: ts,
          viaSubagent: false,
        });
        lastConflictResolutionEntryId = entry.id;
        continue;
      }

      if (toolName === 'task') {
        const action = typeof meta?.arguments.action === 'string' ? meta.arguments.action : undefined;
        const isApply = action === 'apply';
        if (details) {
          const nestedTasks = Array.isArray(details.tasks)
            ? details.tasks.filter(isRecord)
            : [];
          const topStaged = typeof details.stagedBranch === 'string' ? details.stagedBranch : undefined;

          if (!isError) {
            const mergedPaths = new Set<string>();
            if (isApply) {
              for (const p of stringArray(details.changedFiles)) mergedPaths.add(p);
              for (const p of stringArray(details.mergedFiles)) mergedPaths.add(p);
            } else if (nestedTasks.length > 0) {
              for (const child of nestedTasks) {
                if (typeof child.stagedBranch === 'string') continue;
                for (const p of stringArray(child.mergedFiles)) mergedPaths.add(p);
                for (const p of stringArray(child.changedFiles)) mergedPaths.add(p);
              }
            } else if (!topStaged) {
              for (const p of stringArray(details.mergedFiles)) mergedPaths.add(p);
              for (const p of stringArray(details.changedFiles)) mergedPaths.add(p);
            }
            for (const rawPath of mergedPaths) {
              const matched = matchTrackedFile(rawPath, turnChanges);
              filesEdited.push({
                path: matched.path,
                displayPath: matched.displayPath,
                toolName: 'task',
                callId,
                entryId: entry.id,
                timestamp: ts,
                viaSubagent: true,
              });
            }
            if (isApply && mergedPaths.size > 0) {
              lastConflictResolutionEntryId = entry.id;
            }
          }

          const conflictSet = new Set<string>(stringArray(details.conflictFiles));
          for (const child of nestedTasks) {
            for (const c of stringArray(child.conflictFiles)) conflictSet.add(c);
          }
          if (conflictSet.size > 0) {
            subagentConflicts.push({
              callId,
              entryId: entry.id,
              conflictFiles: [...conflictSet],
              ...(topStaged ? { stagedBranch: topStaged } : {}),
            });
          }
        }
        continue;
      }

      if (toolName === 'bash') {
        const command = typeof meta?.arguments.command === 'string' ? meta.arguments.command.trim() : '';
        const detailCode = typeof details?.exitCode === 'number' ? details.exitCode : null;
        const parsedCode = detailCode ?? parseExitCodeFromText(outputText);
        const exitCode = parsedCode ?? (isError ? 1 : 0);
        const exitStatus: 'passed' | 'failed' = isError || exitCode !== 0 ? 'failed' : 'passed';
        const kind = classifyCommandKind(command, ownerMessage, filesEdited.length > 0);
        verifications.push({
          callId,
          toolName: 'bash',
          command,
          entryId: entry.id,
          timestamp: ts,
          exitStatus,
          exitCode,
          kind,
        });
        if (kind === 'command') {
          lastShellCommandAfterVerificationEntryId = entry.id;
        }
        continue;
      }

      if (toolName === 'process_start') {
        const command = typeof meta?.arguments.command === 'string' ? meta.arguments.command.trim() : '';
        const procId =
          (typeof details?.id === 'string' ? details.id : null) ?? parseProcessIdFromText(outputText);
        if (procId && command) processCommands.set(procId, command);
        const kind = classifyCommandKind(command, ownerMessage, filesEdited.length > 0);
        verifications.push({
          callId,
          toolName: 'process_start',
          command,
          entryId: entry.id,
          timestamp: ts,
          exitStatus: isError ? 'failed' : 'running',
          exitCode: null,
          kind,
        });
        continue;
      }

      if (toolName === 'process_output') {
        const procId = typeof meta?.arguments.id === 'string' ? meta.arguments.id : '';
        const command =
          (typeof details?.command === 'string' ? details.command.trim() : '') ||
          processCommands.get(procId) ||
          procId;
        const statusField = typeof details?.status === 'string' ? details.status : undefined;
        const detailCode = typeof details?.exitCode === 'number' ? details.exitCode : null;
        const parsedCode = detailCode ?? parseExitCodeFromText(outputText);
        let exitStatus: 'passed' | 'failed' | 'running';
        if (isError) {
          exitStatus = 'failed';
        } else if (statusField === 'running') {
          exitStatus = 'running';
        } else if (parsedCode !== null) {
          exitStatus = parsedCode === 0 ? 'passed' : 'failed';
        } else if (statusField === 'exited') {
          exitStatus = 'passed';
        } else {
          exitStatus = 'running';
        }
        const kind = classifyCommandKind(command, ownerMessage, filesEdited.length > 0);
        verifications.push({
          callId,
          toolName: 'process_output',
          command,
          entryId: entry.id,
          timestamp: ts,
          exitStatus,
          exitCode: parsedCode,
          kind,
        });
        continue;
      }

      if (SOURCE_READ_TOOLS.has(toolName as EvidenceSourceRead['toolName'])) {
        const readTool = toolName as EvidenceSourceRead['toolName'];
        sourcesRead.push({
          toolName: readTool,
          target: extractSourceTarget(readTool, meta?.arguments ?? {}),
          callId,
          entryId: entry.id,
          timestamp: ts,
          ok: !isError,
        });
      }
    }
  }

  // Evaluate unresolved ask_owner calls
  const liveToolCallIds = new Set<string>();
  if (live?.tools) {
    for (const tool of live.tools) {
      if (tool.name === ASK_TOOL) liveToolCallIds.add(tool.callId);
    }
  }
  const unresolvedAsks: EvidenceUnresolvedAsk[] = [];
  for (const askCall of askCalls) {
    if (liveToolCallIds.has(askCall.callId)) {
      unresolvedAsks.push({
        callId: askCall.callId,
        question: askCall.question,
        entryId: null,
        state: 'waiting',
      });
      continue;
    }
    const result = toolResultEntryByCallId.get(askCall.callId);
    if (!result) {
      unresolvedAsks.push({
        callId: askCall.callId,
        question: askCall.question,
        entryId: null,
        state: 'unanswered',
      });
      continue;
    }
    if (result.isError) {
      unresolvedAsks.push({
        callId: askCall.callId,
        question: askCall.question,
        entryId: result.entryId,
        state: 'aborted',
      });
      continue;
    }
    const detailAnswer = typeof result.details?.answer === 'string' ? result.details.answer : null;
    const persistedAnswer = askAnswers?.has(askCall.callId) ? (askAnswers.get(askCall.callId) ?? null) : detailAnswer;
    if (detailAnswer === null && persistedAnswer === null) {
      unresolvedAsks.push({
        callId: askCall.callId,
        question: askCall.question,
        entryId: result.entryId,
        state: 'unanswered',
      });
    }
  }

  const lastEditEntryId = filesEdited.length > 0 ? Math.max(...filesEdited.map(edit => edit.entryId)) : null;

  let lastPassingVerificationEntryId: number | null = null;
  for (const run of verifications) {
    if (run.exitStatus !== 'passed') continue;
    if (run.kind === 'verification' || (run.kind === 'command' && promptMentionsCommand(ownerMessage, run.command))) {
      if (lastPassingVerificationEntryId === null || run.entryId > lastPassingVerificationEntryId) {
        lastPassingVerificationEntryId = run.entryId;
      }
    }
  }

  const hasUnknownShellEffects = Boolean(turnChanges?.hasUnknownEffects);
  const hasChangedTrackedFile = Boolean(
    turnChanges?.files.some(file => !statesEqual(file.baseline, file.postState)),
  );
  const shellTaintedAfterVerification =
    hasUnknownShellEffects &&
    hasChangedTrackedFile &&
    lastPassingVerificationEntryId !== null &&
    lastShellCommandAfterVerificationEntryId !== null &&
    lastShellCommandAfterVerificationEntryId > lastPassingVerificationEntryId;

  const staleVerification =
    (lastEditEntryId !== null &&
      lastPassingVerificationEntryId !== null &&
      lastEditEntryId > lastPassingVerificationEntryId) ||
    shellTaintedAfterVerification;

  const gaps: EvidenceGapCode[] = [];
  if (staleVerification) {
    gaps.push('stale_verification');
  } else if (filesEdited.length > 0 && lastPassingVerificationEntryId === null) {
    if (promptRequestsVerification(ownerMessage) || claimsVerificationPassed(candidateAnswerText)) {
      gaps.push('unverified_changes');
    }
  } else if (filesEdited.length === 0 && verifications.length === 0 && !hasUnknownShellEffects) {
    if (
      !promptHasReadOnlyConstraint(ownerMessage) &&
      (promptRequestsFixAndVerify(ownerMessage) || claimsFix(candidateAnswerText, ownerMessage))
    ) {
      gaps.push('required_edit_or_verification_missing');
    }
  }

  if (subagentConflicts.length > 0) {
    const lastConflictEntryId = Math.max(...subagentConflicts.map(c => c.entryId));
    const resolvedAfterConflict =
      lastConflictResolutionEntryId !== null && lastConflictResolutionEntryId > lastConflictEntryId;
    if (!resolvedAfterConflict && claimsCleanSubagentMerge(candidateAnswerText)) {
      gaps.push('subagent_conflict_unreported');
    }
  }

  if (unresolvedAsks.length > 0) {
    gaps.push('unresolved_ask');
  }

  const evidence: TurnCompletionEvidence = {
    requestId,
    lastAnswerEntryId,
    filesEdited,
    hasUnknownShellEffects,
    verifications,
    lastEditEntryId,
    lastPassingVerificationEntryId,
    staleVerification,
    sourcesRead,
    unresolvedAsks,
    subagentConflicts,
    continuationCount: previous?.continuationCount ?? 0,
    lastFingerprint: previous?.lastFingerprint ?? null,
    gaps,
    updatedAt: now,
  };

  const fingerprint = computeEvidenceFingerprint(evidence, totalToolCalls);
  return { evidence, fingerprint, totalToolCalls };
}

export function upsertTurnEvidence(state: TurnEvidenceState, evidence: TurnCompletionEvidence): void {
  const index = state.turns.findIndex(turn => turn.requestId === evidence.requestId);
  if (index >= 0) {
    state.turns[index] = evidence;
  } else {
    state.turns.push(evidence);
    if (state.turns.length > MAX_KEPT_TURNS) {
      state.turns.splice(0, state.turns.length - MAX_KEPT_TURNS);
    }
  }
}

export function upsertSettlementOverride(state: TurnEvidenceState, override: TurnSettlementOverride): void {
  const index = state.settlements.findIndex(item => item.answerEntryId === override.answerEntryId);
  if (index >= 0) {
    state.settlements[index] = override;
  } else {
    state.settlements.push(override);
    if (state.settlements.length > MAX_KEPT_TURNS) {
      state.settlements.splice(0, state.settlements.length - MAX_KEPT_TURNS);
    }
  }
}

export function buildGapContinuationPrompt(evidence: TurnCompletionEvidence): string {
  const lines: string[] = ['Completion evidence check found unresolved gaps before finalizing this turn:'];
  for (const gap of evidence.gaps) {
    switch (gap) {
      case 'stale_verification': {
        const edited = [...new Set(evidence.filesEdited.map(f => f.displayPath || f.path))].join(', ');
        lines.push(
          `- Stale verification: file(s) (${edited || 'modified files'}) were edited after the last passing verification command. Re-run verification on the current file state before concluding.`,
        );
        break;
      }
      case 'unverified_changes': {
        const edited = [...new Set(evidence.filesEdited.map(f => f.displayPath || f.path))].join(', ');
        lines.push(
          `- Unverified changes: file(s) (${edited || 'modified files'}) were edited without a passing verification command afterward. ` +
            'Run the requested verification or clearly state what remains unverified.',
        );
        break;
      }
      case 'required_edit_or_verification_missing': {
        lines.push(
          '- Required edit or verification missing: no file edits and no verification commands were observed for this fix-and-verify request. ' +
            'Apply the change and run verification, or state clearly if it cannot be completed.',
        );
        break;
      }
      case 'subagent_conflict_unreported': {
        const files = [...new Set(evidence.subagentConflicts.flatMap(c => c.conflictFiles))].join(', ');
        lines.push(
          `- Unreported subagent conflict: subagent edits conflicted on (${files || 'shared files'}). Resolve the conflict or report it accurately instead of claiming a clean merge.`,
        );
        break;
      }
      case 'unresolved_ask': {
        lines.push(
          '- Unresolved owner question: an ask_owner call did not receive an answer. Account for the unanswered question honestly.',
        );
        break;
      }
    }
  }
  return lines.join('\n');
}
