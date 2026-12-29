import { normalize } from 'node:path';
import type { EntryId, EntryRecord, LiveState } from '@earendil-works/pi-durable';
import { ASK_TOOL } from '@wivyn/protocol';
import {
  CODEMODE_TOOL_NAME,
  commandDigestOf,
  evaluateFullCommandForCheck,
  normalizeShellCommand,
  VERIFICATION_CHECK_PATTERN,
} from '../../runtime/codemode-evidence.js';
import { defineDoc } from '../../runtime/module.js';
import type { TurnChangeRecord } from '../changes/index.js';
import {
  ingestCodemodeNestedEvidence,
  type EditOrderEntry,
  type ProcessLaunchRecord,
  type VerificationOrderEntry,
} from './evidence-codemode.js';


export const MAX_KEPT_TURNS = 200;
export const MAX_COMPLETION_CONTINUATIONS = 1;

export type EvidenceFileEdit = {
  readonly path: string;
  readonly displayPath: string;
  readonly toolName: 'write' | 'edit' | 'wait_agent' | 'agent_branch' | 'bash';
  readonly callId: string;
  readonly entryId: number;
  readonly timestamp: number;
  readonly viaSubagent: boolean;
};

export type EvidenceVerificationRun = {
  readonly startEntryId: number | null;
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

// Only single commands have an unambiguous exit status. Never infer success from
// a word in an argument, a quoted string, a pipeline or a trailing command.
const CHECK = VERIFICATION_CHECK_PATTERN;

const MENTIONED_CHECK = new RegExp('(?:^|\\s)' + CHECK.source.slice(1));

function normalizeCommand(command: string) {
  return normalizeShellCommand(command);
}

function checkCommand(command: string, required: readonly string[] = []): string | undefined {
  const checked = evaluateFullCommandForCheck(command);
  if (!checked.commandEligibleForCheck) return undefined;
  const normalized = normalizeCommand(command);
  return checked.commandMatchesKnownCheck || required.includes(normalized) ? normalized : undefined;
}

function requiredChecks(prompt: string): string[] {
  const checks = new Set<string>();
  for (const match of prompt.matchAll(/`([^`]+)`/g)) {
    const command = normalizeCommand(match[1]!);
    if (!command) continue;
    const prefix = prompt.slice(0, match.index);
    const suffix = prompt.slice((match.index ?? 0) + match[0].length);
    const specified =
      /(?:\b(?:verify|test|check|validate)(?: it| this)? (?:with|using|via|by running)|\b(?:run|execute)|运行|执行|用|通过)\s*:?\s*$/i.test(prefix) ||
      (/(?:\b(?:verify that|check that|ensure|make sure|so)|确保|保证)\s*$/i.test(prefix) &&
        /^\s*(?:passes|pass|succeeds|succeed|exits 0|通过)/i.test(suffix));
    const bareSourceFile = /^[\w.-]+\.(?:ts|tsx|js|mjs|cjs|jsx|json|md|txt|py|rs|go|swift|yaml|yml|toml|css|html)$/i.test(command);
    if (CHECK.test(command) || (specified && !bareSourceFile)) checks.add(command);
  }
  const plain = prompt.replace(/`[^`]*`/g, ' ').replace(/[.,;!?，。！？](?=\s|$)/g, ' ');
  for (const part of plain.split(/\s+(?:and|then|with|so|passes|pass|succeeds|succeed|after|before)(?=\s|$)|[,;，。]/i)) {
    const normalized = part.trim().replace(/\s+/g, ' ');
    const match = MENTIONED_CHECK.exec(normalized);
    if (!match) continue;
    const command = normalized.slice(match.index).trim();
    const cleaned = command
      .split(/\s+(?:please|to|in|on|for|until|from|once|again|works)\b|\s*[\u4e00-\u9fff]/i)[0]!
      .trim();
    if (cleaned) checks.add(cleaned);
  }
  return [...checks];
}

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
    '|^read[-\\s]?only)\\b',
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
  return REQUEST_FIX_PATTERN.test(ownerMessage.replace(/"[^"]*"|“[^”]*”|`[^`]*`/g, ' '));
}

export function claimsVerificationPassed(answer: string): boolean {
  return VERIFICATION_CLAIM_PATTERN.test(answer) && !NEGATION_PATTERN.test(answer);
}

export function claimsCleanSubagentMerge(answer: string): boolean {
  if (/\b(?:no|without|zero)\s+(?:merge\s+)?conflicts?\b|\bconflict-free\b|(?:没有|无|不存在)冲突/i.test(answer)) return true;
  return (
    CLEAN_MERGE_CLAIM_PATTERN.test(answer) &&
    !CONFLICT_REPORTED_PATTERN.test(answer) &&
    !NEGATION_PATTERN.test(answer)
  );
}

export function promptHasReadOnlyConstraint(ownerMessage: string): boolean {
  const instruction = ownerMessage.replace(/"[^"]*"|“[^”]*”|`[^`]*`/g, ' ').trim();
  if (READ_ONLY_PROHIBITION_PATTERN.test(instruction) ||
      /(?:do not|don't|never|without)\s+(?:fix|patch|repair|implement)|(?:不要|别|无需|先不)(?:修复|修好|改)/i.test(instruction)) return true;
  const action = instruction.replace(/^(?:(?:can|could|would) you |please |请|帮我|请帮我)+/i, '');
  if (/^(?:(?:add(?: to)?|record|create|update) (?:a |my |the )?to-?do(?: list)?\b|remind me|to-?do\s*[:：]|(?:记录|添加|更新|创建).*待办|提醒我)/i.test(action)) return true;
  if (/^(?:翻译|调查|分析|解释)(?:模块|功能|页面|组件|接口).*?(?:修复|修改|修好|实现)/.test(action)) return false;
  if (/^(?:investigate|diagnose)\b|^(?:调查|排查|分析)/i.test(action)) {
    return !/(?:\b(?:then|and|next)\s+|[.;,]\s*)(?:please )?(?:fix|repair|patch|implement|modify|edit)\b|(?:然后|之后|再|并|[，。])(?:请)?(?:修复|修改|实现|修好)/i.test(action);
  }
  if (/^(?:translate\b|translation(?:\s+(?:of|into|to|for)\b|\s*[:：])|explain\b|plan\b|how\b|why\b)|^(?:翻译|如何|怎么|解释)/i.test(action)) {
    return !/(?:\b(?:then|next)\s+|[.;]\s*)(?:please )?(?:fix|repair|patch|implement|modify|edit)\b|(?:然后|之后|再去?|[。])(?:请)?(?:修复|修改|实现|修好)/i.test(action);
  }
  return false;
}

function skipsChecks(ownerMessage: string) {
  const skipChecks = /(?:do not|don't|never|skip|without|no need (?:to|for))\s+(?:(?:re-?run|run|execute)(?:ning|ing)?\s+)?(?:the\s+|any\s+)?(?:tests?|checks?|verify|verification|build|lint)/i;
  return skipChecks.test(ownerMessage) || /(?:不用|不要|无需|跳过|别)(?:再|重新)?(?:运行|跑|做)?(?:任何)?(?:测试|验证|检查)/.test(ownerMessage);
}

export function promptRequestsVerification(ownerMessage: string): boolean {
  if (promptHasReadOnlyConstraint(ownerMessage) || skipsChecks(ownerMessage)) return false;
  return REQUEST_VERIFY_PATTERN.test(ownerMessage) || requiredChecks(ownerMessage).length > 0;
}

export function promptRequestsFixAndVerify(ownerMessage: string): boolean {
  if (!ownerMessage.trim()) return false;
  if (promptHasReadOnlyConstraint(ownerMessage)) return false;
  return promptRequestsFix(ownerMessage) && promptRequestsVerification(ownerMessage);
}

export function classifyCommandKind(
  command: string,
  ownerMessage: string,
  hasFileEditsSoFar: boolean,
  required = requiredChecks(ownerMessage),
  preTruncation?: {
    readonly commandEligibleForCheck?: boolean | undefined;
    readonly commandMatchesKnownCheck?: boolean | undefined;
    readonly commandDigest?: string | undefined;
    readonly commandTruncated?: boolean | undefined;
    readonly requiredDigests?: ReadonlyMap<string, string> | undefined;
  },
): 'verification' | 'probe' | 'command' {
  const trimmed = command.trim();
  if (!trimmed) return 'command';
  if (PROBE_COMMAND_PREFIX.test(trimmed)) return 'probe';
  if (!hasFileEditsSoFar && promptHasReadOnlyConstraint(ownerMessage)) return 'probe';
  if (preTruncation?.commandEligibleForCheck !== undefined) {
    if (preTruncation.commandEligibleForCheck) {
      const matchedRequired =
        (preTruncation.commandDigest !== undefined &&
          preTruncation.requiredDigests?.has(preTruncation.commandDigest)) ||
        (!preTruncation.commandDigest && !preTruncation.commandTruncated && required.includes(normalizeCommand(trimmed)));
      if (preTruncation.commandMatchesKnownCheck || matchedRequired) return 'verification';
    }
    if (!hasFileEditsSoFar) return 'probe';
    return 'command';
  }
  if (checkCommand(trimmed, required)) return 'verification';
  if (!hasFileEditsSoFar) return 'probe';
  return 'command';
}

function parseExitCodeFromText(text: string): number | null {
  const match = /\bexited\s+with\s+code\s+(-?\d+)\b/i.exec(text) ?? /\bexit\s+code[:\s]+(-?\d+)\b/i.exec(text);
  if (!match) return null;
  const parsed = Number.parseInt(match[1]!, 10);
  return Number.isFinite(parsed) ? parsed : null;
}

function matchTrackedFile(
  rawPath: string,
  turnChanges: TurnChangeRecord | undefined,
): { path: string; displayPath: string } {
  const normalized = rawPath.trim() ? normalize(rawPath.trim()) : '';
  if (!turnChanges || !normalized) return { path: normalized, displayPath: normalized };
  const exact = turnChanges.files.find(file => file.path === normalized);
  if (exact) return { path: exact.path, displayPath: exact.displayPath };
  const matches = turnChanges.files.filter(file => file.displayPath === normalized);
  if (matches.length === 1) return { path: matches[0]!.path, displayPath: normalized };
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
      return [args.path, args.query].filter((v): v is string => typeof v === 'string').map(v => v.trim()).filter(Boolean).join(' ');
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
    { entryId: EntryId; isError: boolean; invalid: boolean; details: Record<string, unknown> | undefined }
  >();
  const required = requiredChecks(ownerMessage);
  const requiredDigests = new Map<string, string>(
    required.map(cmd => [commandDigestOf(cmd), cmd]),
  );
  const attempts = new Map<string, EvidenceVerificationRun>();
  const processes = new Map<string, ProcessLaunchRecord>();
  const seenNestedExecutionIds = new Set<string>();
  const filesEdited: EvidenceFileEdit[] = [];
  const editOrders: EditOrderEntry[] = [];
  const verifications: EvidenceVerificationRun[] = [];
  const verificationOrders = new Map<EvidenceVerificationRun, VerificationOrderEntry>();
  const verificationCommandKeys = new Map<EvidenceVerificationRun, string>();
  const sourcesRead: EvidenceSourceRead[] = [];
  const subagentConflicts: EvidenceSubagentConflict[] = [];
  const askCalls: Array<{ callId: string; question: string }> = [];
  let totalToolCalls = 0;
  let codemodeUnknownEffects = false;
  const shellStates = new Map<string, string>();
  const resolutions = new Map<string, number>();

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
        const invalid = isRecord(entry.data) && Array.isArray(entry.data.diagnostics) &&
          entry.data.diagnostics.some(d => isRecord(d) && d.code === 'invalid_arguments');
        toolResultEntryByCallId.set(callId, { entryId: entry.id, isError, details, invalid });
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
        editOrders.push({ entryId: entry.id });
        shellStates.delete(matched.path);
        resolutions.set(matched.path, meta?.entryId ?? 0);
        continue;
      }

      if (toolName === CODEMODE_TOOL_NAME) {
        ingestCodemodeNestedEvidence({
          entryId: entry.id,
          callId,
          isError,
          metaEntryId: meta?.entryId ?? null,
          fallbackTimestamp: ts,
          details,
          ownerMessage,
          required,
          requiredDigests,
          turnChanges,
          seenNestedExecutionIds,
          filesEdited,
          editOrders,
          verifications,
          verificationOrders,
          verificationCommandKeys,
          attempts,
          processes,
          sourcesRead,
          shellStates,
          resolutions,
          markUnknownEffects: () => {
            codemodeUnknownEffects = true;
          },
          sourceReadTools: SOURCE_READ_TOOLS,
          matchTrackedFile: rawPath => matchTrackedFile(rawPath, turnChanges),
          parseExitCodeFromText,
          classifyCommandKind,
          extractSourceTarget,
          stringArray,
        });
        continue;
      }

      if (toolName === 'wait_agent' || toolName === 'agent_branch') {
        const isApply =
          toolName === 'agent_branch' &&
          (typeof meta?.arguments.action === 'string'
            ? meta.arguments.action === 'apply'
            : details?.action === 'apply');
        if (details) {
          const statusMap = isRecord(details.status) ? details.status : undefined;
          const stagedBranches = stringArray(details.stagedBranches);
          const topStaged =
            typeof details.stagedBranch === 'string'
              ? details.stagedBranch
              : stagedBranches[0];

          if (!isError) {
            const mergedPaths = new Set<string>();
            if (isApply) {
              for (const p of stringArray(details.changedFiles)) mergedPaths.add(p);
              for (const p of stringArray(details.mergedFiles)) mergedPaths.add(p);
            } else if (toolName === 'wait_agent') {
              if (statusMap) {
                for (const agentState of Object.values(statusMap)) {
                  if (!isRecord(agentState) || agentState.status !== 'completed') continue;
                  if (typeof agentState.stagedBranch === 'string') continue;
                  for (const p of stringArray(agentState.mergedFiles)) mergedPaths.add(p);
                  for (const p of stringArray(agentState.changedFiles)) mergedPaths.add(p);
                }
              } else if (!topStaged) {
                for (const p of stringArray(details.mergedFiles)) mergedPaths.add(p);
                for (const p of stringArray(details.changedFiles)) mergedPaths.add(p);
              }
            }
            for (const rawPath of mergedPaths) {
              const matched = matchTrackedFile(rawPath, turnChanges);
              shellStates.delete(matched.path);
              filesEdited.push({
                path: matched.path,
                displayPath: matched.displayPath,
                toolName,
                callId,
                entryId: entry.id,
                timestamp: ts,
                viaSubagent: true,
              });
              editOrders.push({ entryId: entry.id });
            }
            if (isApply) {
              for (const path of mergedPaths) resolutions.set(matchTrackedFile(path, turnChanges).path, meta?.entryId ?? 0);
            }
          }

          const conflictSet = new Set<string>(stringArray(details.conflictFiles));
          if (statusMap) {
            for (const agentState of Object.values(statusMap)) {
              if (!isRecord(agentState)) continue;
              for (const c of stringArray(agentState.conflictFiles)) conflictSet.add(c);
            }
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
        const parsedCode = detailCode ?? (isError ? parseExitCodeFromText(outputText) : null);
        const exitCode = parsedCode ?? (isError ? 1 : 0);
        const exitStatus: 'passed' | 'failed' = isError || exitCode !== 0 ? 'failed' : 'passed';
        const kind = classifyCommandKind(command, ownerMessage, filesEdited.length > 0, required);
        verifications.push({
          callId,
          toolName: 'bash',
          startEntryId: meta?.entryId ?? null,
          command,
          entryId: entry.id,
          timestamp: ts,
          exitStatus,
          exitCode,
          kind,
        });
        attempts.set('bash:' + entry.id, verifications.at(-1)!);
        const observation = turnChanges?.shellFailures?.find(item => typeof details?.shellTaskId === 'string' && item.taskId === details.shellTaskId) ?? details;
        const changed = new Set(stringArray(observation?.observedChanges));
        if (Array.isArray(observation?.fileStates)) {
          for (const state of observation.fileStates) {
            if (!isRecord(state) || typeof state.path !== 'string' || typeof state.fingerprint !== 'string') continue;
            const prior = shellStates.get(state.path);
            if (prior !== undefined && prior !== state.fingerprint) changed.add(state.path);
            shellStates.set(state.path, state.fingerprint);
          }
        }
        for (const path of changed) {
          filesEdited.push({ ...matchTrackedFile(path, turnChanges), toolName, callId, entryId: entry.id, timestamp: ts, viaSubagent: false });
          editOrders.push({ entryId: entry.id });
        }
        continue;
      }

      if (toolName === 'process_start' || toolName === 'process_output') {
        const id = toolName === 'process_start' ? details?.id : meta?.arguments.id;
        if (toolName === 'process_start' && meta && !isError && typeof id === 'string') {
          processes.set(id, { ...meta, callId: 'process:' + meta.entryId + ':' + meta.callId,
            ...evaluateFullCommandForCheck(String(meta.arguments.command ?? '')) });
        }
        const start: ProcessLaunchRecord | undefined =
          typeof id === 'string' ? processes.get(id) : toolName === 'process_start' ? meta : undefined;
        const command = typeof start?.arguments.command === 'string' ? start.arguments.command.trim() : '';
        const exitCode = typeof details?.exitCode === 'number' ? details.exitCode : null;
        const detailsCmd = typeof details?.command === 'string' ? details.command : undefined;
        const commandMatches =
          toolName === 'process_start' ||
          (id === details?.id &&
            detailsCmd !== undefined && commandDigestOf(detailsCmd) === (start?.commandDigest ?? commandDigestOf(command)));
        const passed =
          details?.status === 'exited' &&
          exitCode === 0 &&
          !details.signal &&
          Boolean(start) &&
          commandMatches;
        const preTruncation =
          start && start.commandEligibleForCheck !== undefined
            ? {
                commandEligibleForCheck: start.commandEligibleForCheck,
                commandMatchesKnownCheck: start.commandMatchesKnownCheck,
                commandDigest: start.commandDigest,
                commandTruncated: start.commandTruncated,
                requiredDigests,
              }
            : undefined;
        const run: EvidenceVerificationRun = {
          callId,
          toolName,
          command,
          entryId: entry.id,
          startEntryId: start?.entryId ?? null,
          timestamp: ts,
          exitStatus: isError ? 'failed' : passed ? 'passed' : details?.status === 'running' ? 'running' : 'failed',
          exitCode,
          kind: classifyCommandKind(command, ownerMessage, filesEdited.length > 0, required, preTruncation),
        };
        verifications.push(run);
        // M4: Propagate nested process launch ordering into direct `process_output` runs.
        if (start?.order) {
          verificationOrders.set(run, start.order);
        }
        if (start?.commandDigest) verificationCommandKeys.set(run, start.commandDigest);
        if (start) attempts.set(start.callId, run);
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
          ok: !isError && !(readTool === 'memory_recall' && details?.error),
        });
      }
    }
  }

  // Evaluate unresolved ask_owner calls
  const liveToolCallIds = new Set<string>();
  if (live?.tools) {
    for (const tool of live.tools) {
      if (tool.name === ASK_TOOL && tool.status !== 'done') liveToolCallIds.add(tool.callId);
    }
  }
  const unresolvedAsks: EvidenceUnresolvedAsk[] = [];
  for (const askCall of askCalls) {
    if (!askCall.question.trim()) continue;
    const result = toolResultEntryByCallId.get(askCall.callId);
    if (!result && askAnswers?.get(askCall.callId) != null) continue;
    if (!result && liveToolCallIds.has(askCall.callId)) {
      unresolvedAsks.push({
        callId: askCall.callId,
        question: askCall.question,
        entryId: null,
        state: 'waiting',
      });
      continue;
    }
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
      if (result.invalid) continue;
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
    if (detailAnswer !== null || persistedAnswer !== null) {
      for (let i = unresolvedAsks.length - 1; i >= 0; i--) {
        if (unresolvedAsks[i]?.question === askCall.question) unresolvedAsks.splice(i, 1);
      }
    } else {
      unresolvedAsks.push({
        callId: askCall.callId,
        question: askCall.question,
        entryId: result.entryId,
        state: 'unanswered',
      });
    }
  }

  const lastEditEntryId = filesEdited.length > 0 ? Math.max(...filesEdited.map(edit => edit.entryId)) : null;

  const compareVerificationStart = (a: EvidenceVerificationRun, b: EvidenceVerificationRun): number => {
    const aEntry = a.startEntryId ?? 0;
    const bEntry = b.startEntryId ?? 0;
    if (aEntry !== bEntry) return aEntry - bEntry;
    const oa = verificationOrders.get(a);
    const ob = verificationOrders.get(b);
    if (oa?.parentKey && oa.parentKey === ob?.parentKey) {
      if (oa.orderAmbiguous || ob.orderAmbiguous || oa.startSeq === undefined || ob.startSeq === undefined) {
        return 0;
      }
      return oa.startSeq - ob.startSeq;
    }
    return 0;
  };

  const isVerificationStaleForEdit = (
    run: EvidenceVerificationRun,
    edit: EditOrderEntry,
  ): boolean => {
    const order = verificationOrders.get(run);
    if (order?.parentKey && edit.parentKey && order.parentKey === edit.parentKey) {
      // H3: When intra-script ordering cannot be proven, conservatively classify as stale.
      if (
        order.orderAmbiguous ||
        edit.orderAmbiguous ||
        order.startSeq === undefined ||
        edit.endSeq === undefined
      ) {
        return true;
      }
      return order.startSeq <= edit.endSeq;
    }
    return (run.startEntryId ?? 0) <= edit.entryId;
  };

  const latest = new Map<string, EvidenceVerificationRun>();
  for (const run of attempts.values()) {
    if (run.kind !== 'verification' || run.startEntryId === null) continue;
    const key = verificationCommandKeys.get(run) ?? commandDigestOf(run.command);
    const prior = latest.get(key);
    const cmp = prior ? compareVerificationStart(run, prior) : 1;
    // Only a later launch can supersede a failed or still-running peer.
    if (!prior || cmp > 0 || (cmp === 0 && run.exitStatus !== 'passed')) latest.set(key, run);
  }
  const relevant = required.length ? required.map(command => latest.get(commandDigestOf(command))) : [...latest.values()];
  const passed = relevant.filter((run): run is EvidenceVerificationRun => run?.exitStatus === 'passed');
  const lastPassingVerificationEntryId = passed.length && passed.length === relevant.length
    ? Math.max(...passed.map(run => run.entryId)) : null;
  const hasUnknownShellEffects = Boolean(turnChanges?.hasUnknownEffects || codemodeUnknownEffects);
  const staleVerification =
    editOrders.length > 0 &&
    passed.some(run => editOrders.some(edit => isVerificationStaleForEdit(run, edit)));
  const gaps: EvidenceGapCode[] = [];
  if (!filesEdited.length && !promptHasReadOnlyConstraint(ownerMessage) &&
      (promptRequestsFixAndVerify(ownerMessage) || claimsFix(candidateAnswerText, ownerMessage))) {
    gaps.push('required_edit_or_verification_missing');
  } else if (staleVerification && !skipsChecks(ownerMessage)) {
    gaps.push('stale_verification');
  } else if (filesEdited.length && lastPassingVerificationEntryId === null &&
      (promptRequestsVerification(ownerMessage) || claimsVerificationPassed(candidateAnswerText))) {
    gaps.push('unverified_changes');
  }

  if (claimsCleanSubagentMerge(candidateAnswerText) && subagentConflicts.some(conflict =>
    conflict.conflictFiles.some(path => (resolutions.get(matchTrackedFile(path, turnChanges).path) ?? 0) <= conflict.entryId))) {
    gaps.push('subagent_conflict_unreported');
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
  const lines = [
    'Completion evidence check found unresolved gaps before finalizing this turn:',
    'Respect the latest user instruction, including any request to stop, avoid edits or skip tests.',
  ];
  for (const gap of evidence.gaps) {
    switch (gap) {
      case 'stale_verification': {
        const edited = [...new Set(evidence.filesEdited.map(f => f.displayPath || f.path))].join(', ');
        lines.push(
          `- Stale verification: file(s) (${edited || 'modified files'}) lack a passing check started after the last edit. Verify the current state if requested or explain the gap.`,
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
          '- Required edit or verification missing: no file edit was confirmed. ' +
            'Complete the requested work or state clearly what remains undone.',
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
