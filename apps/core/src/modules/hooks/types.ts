import { defineContract } from '@wivyn/protocol';
import { z } from 'zod';

export const DEFAULT_HOOK_TIMEOUT_MS = 15_000;
export const MIN_HOOK_TIMEOUT_MS = 100;
export const MAX_HOOK_TIMEOUT_MS = 120_000;
export const MAX_HOOK_OUTPUT_BYTES = 16_384;
export const MAX_RECENT_RUNS = 100;

export const HookEventSchema = z.enum(['PreToolUse', 'PostToolUse', 'TurnEnd', 'PreCompact']);
export type HookEvent = z.infer<typeof HookEventSchema>;

export const HookTypeSchema = z.enum(['command', 'http']);
export type HookType = z.infer<typeof HookTypeSchema>;

export const HookSourceSchema = z.enum(['global', 'project', 'plugin']);
export type HookSource = z.infer<typeof HookSourceSchema>;

export const HookRunStatusSchema = z.enum(['ok', 'blocked', 'error', 'timeout']);
export type HookRunStatus = z.infer<typeof HookRunStatusSchema>;

export const HookRuleSchema = z.strictObject({
  id: z.string().min(1).max(64),
  event: HookEventSchema,
  matcher: z.string().max(512).nullable(),
  type: HookTypeSchema,
  command: z.string().max(4096).nullable(),
  url: z.string().max(2048).nullable(),
  timeoutMs: z.number().int().min(MIN_HOOK_TIMEOUT_MS).max(MAX_HOOK_TIMEOUT_MS),
  source: HookSourceSchema,
  sourceLabel: z.string().min(1).max(256),
  enabled: z.boolean(),
});
export type HookRule = z.infer<typeof HookRuleSchema>;

export const HookRunRecordSchema = z.strictObject({
  id: z.string().min(1).max(64),
  hookId: z.string().min(1).max(64),
  event: HookEventSchema,
  toolName: z.string().max(200).nullable(),
  status: HookRunStatusSchema,
  durationMs: z.number().int().min(0).max(3_600_000),
  exitCode: z.number().int().nullable(),
  output: z.string().max(MAX_HOOK_OUTPUT_BYTES),
  at: z.iso.datetime(),
});
export type HookRunRecord = z.infer<typeof HookRunRecordSchema>;

/** Mirrors `packages/protocol/src/modules/hooks.ts` so the module works before protocol index re-exports it. */
export const hooksContract = defineContract({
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
        limit: z.number().int().min(1).max(MAX_RECENT_RUNS).optional(),
      }),
      output: z.array(HookRunRecordSchema).max(MAX_RECENT_RUNS),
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

export type ResolvedHookRule = HookRule & {
  readonly pluginRoot?: string | undefined;
};

export type HookPayload = {
  readonly event: HookEvent;
  readonly toolName: string | null;
  readonly args: Record<string, unknown> | null;
  readonly resultSummary: string | null;
  readonly cwd: string;
  readonly conversationId: string | null;
};

export type HookExecutionOutcome = {
  readonly record: HookRunRecord;
  readonly blocked: boolean;
  readonly reason?: string | undefined;
  readonly additionalContext?: string | undefined;
};

export type HooksStateFile = {
  overrides: Record<string, boolean>;
};

export type HooksApi = {
  list(cwd?: string): Promise<readonly HookRule[]>;
  reload(cwd?: string): Promise<readonly HookRule[]>;
  recentRuns(limit?: number): readonly HookRunRecord[];
};

declare module '../../runtime/module.js' {
  interface ModuleApis {
    hooks: HooksApi;
  }
}
