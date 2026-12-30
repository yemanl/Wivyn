import type { EntryRecord } from '@earendil-works/pi-durable';
import type { Todo } from '@wivyn/protocol';
import { extractFileOps, extractRecentFilePaths } from '../../runtime/context-files.js';
import { estimateTextTokens } from '../../runtime/tokens.js';
import { clampSurrogateEnd, sliceUnicodePrefix } from '../../runtime/tool-output.js';

export { extractFileOps, extractRecentFilePaths };

/**
 * Extracts recently read or modified file paths from `codemode` tool results'
 * `details.nestedEvidence` / `details.calls` (alongside direct file operations)
 * for post-compaction working-state recovery.
 */
export function extractWorkingStateRecentFiles(entries: readonly EntryRecord[], limit = 5): string[] {
  return extractRecentFilePaths(entries, limit);
}

export const MAX_WORKING_STATE_TOKENS = 1_200;
export const INTERNAL_CONTEXT_LABEL = '[internal_context]';

export type WorkingStateTask = {
  readonly id: string;
  readonly status: string;
  readonly kind?: string | undefined;
  readonly description: string;
};

export type WorkingStateProcess = {
  readonly id: string;
  readonly command: string;
  readonly cwd: string;
};

export type WorkingStateInput = {
  readonly compactionEntryId: number;
  readonly todos: readonly Todo[];
  readonly activePlan: string | null;
  readonly tasks: readonly WorkingStateTask[];
  /** Total active/unreported tasks in SQL (may exceed `tasks.length` when capped by query limit). */
  readonly totalTaskCount?: number | undefined;
  readonly processes: readonly WorkingStateProcess[];
  readonly recentFiles: readonly string[];
  readonly originalDelegation: string | null;
  readonly maxTokens?: number | undefined;
};

const TODO_MARKS: Record<Todo['status'], string> = {
  pending: '[ ]',
  in_progress: '[>]',
  completed: '[x]',
};

function binarySearchUnicodePrefix(text: string, fits: (prefix: string) => boolean): number {
  let low = 0;
  let high = text.length;
  while (low < high) {
    const rawMid = Math.ceil((low + high) / 2);
    const mid = clampSurrogateEnd(text, rawMid);
    if (mid <= low) {
      const next = rawMid + 1 <= high ? clampSurrogateEnd(text, rawMid + 1) : low;
      if (next > low && fits(text.slice(0, next))) {
        low = next;
      }
      break;
    }
    if (fits(text.slice(0, mid))) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  return low;
}

function fitListSection(
  heading: string,
  items: readonly string[],
  fits: (rendered: string) => boolean,
  overflowLineFor: (omittedCount: number) => string,
  extraOmitted = 0,
): string | null {
  if (items.length === 0 && extraOmitted === 0) return null;

  if (extraOmitted === 0) {
    const full = [heading, ...items].join('\n');
    if (fits(full)) return full;
  }

  const allOmittedLine = overflowLineFor(items.length + extraOmitted);
  if (!fits([heading, allOmittedLine].join('\n'))) return null;

  const kept: string[] = [heading];
  for (let i = 0; i < items.length; i++) {
    const remainingOmitted = items.length - (i + 1) + extraOmitted;
    const candidateLines =
      remainingOmitted > 0
        ? [...kept, items[i]!, overflowLineFor(remainingOmitted)]
        : [...kept, items[i]!];
    if (fits(candidateLines.join('\n'))) {
      kept.push(items[i]!);
    } else {
      break;
    }
  }
  const omittedCount = items.length - (kept.length - 1) + extraOmitted;
  if (omittedCount > 0) {
    kept.push(overflowLineFor(omittedCount));
  }
  const result = kept.join('\n');
  return fits(result) ? result : null;
}

function fitTextSection(
  heading: string,
  body: string,
  fits: (rendered: string) => boolean,
  overflowLine: string,
): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  const full = `${heading}\n${trimmed}`;
  if (fits(full)) return full;

  const minWithOverflow = `${heading}\n${overflowLine}`;
  if (!fits(minWithOverflow)) return null;

  const bestEnd = binarySearchUnicodePrefix(trimmed, prefix =>
    fits(`${heading}\n${prefix.trimEnd()}\n${overflowLine}`),
  );
  if (bestEnd === 0) return minWithOverflow;
  return `${heading}\n${trimmed.slice(0, bestEnd).trimEnd()}\n${overflowLine}`;
}

/**
 * Deterministically renders the bounded post-compaction working-state block
 * strictly in ADR-0038 §1 priority order within the 1,200 estimated-token hard cap.
 * Measures the complete rendered string (including tags, newlines, separators, and overflow lines)
 * on every fit step so `estimateTextTokens(rendered) <= maxTokens` holds unconditionally.
 * Returns `undefined` when all working-state inputs are empty.
 */
