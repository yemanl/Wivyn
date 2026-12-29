import { defineTool, type ModuleContext, type ModuleTool, Type } from '../../runtime/module.js';
import type { RequestResult, TurnCompletionEvidence } from '../conversations/types.js';

export const EXPLORATION_DEFER_TOOL = 'exploration_defer';

const UNRESOLVED_EXPLORATION_PATTERN = new RegExp(
  [
    '\\b(?:could\\s+not\\s+resolve|couldn\'t\\s+resolve|unable\\s+to\\s+resolve|cannot\\s+resolve|can\'t\\s+resolve',
    '|could\\s+not\\s+be\\s+resolved|remains\\s+unresolved|still\\s+unresolved|not\\s+resolved',
    '|still\\s+shows\\s+an\\s+open\\s+gap|open\\s+gap\\s+remains|remains\\s+open)\\b',
    "|(?:could not|couldn't|cannot|can't|unable to) determine (?:(?:the )?(?:answer|cause|root cause|reason)|why|whether)\\b",
    '|\\b(?:is|was|remains) (?:still )?unresolved\\b',
    '|还没(?:有)?解决|未能解决|无法解决|尚未解决|仍未解决|依然未解决|无法确定|未能确定',
  ].join(''),
  'i',
);

const RETRACTED_INITIAL_UNRESOLVED = new RegExp(
  [
    '\\b(?:(?:initially|at first),?\\s+)?',
    "I (?:could not|couldn't) resolve (?:it|the (?:original )?(?:question|issue))",
    '(?:\\s+(?:initially|at first))?,?\\s+but ',
    '(?=[^.!?]*?\\b(?:it|the (?:original )?(?:question|issue)) (?:is|has been) (?:now )?resolved\\b)',
  ].join(''),
  'gi',
);

const RETRACTED_INITIAL_UNRESOLVED_ZH =
  /(?:起初|一开始)(?:未能|无法)解决(?:该|这个|原)?问题[，,]\s*但(?=[^。！？]*?(?:该|这个|原)?问题(?:现在|目前)?已(?:经)?解决)/g;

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
  // Only retract an explicitly earlier failure about the same question.
  // A later success on a different issue cannot close an open question.
  const current = text
    .replace(RETRACTED_INITIAL_UNRESOLVED, '')
    .replace(RETRACTED_INITIAL_UNRESOLVED_ZH, '')
    .replace(/\b(?:is|was) (?:not|no longer) unresolved\b/gi, '');
  return text.length > 0 && !UNRESOLVED_EXPLORATION_PATTERN.test(current);
}

export function explorationTools(ctx: ModuleContext): ModuleTool[] {
  const deferTool: ModuleTool = {
    ...defineTool({
      name: EXPLORATION_DEFER_TOOL,
      description: 'Defer an unresolved pulse exploration so the curiosity stays open.',
      callers: ['model'],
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
