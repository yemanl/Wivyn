import { AskArgumentsSchema } from '@wivyn/accord';
import type { ToolItem } from '@/trace/describe';
import type { TurnStatus } from '../types';

export type AskOption = { label: string; description: string | null };
/** What the card shows of one `ask_owner` call. `allowText` is false only with options. */
export type Ask = { question: string; detail: string | null; options: AskOption[]; allowText: boolean; status: 'open' | 'answered' | 'cancelled'; answer: string | null };

const answerOf = (item: ToolItem) => {
  const details = item.details;
  return item.status === 'done' && details && typeof details === 'object' && !Array.isArray(details) && typeof details.answer === 'string' ? details.answer : null;
};

/**
 * An `ask_owner` call as a card: open while its turn waits on it, answered by its result, and cancelled when it
 * failed or its turn settled without an answer (stopped). Null when the arguments are not an ask.
 */
export function askOf(item: ToolItem, turn: TurnStatus): Ask | null {
  const args = AskArgumentsSchema.safeParse(item.arguments);
  if (!args.success) return null;
  const options = (args.data.options ?? []).map(option => ({ label: option.label.trim(), description: option.description ?? null }));
  const answer = answerOf(item);
  const settled = item.status === 'error' || item.status === 'done' || (turn !== null && turn !== 'pending');
  return {
    question: args.data.question, detail: args.data.detail ?? null, options, allowText: options.length === 0 || args.data.allowText !== false,
    status: answer !== null ? 'answered' : settled ? 'cancelled' : 'open', answer,
  };
}
