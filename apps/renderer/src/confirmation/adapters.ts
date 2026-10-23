// Engine records → the one confirmation shape. Pure functions: the card never sees raw records,
// and each answer is built from the record itself, so a retry carries the same identity.
import type { ActionDecision, ActionResult, DesktopBridge, ExecutionBudget, ReviewedTaskAdmission, Routine, RoutineProposalView, RunNowInput } from '@wivyn/contracts';
import { scheduleText } from '../routines/describe';
import type { Answer } from './answer-guard';
import type { ConfirmationModel, ConfirmationStatus, Effect } from './model';

const lineCount = (text: string) => (text === '' ? 0 : text.replace(/\n$/, '').split('\n').length);

const budgetEffect = (budget: ExecutionBudget): Effect => ({
  sign: '+',
  text: `额度：最多 ${budget.modelRequests} 次模型请求 · ${budget.toolCalls} 次工具调用 · ${Math.ceil(budget.durationMs / 60_000)} 分钟`,
});

const actionStatus = ({ status, reason }: ActionResult): ConfirmationStatus => {
  if (status === 'proposed') return 'pending';
  if (status === 'applied') return 'done';
  if (status === 'stale') return reason === 'expired' ? 'expired' : 'stale';
  return status;
};

/** A file Action. Replacing overwrites existing content, so it is irreversible and needs a hold. */
export function fromActionResult(result: ActionResult): ConfirmationModel {
  const { proposal } = result;
  const replace = proposal.operation === 'replace_text';
  const after = lineCount(proposal.preview.after);
  return {
    source: '文件 Action',
    title: replace ? '替换文件内容' : '新建文件',
    summary: proposal.path,
    effects: replace
      ? [{ sign: '~', text: proposal.path }, { sign: '−', text: `移除原有 ${lineCount(proposal.preview.before ?? '')} 行` }, { sign: '+', text: `写入 ${after} 行` }]
      : [{ sign: '+', text: proposal.path }, { sign: '+', text: `写入 ${after} 行` }],
    terms: ['只按这份预览写入；批准前文件有变化则不会执行。'],
    expiresAt: proposal.expiresAt,
    irreversible: replace,
    approveLabel: replace ? '长按批准替换' : '批准',
    denyLabel: '拒绝',
    status: actionStatus(result),
  };
}

/** The exact decision for this proposal: same proposal, same digest, every time. */
export const actionDecision = ({ proposal }: ActionResult, answer: Answer): ActionDecision => ({
  schemaVersion: 1, proposalId: proposal.proposalId, conversationId: proposal.conversationId,
  proposalDigest: proposal.proposalDigest, decision: answer,
});

/** Run a Routine once now, outside its schedule. Denying only closes the card. */
export function fromRunNow(input: RunNowInput, routine: Routine, status: ConfirmationStatus = 'pending'): ConfirmationModel {
  return {
    source: 'Routine',
    title: `立即运行「${routine.title}」`,
    summary: '现在额外运行一次，原有计划不变。',
    effects: [
      { sign: '+', text: '新建一次运行，并为它开始一个任务' },
      ...routine.capabilities.map(c => ({ sign: '+' as const, text: `可使用 ${c.label}` })),
      budgetEffect(routine.budget),
    ],
    terms: [`按第 ${input.expectedRevision} 版计划运行；计划已被修改则不会运行。`, '已预约不等于任务成功，结果见收件箱。'],
    expiresAt: null,
    irreversible: false,
    approveLabel: '立即运行',
    denyLabel: '取消',
    status,
  };
}

/** Start a background task from a frozen, reviewed admission. Denying only closes the card. */
export function fromTaskAdmission(input: ReviewedTaskAdmission, status: ConfirmationStatus = 'pending'): ConfirmationModel {
  return {
    source: '任务',
    title: input.retryOf ? '再试一次后台任务' : '开始后台任务',
    summary: input.content,
    effects: [
      { sign: '+', text: '新建一个后台任务' },
      ...input.capabilities.map(c => ({ sign: '+' as const, text: `可使用 ${c.label}` })),
      budgetEffect(input.budget),
    ],
    terms: ['按上面的指令原样提交，提交后可以在收件箱取消。'],
    expiresAt: null,
    irreversible: false,
    approveLabel: '开始任务',
    denyLabel: '取消',
    status,
  };
}

type RoutineDecision = Parameters<DesktopBridge['proactive']['confirm']>[0];

const proposalStatus: Record<RoutineProposalView['state'], ConfirmationStatus> = {
  pending: 'pending', confirmed: 'done', superseded: 'stale', expired: 'expired',
};

/**
 * A Routine the Agent proposed. The Engine has no rejection for proposals: one that is not
 * confirmed simply expires, so the deny answer only sets it aside and starts nothing.
 */
export function fromRoutineProposal({ proposal, state }: RoutineProposalView, origin?: string): ConfirmationModel {
  const revising = proposal.expectedRevision > 0;
  return {
    source: 'Routine 提案',
    title: `${revising ? '修改' : '新建'} Routine「${proposal.title}」`,
    summary: proposal.content,
    effects: [
      ...(revising ? [{ sign: '~' as const, text: `替换第 ${proposal.expectedRevision} 版计划` }] : []),
      { sign: '+', text: `按时运行：${scheduleText(proposal.schedule, 'always')}` },
      ...proposal.capabilities.map(c => ({ sign: '+' as const, text: `可使用 ${c.label}` })),
      budgetEffect(proposal.budget),
    ],
    terms: [
      ...(origin ? [`来自对话「${origin}」。`] : []),
      '每次运行新建一个后台任务，结果送到收件箱。',
      '电脑睡眠或 Wivyn 退出时不运行；超过 1 小时没赶上的一次记为错过，不补跑。',
    ],
    expiresAt: Date.parse(proposal.expiresAt),
    irreversible: false,
    approveLabel: revising ? '确认修改' : '确认 Routine',
    denyLabel: '忽略',
    status: proposalStatus[state],
  };
}

/** The exact confirmation: same proposal, digest and revision, so a retry converges on one Routine. */
export const routineDecision = ({ proposal }: RoutineProposalView): RoutineDecision => ({
  proposalId: proposal.proposalId, digest: proposal.digest, expectedRevision: proposal.expectedRevision,
});