export function renderWorkingStateReminder(input: WorkingStateInput): string | undefined {
  const extraOmittedTasks = Math.max(0, (input.totalTaskCount ?? input.tasks.length) - input.tasks.length);
  const hasAny =
    input.todos.length > 0 ||
    Boolean(input.activePlan?.trim()) ||
    input.tasks.length > 0 ||
    extraOmittedTasks > 0 ||
    input.processes.length > 0 ||
    input.recentFiles.length > 0 ||
    Boolean(input.originalDelegation?.trim());
  if (!hasAny) return undefined;

  const maxTokens = Math.max(1, Math.floor(input.maxTokens ?? MAX_WORKING_STATE_TOKENS));
  const openTag =
    `${INTERNAL_CONTEXT_LABEL}\n` +
    `<working-state compaction-id="${input.compactionEntryId}">\n` +
    'Internal working state restored after compaction (not an owner message):';
  const closeTag = '</working-state>';
  const renderFull = (body: string) => `${openTag}\n\n${body}\n${closeTag}`;

  if (estimateTextTokens(renderFull('')) > maxTokens) {
    return undefined;
  }

  const sections: string[] = [];
  const hasTodos = input.todos.length > 0;
  const hasPlan = Boolean(input.activePlan?.trim());
  const hasTasks = input.tasks.length > 0 || extraOmittedTasks > 0;
  const hasProcesses = input.processes.length > 0;
  const hasFiles = input.recentFiles.length > 0;
  const hasDelegation = Boolean(input.originalDelegation?.trim());

  const formatCompactTask = (t: WorkingStateTask) =>
    t.kind ? `- ${t.id} [${t.status}] (${t.kind})` : `- ${t.id} [${t.status}]`;
  const compactTasks = ['### Background Tasks', ...input.tasks.slice(0, 6).map(formatCompactTask)].join('\n');
  const nonEmptyFlags = [hasTodos, hasPlan, hasTasks, hasProcesses, hasFiles, hasDelegation];
  const laterNonEmptyAfter = (idx: number): number => {
    let count = 0;
    for (let i = idx + 1; i < nonEmptyFlags.length; i++) {
      if (nonEmptyFlags[i]) count++;
    }
    return count;
  };

  // Reserve a modest recovery allowance for remaining non-empty sections so an oversized earlier
  // section (e.g. a huge active plan) never starves lower-priority sections out of even a recovery hint.
  const fitsSectionWithReserve = (sectionIdx: number) => {
    const laterCount = laterNonEmptyAfter(sectionIdx);
    const reserved = laterCount > 0 ? Math.min(Math.floor(maxTokens * 0.25), laterCount * 45) : 0;
    const effectiveLimit = Math.max(1, maxTokens - reserved);
    return (candidateSection: string): boolean => {
      const candidateBody =
        sections.length > 0 ? `${sections.join('\n\n')}\n\n${candidateSection}` : candidateSection;
      if (sectionIdx < 2 && hasTasks) {
        return estimateTextTokens(renderFull(candidateBody + '\n\n' + compactTasks)) <= effectiveLimit;
      }
      return estimateTextTokens(renderFull(candidateBody)) <= effectiveLimit;
    };
  };
  const fitsNextSection = (candidateSection: string): boolean => {
    const candidateBody =
      sections.length > 0 ? `${sections.join('\n\n')}\n\n${candidateSection}` : candidateSection;
    return estimateTextTokens(renderFull(candidateBody)) <= maxTokens;
  };
  const pushSection = (rendered: string | null) => {
    if (rendered && fitsNextSection(rendered)) {
      sections.push(rendered);
    }
  };

  // 1. Todo list with statuses (TodoDoc)
  if (hasTodos) {
    const done = input.todos.filter(t => t.status === 'completed').length;
    const todoLines = input.todos.map(t => `- ${TODO_MARKS[t.status]} ${t.content}`);
    pushSection(
      fitListSection(
        `### Todos (${done}/${input.todos.length} done)`,
        todoLines,
        fitsSectionWithReserve(0),
        omitted => `- ... (${omitted} additional todo${omitted === 1 ? '' : 's'} omitted)`,
      ),
    );
  }

  // 2. Active plan text (PlanDoc)
  if (hasPlan) {
    pushSection(
      fitTextSection(
        '### Active Plan',
        input.activePlan!,
        fitsSectionWithReserve(1),
        '... (plan excerpt, see the compaction summary for remaining steps)',
      ),
    );
  }

  // 3. Open subagents (running/interrupted/unreported first, then open completed/errored agents holding slots)
  if (hasTasks) {
    const fitsTaskBudget = fitsSectionWithReserve(2);
    const fullTaskLines = input.tasks.map(
      t =>
        t.kind
          ? `- ${t.id} [${t.status}] (${t.kind}) ${sliceUnicodePrefix(t.description, 120)}`
          : `- ${t.id} [${t.status}] ${sliceUnicodePrefix(t.description, 120)}`,
    );
    const renderedFull = fitListSection(
      '### Background Tasks',
      fullTaskLines,
      fitsTaskBudget,
      omitted =>
        `- ... (${omitted} more agent${omitted === 1 ? '' : 's'} omitted; use list_agents or wait_agent)`,
      extraOmittedTasks,
    );
    // H16: If descriptions caused any open agent IDs to be dropped, fall back to compact ID + status
    // lines first so the model never loses discoverability of open agents occupying the 6-agent limit.
    const droppedWithDescriptions =
      renderedFull === null ||
      (input.tasks.length > 0 && renderedFull.includes('more agent'));
    if (droppedWithDescriptions) {
      const compactTaskLines = input.tasks.slice(0, 6).map(formatCompactTask);
      const renderedCompact = fitListSection(
        '### Background Tasks',
        compactTaskLines,
        fitsTaskBudget,
        omitted =>
          `- ... (${omitted} more agent${omitted === 1 ? '' : 's'} omitted; use list_agents or wait_agent)`,
        extraOmittedTasks + input.tasks.length - compactTaskLines.length,
      );
      pushSection(input.tasks.length <= 6 && fitsNextSection(compactTasks) && !extraOmittedTasks ? compactTasks : renderedCompact ?? renderedFull);
    } else {
      pushSection(renderedFull);
    }
  }

  // 4. Running background processes
  if (hasProcesses) {
    const procLines = input.processes.map(p => {
      const cmd = sliceUnicodePrefix(p.command.split('\n')[0]!.trim(), 140);
      return `- ${p.id}: ${cmd} (in ${p.cwd})`;
    });
    pushSection(
      fitListSection(
        '### Running Processes',
        procLines,
        fitsSectionWithReserve(3),
        omitted =>
          `- ... (${omitted} more running process${omitted === 1 ? '' : 'es'} omitted; inspect running jobs via bash ps if needed)`,
      ),
    );
  }

  // 5. Five most recently read or edited file paths (paths only, never contents)
  // M3: Escape control characters (including line breaks) so unusual filenames cannot forge extra
  // list entries or instructions inside the working-state reminder.
  if (hasFiles) {
    const sanitizePathForReminder = (rawPath: string): string =>
      rawPath.replace(/[\x00-\x1f\x7f\u2028\u2029]/g, ch => {
        if (ch === '\u2028' || ch === '\u2029') return '\\u' + ch.charCodeAt(0).toString(16);
        if (ch === '\n') return '\\n';
        if (ch === '\r') return '\\r';
        if (ch === '\t') return '\\t';
        return `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`;
      });
    const fileLines = input.recentFiles.slice(0, 5).map(path => `- ${sanitizePathForReminder(path)}`);
    pushSection(
      fitListSection(
        '### Recent Files',
        fileLines,
        fitsSectionWithReserve(4),
        omitted =>
          `- ... (${omitted} more recent file path${omitted === 1 ? '' : 's'} omitted; check <wivyn-file-ops> in the compaction summary or use find)`,
      ),
    );
  }

  // 6. Original delegation text when trimmed out of the kept window
  if (hasDelegation) {
    pushSection(
      fitTextSection(
        '### Original Delegation',
        input.originalDelegation!,
        fitsNextSection,
        '... (delegation truncated, refer to the earlier request and conversation summary)',
      ),
    );
  }

  if (sections.length === 0) return undefined;

  let body = sections.join('\n\n');
  let full = renderFull(body);
  if (estimateTextTokens(full) > maxTokens) {
    const suffix = '\n... (excerpt)';
    const endWithSuffix = binarySearchUnicodePrefix(body, prefix =>
      estimateTextTokens(renderFull(`${prefix.trimEnd()}${suffix}`)) <= maxTokens,
    );
    if (endWithSuffix > 0) {
      body = `${body.slice(0, endWithSuffix).trimEnd()}${suffix}`;
    } else if (estimateTextTokens(renderFull(suffix.trimStart())) <= maxTokens) {
      body = suffix.trimStart();
    } else {
      const bareEnd = binarySearchUnicodePrefix(body, prefix =>
        estimateTextTokens(renderFull(prefix.trimEnd())) <= maxTokens,
      );
      body = body.slice(0, bareEnd).trimEnd();
    }
    full = renderFull(body);
  }
  return estimateTextTokens(full) <= maxTokens ? full : undefined;
}
