import type { Todo } from '@wivyn/protocol';
import { estimateTextTokens } from '../../runtime/tokens.js';
import { clampSurrogateEnd, sliceUnicodePrefix } from '../../runtime/tool-output.js';

export const MAX_WORKING_STATE_TOKENS = 1_200;
export const INTERNAL_CONTEXT_LABEL = '[internal_context]';

export type WorkingStateTask = {
  readonly id: string;
  readonly status: string;
  readonly kind: string;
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
  if (input.todos.length > 0) {
    const done = input.todos.filter(t => t.status === 'completed').length;
    const todoLines = input.todos.map(t => `- ${TODO_MARKS[t.status]} ${t.content}`);
    pushSection(
      fitListSection(
        `### Todos (${done}/${input.todos.length} done)`,
        todoLines,
        fitsNextSection,
        omitted => `- ... (${omitted} additional todo${omitted === 1 ? '' : 's'} truncated)`,
      ),
    );
  }

  // 2. Active plan text (PlanDoc)
  if (input.activePlan?.trim()) {
    pushSection(
      fitTextSection(
        '### Active Plan',
        input.activePlan,
        fitsNextSection,
        '... (plan truncated to working-state budget)',
      ),
    );
  }

  // 3. Queued/running + unreported finished background tasks
  if (input.tasks.length > 0 || extraOmittedTasks > 0) {
    const taskLines = input.tasks.map(
      t => `- ${t.id} [${t.status}] (${t.kind}) ${sliceUnicodePrefix(t.description, 120)}`,
    );
    pushSection(
      fitListSection(
        '### Background Tasks',
        taskLines,
        fitsNextSection,
        omitted => `- ... (${omitted} more task${omitted === 1 ? '' : 's'} omitted; call task({ action: "list" }))`,
        extraOmittedTasks,
      ),
    );
  }

  // 4. Running background processes
  if (input.processes.length > 0) {
    const procLines = input.processes.map(p => {
      const cmd = sliceUnicodePrefix(p.command.split('\n')[0]!.trim(), 140);
      return `- ${p.id}: ${cmd} (in ${p.cwd})`;
    });
    pushSection(
      fitListSection(
        '### Running Processes',
        procLines,
        fitsNextSection,
        omitted =>
          `- ... (${omitted} more running process${omitted === 1 ? '' : 'es'} omitted due to working-state budget)`,
      ),
    );
  }

  // 5. Five most recently read or edited file paths (paths only, never contents)
  if (input.recentFiles.length > 0) {
    const fileLines = input.recentFiles.slice(0, 5).map(path => `- ${path}`);
    pushSection(
      fitListSection(
        '### Recent Files',
        fileLines,
        fitsNextSection,
        omitted => `- ... (${omitted} more recent file path${omitted === 1 ? '' : 's'} omitted; use read to inspect)`,
      ),
    );
  }

  // 6. Original delegation text when trimmed out of the kept window
  if (input.originalDelegation?.trim()) {
    pushSection(
      fitTextSection(
        '### Original Delegation',
        input.originalDelegation,
        fitsNextSection,
        '... (delegation truncated; earlier turns compacted)',
      ),
    );
  }

  if (sections.length === 0) return undefined;

  let body = sections.join('\n\n');
  let full = renderFull(body);
  if (estimateTextTokens(full) > maxTokens) {
    const suffix = '\n... (trimmed to working-state budget)';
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
