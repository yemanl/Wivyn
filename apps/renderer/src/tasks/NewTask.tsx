import { TASK_LIMITS, type ConversationMetadata, type ReviewedTaskAdmission } from '@wivyn/contracts';
import { useEffect, useId, useRef, type ReactNode } from 'react';
import { toast } from 'sonner';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Skeleton } from '@/components/ui/skeleton';
import { Textarea } from '@/components/ui/textarea';
import { ConfirmationCard } from '@/confirmation/ConfirmationCard';
import { fromTaskAdmission } from '@/confirmation/adapters';
import { useBridgeRead, type BridgeRead } from '@/lib/use-bridge-read';
import { budgetLimits, refusalText, toBudget } from './describe';
import { useTasksView, type TaskDraft } from './tasks-store';
import { confirmations, startTask } from './use-tasks';

type Props = {
  conversations: ConversationMetadata[];
  writable: boolean;
  started: (input: ReviewedTaskAdmission) => void;
};

function problemOf(draft: TaskDraft): string | null {
  const length = draft.content.trim().length;
  if (length < 1) return '写下要 Wivyn 在后台做的事。';
  if (length > TASK_LIMITS.content) return `指令最多 ${TASK_LIMITS.content} 个字。`;
  if (!draft.conversationId) return '选一个对话。';
  for (const [key, { min, max }] of Object.entries(budgetLimits)) {
    const value = draft[key as keyof typeof budgetLimits];
    if (!Number.isInteger(value) || value < min || value > max) return '额度超出了范围，请检查。';
  }
  return null;
}

/**
 * Starts a background task in two steps: the owner writes it, then confirms a frozen copy. What is
 * confirmed is exactly what is sent, and a resend after a lost reply sends that same copy again.
 */
export function NewTask({ conversations, writable, started }: Props) {
  const { draft, review, problem, set } = useTasksView();
  const [capabilities, reloadCapabilities] = useBridgeRead(wivyn => wivyn.proactive.capabilities());
  if (!draft) return null;

  if (review) {
    const title = conversations.find(c => c.conversationId === review.conversationId)?.title;
    const model = fromTaskAdmission(review);
    return (
      <div className="flex flex-col gap-2">
        <ConfirmationCard
          key={review.requestId}
          model={{ ...model, denyLabel: '返回修改', terms: [...(title ? [`在对话「${title}」下运行，结果送到收件箱。`] : []), ...model.terms] }}
          onAnswer={async answer => {
            if (answer === 'deny') { set({ review: null }); return; }
            if (!writable) throw new Error('runtime_unavailable');
            const outcome = await startTask(review);
            if (outcome.kind === 'refused') { set({ review: null, problem: refusalText(outcome.code) }); return; }
            set({ draft: null, review: null, problem: null });
            toast.success('任务已开始。做完后结果会送到收件箱。');
            started(review);
          }}
        />
        <Button variant="ghost" size="sm" className="self-end text-subtle-foreground" onClick={() => set({ draft: null, review: null, problem: null })}>
          收起
        </Button>
      </div>
    );
  }

  const change = (patch: Partial<TaskDraft>) => set({ draft: { ...draft, ...patch }, problem: null });
  const available = capabilities.status === 'ready' ? capabilities.value : [];

  const toReview = async () => {
    const found = problemOf(draft);
    if (found) { set({ problem: found }); return; }
    // Main keeps one unsettled confirmation per conversation; a second one would be refused.
    try {
      const retained = await confirmations().summaries();
      if (retained.some(entry => entry.conversationId === draft.conversationId)) {
        set({ problem: '这个对话还有一次开始任务的确认没有核对完。先在上方「待核对」里处理它。' });
        return;
      }
    } catch { set({ problem: '暂时无法检查，请稍后再试。' }); return; }
    const input: ReviewedTaskAdmission = {
      taskId: crypto.randomUUID(), conversationId: draft.conversationId, requestId: crypto.randomUUID(),
      content: draft.content.trim(), budget: toBudget(draft), retryOf: draft.retryOf,
      capabilities: available.filter(c => draft.capabilityIds.includes(c.id)),
    };
    set({ review: input, problem: null });
  };

  return (
    <DraftForm
      draft={draft}
      conversations={conversations.filter(c => !c.archived || c.conversationId === draft.conversationId)}
      capabilities={capabilities}
      reloadCapabilities={reloadCapabilities}
      problem={problem}
      writable={writable}
      change={change}
      submit={() => void toReview()}
      cancel={() => set({ draft: null, problem: null })}
    />
  );
}

type FormProps = {
  draft: TaskDraft;
  conversations: ConversationMetadata[];
  capabilities: BridgeRead<{ id: string; label: string }[]>;
  reloadCapabilities: () => void;
  problem: string | null;
  writable: boolean;
  change: (patch: Partial<TaskDraft>) => void;
  submit: () => void;
  cancel: () => void;
};

