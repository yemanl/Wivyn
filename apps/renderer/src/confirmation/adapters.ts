// Engine records → the one confirmation shape. Pure functions: the card never sees raw records,
// and each answer is built from the record itself, so a retry carries the same identity.
import type { ActionDecision, ActionResult, ExecutionBudget, ReviewedTaskAdmission, Routine, RunNowInput } from '@wivyn/contracts';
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
