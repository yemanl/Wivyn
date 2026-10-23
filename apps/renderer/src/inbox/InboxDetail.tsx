import type { InboxItem } from '@wivyn/contracts';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { ConfirmationCard } from '@/confirmation/ConfirmationCard';
import { fromRoutineProposal } from '@/confirmation/adapters';
import { budgetText, scheduleText } from '@/routines/describe';
import { confirmProposal } from '@/routines/use-routines';
import type { ItemView } from './describe';

export type DetailActions = {
  /** Absent when the originating conversation is not in the list. */
  openConversation?: (() => void) | undefined;
  showRoutine: (routineId: string) => void;
  showTask: (taskId: string) => void;
  /** Sets a proposal aside: it is marked read and hidden, and expires on its own. */
  setAside: () => Promise<void>;
  confirmed: () => void;
  retry: () => void;
};

type Props = { item: InboxItem; view: ItemView | undefined; origin: string | null; writable: boolean; actions: DetailActions };

/** The open row's detail. Model and tool text is shown as selectable plain text, never as markup. */
export function InboxDetail({ item, view, origin, writable, actions }: Props) {
  if (!view) return <p className="text-xs text-subtle-foreground" role="status">正在读取…</p>;
  const { detail } = view;
  const open = actions.openConversation && <Button variant="outline" size="sm" onClick={actions.openConversation}>打开对话</Button>;
  const task = item.taskId && <Button variant="outline" size="sm" onClick={() => actions.showTask(item.taskId!)}>查看任务</Button>;

  switch (detail.kind) {
    case 'result': {
      const { result } = detail;
      return (
        <Body
          meta={[origin && `来自「${origin}」`, !result.sourcesKnown ? '来源未记录' : result.sources.length > 0 && `${result.sources.length} 个来源`]}
          footer={<>{task}{open}</>}
        >
          <div className="max-h-80 overflow-y-auto text-sm leading-relaxed break-words whitespace-pre-wrap select-text">{result.answer || '（结果为空）'}</div>
        </Body>
      );
    }
    case 'attention': {
      const { task, execution } = detail.task;
      return (
        <Body
          meta={[origin && `来自「${origin}」`, execution && `已用 ${execution.modelRequests}/${execution.limit.modelRequests} 次模型请求 · ${execution.toolCalls}/${execution.limit.toolCalls} 次工具调用`]}
          footer={<><Button variant="outline" size="sm" onClick={() => actions.showTask(detail.task.task.taskId)}>处理任务</Button>{open}</>}
        >
          {/* The title is the first line; show the instruction only when there is more of it. */}
          {task.content.trim() !== view.title && <Quote>{task.content}</Quote>}
        </Body>
      );
    }
    case 'routine_proposal':
      return (
        <ConfirmationCard
          key={detail.view.proposal.proposalId}
          model={fromRoutineProposal(detail.view, origin ?? undefined)}
          onAnswer={async answer => {
            if (!writable) throw new Error('runtime_unavailable');
            if (answer === 'deny') return actions.setAside();
            try { await confirmProposal(detail.view); actions.confirmed(); }
            // Re-read either way: an expired or superseded proposal then shows its saved state.
            finally { actions.retry(); }
          }}
        />
      );
    case 'routine': {
      const { routine } = detail;
      return (
        <Body
          meta={[scheduleText(routine.schedule, 'always'), budgetText(routine)]}
          footer={<Button variant="outline" size="sm" onClick={() => actions.showRoutine(routine.routineId)}>在 Routines 中查看</Button>}
        >
          <Quote>{routine.content}</Quote>
        </Body>
      );
    }
    case 'action_approval':
      return <Body meta={[origin && `来自「${origin}」`]} footer={open}><p className="text-sm">Wivyn 想改动一个文件。批准只能在原对话里看完预览后进行。</p></Body>;
    case 'unavailable':
      return (
        <Body meta={[]} footer={<Button variant="outline" size="sm" onClick={actions.retry}>重试</Button>}>
          <p className="text-sm text-subtle-foreground">暂时读不到这条{item.target.kind === 'result' ? '结果' : '动态'}的详情。</p>
        </Body>
      );
  }
}

function Body({ meta, footer, children }: { meta: (string | false | null | undefined)[]; footer?: ReactNode; children: ReactNode }) {
  const parts = meta.filter(Boolean);
  return (
    <div className="flex flex-col gap-3">
      {parts.length > 0 && <p className="text-xs text-subtle-foreground">{parts.join(' · ')}</p>}
      {children}
      {footer && <div className="flex gap-2">{footer}</div>}
    </div>
  );
}

/** An instruction the owner (or the Agent) wrote, kept short until scrolled. */
export function Quote({ children }: { children: string }) {
  return <p className="max-h-32 overflow-y-auto rounded-md bg-background px-3 py-2 text-sm text-muted-foreground break-words whitespace-pre-wrap select-text">{children}</p>;
}
