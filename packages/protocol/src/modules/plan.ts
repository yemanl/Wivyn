import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';
import { TODO_LIMITS } from './todo.js';
/** The tool Wivyn hands its plan to the owner with, offered only while it plans. */
export const PLAN_TOOL = 'plan_ready';
export const PLAN_LIMITS = { plan: 20_000, steps: TODO_LIMITS.items, step: TODO_LIMITS.content } as const;

/** What `plan_ready` is called with: the plan for the owner to read, in Markdown, and its steps, which become the task list. */
export const PlanArgumentsSchema = z.object({
  plan: z.string().trim().min(1).max(PLAN_LIMITS.plan),
  steps: z.array(z.string().trim().min(1).max(PLAN_LIMITS.step)).min(1).max(PLAN_LIMITS.steps),
});
export type PlanArguments = z.infer<typeof PlanArgumentsSchema>;

/**
 * Whether a conversation plans first, and `ready`, the call ID of the plan Wivyn handed in since planning was turned
 * on: the one the owner can start. Null until then.
 */
export const PlanStateSchema = z.strictObject({ conversationId: ConversationIdSchema, on: z.boolean(), ready: z.string().min(1).max(200).nullable() });
export type PlanState = z.infer<typeof PlanStateSchema>;

/**
 * Plan, planning before doing. While a conversation plans, Wivyn is offered only the tools that change nothing and
 * hands in its plan with `plan_ready`; turning planning off offers every tool again. `set` is refused while a turn of
 * the conversation is pending. `changed` says a conversation's state changed. Errors: `unknown_conversation`,
 * `conversation_busy`.
 */
export const plan = defineContract({
  name: 'plan',
  methods: {
    read: { input: z.strictObject({ conversationId: ConversationIdSchema }), output: PlanStateSchema },
    set: { input: z.strictObject({ conversationId: ConversationIdSchema, on: z.boolean() }), output: PlanStateSchema },
  },
  events: {
    changed: z.strictObject({ conversationId: ConversationIdSchema }),
  },
});