function DraftForm({ draft, conversations, capabilities, reloadCapabilities, problem, writable, change, submit, cancel }: FormProps) {
  const id = useId();
  const text = useRef<HTMLTextAreaElement>(null);
  const retrying = draft.retryOf !== null;
  useEffect(() => { if (!retrying) text.current?.focus(); }, [retrying]);

  return (
    <form
      aria-label={retrying ? '再试一次' : '新任务'}
      className="flex flex-col gap-4 rounded-xl border bg-card p-4"
      onSubmit={event => { event.preventDefault(); submit(); }}
    >
      <div className="flex flex-col gap-0.5">
        <h2 className="text-sm font-medium">{retrying ? '再试一次' : '新任务'}</h2>
        <p className="text-xs text-subtle-foreground">
          {retrying ? '用原来的指令新开一个任务，你可以重新选择能力和额度。不确定的步骤不会被重做。' : 'Wivyn 会在后台按这段指令工作，做完把结果送到收件箱。开始前会请你确认一次。'}
        </p>
      </div>

      <Field label="指令" htmlFor={`${id}-content`}>
        <Textarea
          ref={text} id={`${id}-content`} rows={3} value={draft.content} readOnly={retrying} maxLength={TASK_LIMITS.content}
          placeholder="比如：把这周保存的文章按主题整理成一份摘要，标出值得细读的几篇。"
          className="max-h-60 bg-background read-only:text-muted-foreground"
          onChange={event => change({ content: event.target.value })}
        />
        {retrying && <p className="text-xs text-subtle-foreground">指令沿用原任务，不能修改。</p>}
      </Field>

      <Field label="对话" htmlFor={`${id}-conversation`} hint="任务在这个对话下运行，可以读到它的上下文。">
        <Select value={draft.conversationId} disabled={retrying} onValueChange={value => change({ conversationId: value })}>
          <SelectTrigger id={`${id}-conversation`} size="sm" className="w-72 max-w-full bg-background"><SelectValue placeholder="选一个对话" /></SelectTrigger>
          <SelectContent>
            {conversations.map(c => <SelectItem key={c.conversationId} value={c.conversationId}>{c.title}</SelectItem>)}
          </SelectContent>
        </Select>
      </Field>

      <Field label="可以使用" hint="只授予勾选的能力；不勾选时，任务只能思考和回答。">
        {capabilities.status === 'loading' ? <Skeleton className="h-4 w-40" />
          : capabilities.status === 'failed' ? (
            <p className="text-xs text-subtle-foreground">暂时读不到可用能力。<Button type="button" variant="link" size="xs" className="h-auto px-0" onClick={reloadCapabilities}>重试</Button></p>
          ) : capabilities.value.length === 0 ? (
            <p className="text-xs text-subtle-foreground">现在没有可授予的能力。可以在设置里开启 Skill、MCP 或 Web。</p>
          ) : (
            <ul className="flex flex-col gap-1.5">
              {capabilities.value.map(c => (
                <li key={c.id} className="flex items-center gap-2">
                  <Checkbox id={`${id}-${c.id}`} checked={draft.capabilityIds.includes(c.id)}
                    onCheckedChange={checked => change({ capabilityIds: checked === true ? [...draft.capabilityIds, c.id] : draft.capabilityIds.filter(x => x !== c.id) })} />
                  <label htmlFor={`${id}-${c.id}`} className="text-sm">{c.label}</label>
                </li>
              ))}
            </ul>
          )}
      </Field>

      <Field label="额度" hint="用完任何一项，任务就会停下。">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-2 text-sm text-muted-foreground">
          最多
          <Amount label="模型请求次数" value={draft.modelRequests} limit={budgetLimits.modelRequests} onChange={modelRequests => change({ modelRequests })} />
          次模型请求 ·
          <Amount label="工具调用次数" value={draft.toolCalls} limit={budgetLimits.toolCalls} onChange={toolCalls => change({ toolCalls })} />
          次工具调用 ·
          <Amount label="运行时长（分钟）" value={draft.minutes} limit={budgetLimits.minutes} onChange={minutes => change({ minutes })} />
          分钟
        </div>
      </Field>

      {problem && <p role="alert" className="text-xs text-destructive">{problem}</p>}
      <div className="flex gap-2">
        <Button type="submit" size="sm" disabled={!writable}>检查并开始</Button>
        <Button type="button" variant="ghost" size="sm" onClick={cancel}>取消</Button>
      </div>
    </form>
  );
}

function Field({ label, htmlFor, hint, children }: { label: string; htmlFor?: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1.5">
      {htmlFor ? <label htmlFor={htmlFor} className="text-xs font-medium text-muted-foreground">{label}</label>
        : <span className="text-xs font-medium text-muted-foreground">{label}</span>}
      {children}
      {hint && <p className="text-xs text-subtle-foreground">{hint}</p>}
    </div>
  );
}

function Amount({ label, value, limit, onChange }: { label: string; value: number; limit: { min: number; max: number }; onChange: (value: number) => void }) {
  return (
    <Input
      type="number" inputMode="numeric" aria-label={label} min={limit.min} max={limit.max} step={1}
      value={Number.isNaN(value) ? '' : value}
      className="h-7 w-16 bg-background text-center tabular-nums"
      onChange={event => onChange(event.target.value === '' ? Number.NaN : Number(event.target.value))}
    />
  );
}
