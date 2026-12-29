import type { Todo } from '@wivyn/protocol';
import { estimateTextTokens } from '../../runtime/tokens.js';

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

function truncateToTokenBudget(text: string, maxTokens: number, suffix: string): string {
  if (maxTokens <= 0) return '';
  if (estimateTextTokens(text) <= maxTokens) return text;
  const suffixTokens = estimateTextTokens(suffix);
  if (suffixTokens >= maxTokens) return '';

  let low = 0;
  let high = text.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${text.slice(0, mid).trimEnd()}${suffix}`;
    if (estimateTextTokens(candidate) <= maxTokens) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  if (low === 0) return '';
  return `${text.slice(0, low).trimEnd()}${suffix}`;
}

function fitListSection(
  heading: string,
  items: readonly string[],
  budgetTokens: number,
  overflowLine: string,
): string | null {
  if (items.length === 0) return null;
  const full = [heading, ...items].join('\n');
  if (estimateTextTokens(full) <= budgetTokens) return full;

  const minWithOverflow = [heading, overflowLine].join('\n');
  if (estimateTextTokens(minWithOverflow) > budgetTokens) return null;

  const kept: string[] = [heading];
  for (const item of items) {
    const candidate = [...kept, item, overflowLine].join('\n');
    if (estimateTextTokens(candidate) <= budgetTokens) {
      kept.push(item);
    } else {
      break;
    }
  }
  kept.push(overflowLine);
  return kept.join('\n');
}

function fitTextSection(
  heading: string,
  body: string,
  budgetTokens: number,
  overflowLine: string,
): string | null {
  const trimmed = body.trim();
  if (!trimmed) return null;
  const full = `${heading}\n${trimmed}`;
  if (estimateTextTokens(full) <= budgetTokens) return full;

  const minWithOverflow = `${heading}\n${overflowLine}`;
  if (estimateTextTokens(minWithOverflow) > budgetTokens) return null;

  let low = 0;
  let high = trimmed.length;
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    const candidate = `${heading}\n${trimmed.slice(0, mid).trimEnd()}\n${overflowLine}`;
    if (estimateTextTokens(candidate) <= budgetTokens) {
      low = mid;
    } else {
      high = mid - 1;
    }
  }
  if (low === 0) return minWithOverflow;
  return `${heading}\n${trimmed.slice(0, low).trimEnd()}\n${overflowLine}`;
}

/**
 * Deterministically renders the bounded post-compaction working-state block
 * strictly in ADR-0038 §1 priority order within the 1,200 estimated-token hard cap.
 * Returns `undefined` when all working-state inputs are empty.
 */
export function renderWorkingStateReminder(input: WorkingStateInput): string | undefined {
  const hasAny =
    input.todos.length > 0 ||
    Boolean(input.activePlan?.trim()) ||
    input.tasks.length > 0 ||
    input.processes.length > 0 ||
    input.recentFiles.length > 0 ||
    Boolean(input.originalDelegation?.trim());
  if (!hasAny) return undefined;

  const maxTokens = Math.max(120, input.maxTokens ?? MAX_WORKING_STATE_TOKENS);
  const openTag =
    `${INTERNAL_CONTEXT_LABEL}\n` +
    `<working-state compaction-id="${input.compactionEntryId}">\n` +
    'Internal working state restored after compaction (not an owner message):';
  const closeTag = '</working-state>';

  const envelopeTokens = estimateTextTokens(`${openTag}\n\n${closeTag}`);
  let remaining = Math.max(0, maxTokens - envelopeTokens);
  const sections: string[] = [];
  const available = () => Math.max(0, remaining - (sections.length > 0 ? 1 : 0));

  const pushSection = (rendered: string | null) => {
    if (!rendered || remaining <= 0) return;
    const sepTokens = sections.length > 0 ? 1 : 0;
    const cost = estimateTextTokens(rendered) + sepTokens;
    if (cost <= remaining) {
      sections.push(rendered);
      remaining -= cost;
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
        available(),
        '- ... (additional todos truncated)',
      ),
    );
  }

  // 2. Active plan text (PlanDoc.ready)
  if (input.activePlan?.trim()) {
    pushSection(
      fitTextSection(
        '### Active Plan',
        input.activePlan,
        available(),
        '... (plan truncated; inspect earlier files with read)',
      ),
    );
  }

  // 3. Queued/running + unreported finished background tasks
  if (input.tasks.length > 0) {
    const taskLines = input.tasks.map(
      t => `- ${t.id} [${t.status}] (${t.kind}) ${t.description.slice(0, 120)}`,
    );
    pushSection(
      fitListSection(
        '### Background Tasks',
        taskLines,
        available(),
        '- ... (more tasks omitted; call task({ action: "list" }))',
      ),
    );
  }

  // 4. Running background processes
  if (input.processes.length > 0) {
    const procLines = input.processes.map(p => {
      const cmd = p.command.split('\n')[0]!.trim().slice(0, 140);
      return `- ${p.id}: ${cmd} (in ${p.cwd})`;
    });
    pushSection(
      fitListSection(
        '### Running Processes',
        procLines,
        available(),
        '- ... (more processes omitted; inspect with process_output)',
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
        available(),
        '- ... (use read to inspect files)',
      ),
    );
  }

  // 6. Original delegation text when trimmed out of the kept window
  if (input.originalDelegation?.trim()) {
    pushSection(
      fitTextSection(
        '### Original Delegation',
        input.originalDelegation,
        available(),
        '... (delegation truncated; earlier turns compacted)',
      ),
    );
  }

  if (sections.length === 0) return undefined;

  let body = sections.join('\n\n');
  let full = `${openTag}\n\n${body}\n${closeTag}`;
  if (estimateTextTokens(full) > maxTokens) {
    const allowedBodyTokens = Math.max(0, maxTokens - envelopeTokens);
    body = truncateToTokenBudget(body, allowedBodyTokens, '\n... (trimmed to working-state budget)');
    full = `${openTag}\n\n${body}\n${closeTag}`;
  }
  return full;
}
