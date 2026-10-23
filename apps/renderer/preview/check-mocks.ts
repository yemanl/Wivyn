// Parses the preview sample data with the real contracts so the mock cannot drift from them.
import { InboxItemSchema, MemoryRecordSchema, OccurrenceSchema, RoutineProposalViewSchema, RoutineSchema, SkillDiscoverySchema, TaskLifecycleSchema, TaskResultSchema, TaskSummarySchema, McpSnapshotSchema, RunNowEntrySchema, ReviewedTaskAdmissionSchema } from '@wivyn/contracts';
import { inbox, memories, occurrences, proactive, proposal, result, routines, skills, tasks, execution, runNowInput, admission } from './mock-features';

const checks: [string, { parse(value: unknown): unknown }, unknown][] = [
  ...routines.map(value => ['routine', RoutineSchema, value] as [string, typeof RoutineSchema, unknown]),
  ...occurrences.map(value => ['occurrence', OccurrenceSchema, value] as [string, typeof OccurrenceSchema, unknown]),
  ['proposal', RoutineProposalViewSchema, proposal],
  ...tasks.map(value => ['task', TaskSummarySchema, value] as [string, typeof TaskSummarySchema, unknown]),
  ...await Promise.all(tasks.map(async value => ['lifecycle', TaskLifecycleSchema, await proactive.task(value)] as [string, typeof TaskLifecycleSchema, unknown])),
  ['result', TaskResultSchema, result],
  ...inbox.map(value => ['inbox', InboxItemSchema, value] as [string, typeof InboxItemSchema, unknown]),
  ...memories.map(value => ['memory', MemoryRecordSchema, value] as [string, typeof MemoryRecordSchema, unknown]),
  ['skills', SkillDiscoverySchema, await skills()],
  ['mcp', McpSnapshotSchema, await execution.mcp.snapshot()],
  ['run-now entry', RunNowEntrySchema, { input: runNowInput, capturedAt: '2026-10-23T08:56:00.000Z' }],
  ['task confirmation', ReviewedTaskAdmissionSchema, admission],
];
let failed = 0;
for (const [name, schema, value] of checks) {
  try { schema.parse(value); } catch (error) { failed++; console.error(name, error instanceof Error ? error.message : error); }
}
console.log(failed ? `${failed} invalid` : `${checks.length} valid`);
process.exitCode = failed ? 1 : 0;
