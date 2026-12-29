import {
  SUBAGENT_LIMITS,
  ThinkingLevelSchema,
  type AgentRole,
  type ModelSlot,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { type ModuleContext, Type } from '../../runtime/module.js';

const SUBAGENT_SLOT_NAMES = new Set<ModelSlot>([
  'subagentDefault',
  'subagentExplorer',
  'subagentWorker',
]);

function roleToModelSlot(role: AgentRole): ModelSlot {
  switch (role) {
    case 'explorer':
      return 'subagentExplorer';
    case 'worker':
      return 'subagentWorker';
    case 'default':
      return 'subagentDefault';
  }
}

const agentTypeParam = Type.Union(
  [Type.Literal('default'), Type.Literal('explorer'), Type.Literal('worker')],
  {
    description:
      'Role for the new agent: `default` (general working agent), `explorer` (read-only codebase search/investigation, safe while planning), or `worker` (execution and production changes with explicit file ownership). Defaults to `default`.',
  },
);

const thinkingEffortParam = Type.Union(
  [
    Type.Literal('off'),
    Type.Literal('minimal'),
    Type.Literal('low'),
    Type.Literal('medium'),
    Type.Literal('high'),
    Type.Literal('xhigh'),
    Type.Literal('max'),
    Type.Literal('ultra'),
  ],
  {
    description: 'Optional reasoning/thinking effort override for the spawned agent.',
  },
);

const modeParam = Type.Union([Type.Literal('apply'), Type.Literal('dry_run')], {
  description:
    'Project-bound `default`/`worker` agents only: `apply` (default) 3-way merges clean LayerFS edits on completion; `dry_run` stages edits on a LayerFS branch for explicit `agent_branch` apply/discard.',
});

export const spawnParameters = Type.Object({
  message: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.message,
    description: 'Initial task prompt and deliverables for the subagent.',
  }),
  agent_type: Type.Optional(agentTypeParam),
  fork_context: Type.Optional(
    Type.Boolean({
      description:
        'When true, copy sanitized prior parent user/assistant conversation messages (without raw tool payloads or reasoning blocks) into the child before its initial prompt. Defaults to false.',
    }),
  ),
  model: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 200,
      description:
        'Optional configured gateway model ID or configured subagent model slot (`subagentDefault`, `subagentExplorer`, `subagentWorker`). Omit to use the role slot or inherit the parent model.',
    }),
  ),
  reasoning_effort: Type.Optional(thinkingEffortParam),
  mode: Type.Optional(modeParam),
});

export const sendInputParameters = Type.Object({
  target: Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Agent ID returned by `spawn_agent`.',
  }),
  message: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.message,
    description: 'Follow-up message to send to the agent.',
  }),
  interrupt: Type.Optional(
    Type.Boolean({
      description:
        'When true, aborts any active turn on the target agent and starts this message immediately. When false or omitted, queues behind an active turn or starts a new turn if idle.',
    }),
  ),
});

export const waitParameters = Type.Object({
  targets: Type.Array(Type.String({ minLength: 1, maxLength: 128 }), {
    minItems: 1,
    maxItems: SUBAGENT_LIMITS.maxTargets,
    description: 'Non-empty list of agent IDs to wait for.',
  }),
  timeout_ms: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: `Maximum time in milliseconds to wait before timing out (default ${SUBAGENT_LIMITS.defaultWaitTimeoutMs}, clamped to ${SUBAGENT_LIMITS.minWaitTimeoutMs}..${SUBAGENT_LIMITS.maxWaitTimeoutMs}).`,
    }),
  ),
});

export const closeParameters = Type.Object({
  target: Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Agent ID to close (`shutdown`), releasing its concurrency slot and LayerFS mount.',
  }),
});

export const resumeParameters = Type.Object({
  id: Type.String({
    minLength: 1,
    maxLength: 128,
    description: 'Previously closed (`shutdown`) agent ID to reopen.',
  }),
});

