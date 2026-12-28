import { defineTool, type ModuleContext, type ModuleTool, Type } from '../../runtime/module.js';
import type { RequestResult, TurnCompletionEvidence } from '../conversations/types.js';

export const EXPLORATION_DEFER_TOOL = 'exploration_defer';

const UNRESOLVED_EXPLORATION_PATTERN = new RegExp(
  [
    '\\b(?:could\\s+not\\s+resolve|couldn\'t\\s+resolve|unable\\s+to\\s+resolve|cannot\\s+resolve|can\'t\\s+resolve',
    '|could\\s+not\\s+be\\s+resolved|remains\\s+unresolved|still\\s+unresolved|not\\s+resolved',
    '|still\\s+shows\\s+an\\s+open\\s+gap|open\\s+gap\\s+remains|remains\\s+open)\\b',
    '|未能解决|无法解决|尚未解决|仍未解决|依然未解决',
  ].join(''),
  'i',
);

const RESOLVED_OVERRIDE_PATTERN =
  /\b(?:no\s+longer\s+unresolved|now\s+resolved|has\s+been\s+resolved|was\s+resolved)\b/i;

export function isExplorationResolved(
  result: Pick<RequestResult, 'status' | 'reply' | 'finalAnswer' | 'toolResults' | 'truncation'>,
  evidence?: Pick<TurnCompletionEvidence, 'gaps' | 'staleVerification'> | undefined,
): boolean {
  if (result.status !== 'answered' || result.truncation) return false;
  if (
    result.toolResults.some(
      tool => tool.name === EXPLORATION_DEFER_TOOL && !tool.isError,
    )
  ) {
    return false;
  }
  if (evidence && (evidence.staleVerification || evidence.gaps.length > 0)) {
    return false;
  }
  const text = (result.finalAnswer ?? result.reply).trim();
  if (text && UNRESOLVED_EXPLORATION_PATTERN.test(text) && !RESOLVED_OVERRIDE_PATTERN.test(text)) {
    return false;
  }
  return true;
}

export function explorationTools(ctx: ModuleContext): ModuleTool[] {
  const deferTool: ModuleTool = {
    ...defineTool({
      name: EXPLORATION_DEFER_TOOL,
      description: 'Defer an unresolved pulse exploration so the curiosity stays open.',
      deferred: true,
      replay: 'safe',
      parameters: Type.Object({
        reason: Type.String({
          minLength: 1,
          maxLength: 500,
          description: 'Why the question remains unresolved.',
        }),
      }),
      async execute(input, call) {
        const prov = await ctx.use('conversations').provenanceOf(call.conversationId, call.taskId);
        if (prov?.provenance !== 'pulse') {
          return {
            isError: true,
            output: [
              {
                type: 'text',
                text: `${EXPLORATION_DEFER_TOOL} is only available during pulse explorations.`,
              },
            ],
          };
        }
        const reason = input.reason.trim().slice(0, 500);
        return {
          output: [{ type: 'text', text: `Deferred exploration as unresolved: ${reason}` }],
          details: { deferred: true as const, reason },
          control: { terminate: true },
        };
      },
    }),
    effect: 'none',
  };

  return [deferTool];
}
