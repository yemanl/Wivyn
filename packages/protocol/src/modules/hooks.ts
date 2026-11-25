import { z } from 'zod';
import { defineContract } from '../wire/contract.js';

export const HookEventSchema = z.enum(['PreToolUse', 'PostToolUse', 'TurnEnd', 'PreCompact']);
export type HookEvent = z.infer<typeof HookEventSchema>;

export const HookTypeSchema = z.enum(['command', 'http']);
export type HookType = z.infer<typeof HookTypeSchema>;

export const HookSourceSchema = z.enum(['global', 'project', 'plugin']);
export type HookSource = z.infer<typeof HookSourceSchema>;

export const HookRunStatusSchema = z.enum(['ok', 'blocked', 'error', 'timeout']);
export type HookRunStatus = z.infer<typeof HookRunStatusSchema>;

/** One resolved lifecycle hook rule merged from global, project, or plugin hooks.json. */
export const HookRuleSchema = z.strictObject({
  id: z.string().min(1).max(64),
  event: HookEventSchema,
  matcher: z.string().max(512).nullable(),
  type: HookTypeSchema,
  command: z.string().max(4096).nullable(),
  url: z.string().max(2048).nullable(),
  timeoutMs: z.number().int().min(100).max(120_000),
  source: HookSourceSchema,
  sourceLabel: z.string().min(1).max(256),
  enabled: z.boolean(),
});
export type HookRule = z.infer<typeof HookRuleSchema>;

/** One execution record kept in the in-memory ring buffer (last 100 runs). */
export const HookRunRecordSchema = z.strictObject({
  id: z.string().min(1).max(64),
  hookId: z.string().min(1).max(64),
  event: HookEventSchema,
  toolName: z.string().max(200).nullable(),
  status: HookRunStatusSchema,
  durationMs: z.number().int().min(0).max(3_600_000),
  exitCode: z.number().int().nullable(),
  output: z.string().max(16_384),
  at: z.iso.datetime(),
});
export type HookRunRecord = z.infer<typeof HookRunRecordSchema>;

/** Deterministic lifecycle hooks (`PreToolUse`, `PostToolUse`, `TurnEnd`, `PreCompact`). */
export const hooks = defineContract({
  name: 'hooks',
  methods: {
    list: {
      input: z.strictObject({
        cwd: z.string().max(4096).optional(),
      }),
      output: z.array(HookRuleSchema).max(512),
    },
    recentRuns: {
      input: z.strictObject({
        limit: z.number().int().min(1).max(100).optional(),
      }),
      output: z.array(HookRunRecordSchema).max(100),
    },
    setEnabled: {
      input: z.strictObject({
        id: z.string().min(1).max(64),
        enabled: z.boolean(),
        cwd: z.string().max(4096).optional(),
      }),
      output: HookRuleSchema,
    },
    test: {
      input: z.strictObject({
        id: z.string().min(1).max(64),
        cwd: z.string().max(4096).optional(),
        toolName: z.string().max(200).optional(),
      }),
      output: HookRunRecordSchema,
    },
    reload: {
      input: z.strictObject({
        cwd: z.string().max(4096).optional(),
      }),
      output: z.array(HookRuleSchema).max(512),
    },
  },
  events: {
    changed: z.strictObject({}),
    ran: HookRunRecordSchema,
  },
});
