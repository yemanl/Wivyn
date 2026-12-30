import { SUBAGENT_LIMITS, ThinkingLevelSchema, type ThinkingLevel } from '@wivyn/protocol';
import { type ModuleContext, Type } from '../../runtime/module.js';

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

const forkTurnsParam = Type.Union([Type.Literal('all'), Type.Literal('none')], {
  description:
    'Context inheritance mode: `"all"` (default, inherits parent effective context — native full fork when same model/compatible format, portable context across providers) or `"none"` (fresh context with only `message`).',
});

const modeParam = Type.Union([Type.Literal('shared'), Type.Literal('dry_run')], {
  description:
    'Workspace mode: `"shared"` (default, edits project files directly in the shared working directory) or `"dry_run"` (isolated LayerFS workspace staging edits on a branch for explicit `agent_branch` apply/discard; fails loudly if LayerFS is unavailable).',
});

export const spawnParameters = Type.Object({
  task_name: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.taskNameMaxLength,
    description:
      'Short unique identifier for this subagent under `/root/<task_name>` (lowercase ASCII letters, digits, underscores only; rejects `root`, `.`, `..`, `/`).',
  }),
  message: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.message,
    description: 'Initial task prompt, file/module ownership boundaries, and deliverables for the subagent.',
  }),
  fork_turns: Type.Optional(forkTurnsParam),
  model: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: 200,
      description:
        'Optional stable model ID from the user model configuration. Precedence: explicit `model` > configured `subagentDefault` > parent model.',
    }),
  ),
  reasoning_effort: Type.Optional(thinkingEffortParam),
  mode: Type.Optional(modeParam),
});

export const sendMessageParameters = Type.Object({
  target: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.agentPathMaxLength,
    description:
      'Target agent path (absolute `/root` or `/root/<task_name>`, or relative to caller path).',
  }),
  message: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.message,
    description: 'Non-empty message to queue into the target agent mailbox (steers if running; does not wake an idle agent).',
  }),
});

export const followupTaskParameters = Type.Object({
  target: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.agentPathMaxLength,
    description:
      'Target subagent path (absolute `/root/<task_name>` or relative to caller path; cannot target `/root`).',
  }),
  message: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.message,
    description: 'Non-empty follow-up task instructions to run on the target subagent.',
  }),
});

export const waitParameters = Type.Object({
  timeout_ms: Type.Optional(
    Type.Integer({
      minimum: 1,
      description: `Maximum time in milliseconds to wait for mailbox updates (default ${SUBAGENT_LIMITS.defaultWaitTimeoutMs}, min ${SUBAGENT_LIMITS.minWaitTimeoutMs}, max ${SUBAGENT_LIMITS.maxWaitTimeoutMs}).`,
    }),
  ),
});

export const interruptParameters = Type.Object({
  target: Type.String({
    minLength: 1,
    maxLength: SUBAGENT_LIMITS.agentPathMaxLength,
    description: 'Target subagent path to interrupt (cannot target `/root` or self).',
  }),
});

export const listAgentsParameters = Type.Object({
  path_prefix: Type.Optional(
    Type.String({
      minLength: 1,
      maxLength: SUBAGENT_LIMITS.agentPathMaxLength,
      description: 'Optional agent path prefix filter (defaults to `/root`).',
    }),
  ),
});

export const agentBranchParameters = Type.Object({
  action: Type.Union([Type.Literal('apply'), Type.Literal('discard')], {
    description: 'Whether to apply the staged LayerFS branch to the host project or discard it.',
  }),
  branch: Type.String({
    minLength: 1,
    maxLength: 64,
    description: 'The staged LayerFS branch ID produced by a `dry_run` subagent.',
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

/**
 * Resolves subagent model and thinking level with strict precedence:
 *   explicit `spawn_agent.model` > configured `slots.subagentDefault` > parent model.
 *
 * Accepts any stable user-configured model ID (no hardcoded allowlist). Fails loudly when an
 * explicit `model` is unknown or unavailable. Switching models without explicit `reasoning_effort`
 * uses the target model's default thinking level.
 */
export function resolveSubagentModelAndThinking(
  ctx: ModuleContext,
  params: {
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
      parentApi?: string | undefined;
      childApi?: string | undefined;
    }
  | { ok: false; error: string } {
  const modelsApi = ctx.has('models') ? ctx.use('models') : undefined;
  let resolvedModel = params.parentModel;
  let switchedModel = false;

  if (params.requestedModel !== undefined) {
    const trimmedRequested = params.requestedModel.trim();
    if (!trimmedRequested) {
      return { ok: false, error: '`model` must be a non-empty model ID when provided.' };
    }
    if (!modelsApi) {
      return { ok: false, error: `Model "${trimmedRequested}" is not configured or unavailable.` };
    }
    const found = modelsApi.resolveConfiguredModel(trimmedRequested);
    if (!found) {
      return {
        ok: false,
        error: `Model "${trimmedRequested}" is not configured or unavailable in your model settings.`,
      };
    }
    resolvedModel = { provider: found.provider, modelId: found.modelId };
    switchedModel =
      resolvedModel.modelId !== params.parentModel?.modelId ||
      resolvedModel.provider !== params.parentModel?.provider;
  } else {
    const slotDefault = modelsApi?.slotModel('subagentDefault');
    if (slotDefault) {
      resolvedModel = slotDefault;
      switchedModel =
        resolvedModel.modelId !== params.parentModel?.modelId ||
        resolvedModel.provider !== params.parentModel?.provider;
    }
  }

  const parentParsedThinking = ThinkingLevelSchema.safeParse(params.parentThinking);
  const fallbackThinking = switchedModel
    ? undefined
    : parentParsedThinking.success
      ? parentParsedThinking.data
      : undefined;
  const preferredThinking = params.requestedEffort ?? fallbackThinking;
  const resolvedThinking: ThinkingLevel = modelsApi
    ? modelsApi.thinkingFor(resolvedModel, preferredThinking)
    : (preferredThinking ?? 'off');

  const parentMeta = modelsApi?.modelMetadata(params.parentModel);
  const childMeta = modelsApi?.modelMetadata(resolvedModel);

  return {
    ok: true,
    model: resolvedModel,
    thinking: resolvedThinking,
    parentApi: parentMeta?.api,
    childApi: childMeta?.api,
  };
}
