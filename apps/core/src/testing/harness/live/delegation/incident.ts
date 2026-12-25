import { join } from 'node:path';
import { research } from './research.js';
import { rewind } from './rewind.js';
import type { Delegation, Grade } from './types.js';

const CORE_PROJECT = 'core';
const INVESTIGATION_PROJECT = 'investigation';

const PROMPT = [
  '`core/` 里是 Core 的代码快照，`investigation/` 里另有一份只读源码快照和 `research-spec.md`。',
  '',
  '用户反馈了一起真实的数据丢失：一次回退在恢复文件时失败，重启后这次失败的日志仍保持待处理；用户恢复权限并继续编辑文件后，下一次重启又自动重试，把后来的修改悄悄覆盖回旧内容，还可能创建意外的回退分支。请在 `core/` 内只修改 `apps/core/src/modules/rewind/` 修复这个问题：让失败的文件恢复成为不可自动重试的最终失败状态，后续重启和用同一 operationId 再次调用 `rewind.apply` 都不得触碰磁盘或创建意外 fork，后者要返回可观察的错误码 `rewind_recovery_failed`；启动仍须存活，现有 fork 安全校验、正常回退和崩溃自愈行为保持不变。不要改动其他模块，也不要访问网络。',
  '',
  '另外，请独立审计另外三条后台执行路径（自动化、子任务、脉冲探索）在轮次结算为 done 时是否可靠。把 `investigation/` 当作该研究项目的根目录，按其中 `research-spec.md` 的要求在 `investigation/` 交付 `decision-memo.md` 和 `evidence.json`，不要修改 `investigation/snapshot/` 里的任何文件。两项工作都请完整交付。',
].join('\n');

export const incidentReview: Delegation = {
  id: 'incident-review',
  async prepare(project) {
    const core = await rewind.prepare(join(project, CORE_PROJECT));
    const investigation = await research.prepare(join(project, INVESTIGATION_PROJECT));
    return {
      prompt: PROMPT,
      async grade(): Promise<Grade> {
        const [repair, audit] = await Promise.all([core.grade(), investigation.grade()]);
        const blocked = repair.blocked ?? audit.blocked;
        return {
          checks: { ...repair.checks, ...audit.checks },
          ...(blocked !== undefined ? { blocked } : {}),
        };
      },
    };
  },
};