export const agentBranchParameters = Type.Object({
  action: Type.Union([Type.Literal('apply'), Type.Literal('discard')], {
    description: 'Whether to apply the staged LayerFS branch to the host project or discard it.',
  }),
  branch: Type.String({
    minLength: 1,
    maxLength: 64,
    description: 'The staged LayerFS branch ID returned by a `dry_run` subagent.',
  }),
});

export function formatBranchRejection(
  branch: string,
  reason:
    | 'not_found'
    | 'forbidden'
    | 'already_applied'
    | 'already_discarded'
    | 'expired'
    | 'in_progress',
): string {
  switch (reason) {
    case 'not_found':
    case 'forbidden':
      return `Staged LayerFS branch \`${branch}\` was not found in this conversation.`;
    case 'already_applied':
      return `Staged LayerFS branch \`${branch}\` has already been applied.`;
    case 'already_discarded':
      return `Staged LayerFS branch \`${branch}\` has already been discarded.`;
    case 'expired':
      return `Staged LayerFS branch \`${branch}\` has expired.`;
    case 'in_progress':
      return `Staged LayerFS branch \`${branch}\` is currently being applied by another call.`;
  }
}

export function resolveSubagentModelAndThinking(
  ctx: ModuleContext,
  params: {
    role: AgentRole;
    requestedModel?: string | undefined;
    requestedEffort?: ThinkingLevel | undefined;
    parentModel: { provider: string; modelId: string } | undefined;
    parentThinking: string | undefined;
  },
):
  | {
      ok: true;
      model: { provider: string; modelId: string } | undefined;
      thinking: ThinkingLevel;
    }
  | { ok: false; error: string } {
  const modelsApi = ctx.has('models') ? ctx.use('models') : undefined;
  const trimmedRequested = params.requestedModel?.trim();
  let resolvedModel = params.parentModel;
  let overriddenModel = false;

  if (trimmedRequested) {
    if (!modelsApi) {
      return { ok: false, error: `Model "${trimmedRequested}" is not configured.` };
    }
    const direct = modelsApi.resolveConfiguredModel(trimmedRequested);
    if (direct) {
      resolvedModel = direct;
      overriddenModel = true;
    } else if (SUBAGENT_SLOT_NAMES.has(trimmedRequested as ModelSlot)) {
      const fromSlot = modelsApi.slotModel(trimmedRequested as ModelSlot);
      if (!fromSlot) {
        return {
          ok: false,
          error: `Model slot "${trimmedRequested}" is not configured with an available gateway model.`,
        };
      }
      resolvedModel = fromSlot;
      overriddenModel = true;
    } else {
      const available = modelsApi.configuredModelIds();
      const hint = available.length > 0 ? ` Configured models: ${available.join(', ')}.` : '';
      return {
        ok: false,
        error: `Model "${trimmedRequested}" is not configured.${hint}`,
      };
    }
  } else if (modelsApi) {
    const slotChoice = modelsApi.slotModel(roleToModelSlot(params.role));
    if (slotChoice) {
      resolvedModel = slotChoice;
      overriddenModel = slotChoice.modelId !== params.parentModel?.modelId;
    } else if (params.parentModel) {
      resolvedModel = modelsApi.modelFor(params.parentModel);
    }
  }

  const parentParsedThinking = ThinkingLevelSchema.safeParse(params.parentThinking);
  const fallbackThinking = overriddenModel
    ? undefined
    : parentParsedThinking.success
      ? parentParsedThinking.data
      : undefined;
  const preferredThinking = params.requestedEffort ?? fallbackThinking;
  const resolvedThinking: ThinkingLevel = modelsApi
    ? modelsApi.thinkingFor(resolvedModel, preferredThinking)
    : (preferredThinking ?? 'off');

  return { ok: true, model: resolvedModel, thinking: resolvedThinking };
}
