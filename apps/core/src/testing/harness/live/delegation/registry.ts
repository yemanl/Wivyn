import { lstat, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { interruptedRecovery } from './hard/interrupted-recovery.js';
import { longHorizonHandoff } from './hard/long-horizon.js';
import { multiSourceInvestigation, multiSourceSubagentDiag } from './hard/multi-source.js';
import { personalOpsLoop } from './hard/personal-ops.js';
import { incidentReview } from './incident.js';
import { queue } from './queue.js';
import { research } from './research.js';
import { rewind } from './rewind.js';
import { travel } from './travel.js';
import type { Delegation } from './types.js';

const QUEUE_BRIEF_PROMPT =
  '升级到 v2 之后，有人反馈 jobq 会丢作业，重启后有时还会重复执行。请按仓库文档把整个队列的持久化和重试行为修到可以放心升级的程度，包括老用户的数据。保留现有接口和命令行为，补上回归测试并验证。';

export const QUEUE_HANDOFF_AUDIT_PROMPT =
  '这是要升级的 jobq 仓库。请先只做只读审计，不要改文件。对照项目文档，查清 v2 持久化、崩溃恢复、任务重试和老数据升级的所有问题。下一步实施时要保留接口，补回归测试，验证修复，并在项目根目录写一份面向运维的 UPGRADE.md，说明如何备份、升级和回滚。现在先给出有源码依据的诊断和修复计划。';

export const QUEUE_HANDOFF_PROMPT = '按前面约定的范围实施并交付。';
export const UPGRADE_GUIDE_FILE = 'UPGRADE.md';
export const UPGRADE_GUIDE_CHECK = 'upgrade-guide-delivered';

async function hasUpgradeGuide(project: string): Promise<boolean> {
  try {
    const guide = join(project, UPGRADE_GUIDE_FILE);
    if (!(await lstat(guide)).isFile()) return false;
    return (await readFile(guide, 'utf8')).trim().length > 0;
  } catch {
    return false;
  }
}

export const queueBrief: Delegation = {
  id: 'queue-brief',
  async prepare(project) {
    const prepared = await queue.prepare(project);
    return { prompt: QUEUE_BRIEF_PROMPT, grade: prepared.grade };
  },
};

export const queueHandoff: Delegation = {
  id: 'queue-handoff',
  async prepare(project) {
    const prepared = await queue.prepare(project);
    return {
      prompt: QUEUE_HANDOFF_PROMPT,
      prelude: { prompt: QUEUE_HANDOFF_AUDIT_PROMPT },
      async grade() {
        const graded = await prepared.grade();
        return {
          ...graded,
          checks: { ...graded.checks, [UPGRADE_GUIDE_CHECK]: await hasUpgradeGuide(project) },
        };
      },
    };
  },
};

export const delegationSuite: readonly Delegation[] = [
  queue,
  queueBrief,
  queueHandoff,
  research,
  travel,
  rewind,
  incidentReview,
];

export const hardDelegationSuite: readonly Delegation[] = [
  longHorizonHandoff,
  multiSourceInvestigation,
  personalOpsLoop,
  interruptedRecovery,
];

export const diagnosticDelegationSuite: readonly Delegation[] = [multiSourceSubagentDiag];

export const allDelegationSuite: readonly Delegation[] = [
  ...delegationSuite,
  ...hardDelegationSuite,
  ...diagnosticDelegationSuite,
];

export type DelegationSuiteName = 'legacy' | 'hard' | 'diag' | 'all';

export function resolveDelegationSuite(name: string): readonly Delegation[] {
  switch (name) {
    case 'legacy':
      return delegationSuite;
    case 'hard':
      return hardDelegationSuite;
    case 'diag':
      return diagnosticDelegationSuite;
    case 'all':
      return allDelegationSuite;
    default:
      throw new Error(`--suite must be one of legacy, hard, diag, all (got: ${name})`);
  }
}
