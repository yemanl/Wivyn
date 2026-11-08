import { useContext, useEffect, useRef, useState } from 'react';
import { Undo2Icon } from 'lucide-react';
import { toast } from 'sonner';
import type { RewindPlan } from '@wivyn/accord';
import { useWorkspace } from '@/app-shell/workspace';
import { Checkbox } from '@/components/ui/checkbox';
import { Confirmation, ConfirmationAction, ConfirmationActions, ConfirmationDescription, ConfirmationTitle } from '@/components/ui/confirmation';
import { LinkBase } from '@/markdown/links';
import { MessageActionButton } from '@/transcript/MessageActions';
import type { MessageActionProps } from '../types';
import { useRewindAsked } from './asked';
import { outcomeOf, scopeOf, shownPath } from './plan';
import { rewindClient } from './client';

const NOTICES: Record<string, string> = {
  conversation_busy: 'Wivyn 还在回答。等这一轮结束或停止它，再回到这里。',
  unknown_request: '这条消息还没有开始处理，回不到它之前。',
};
const noticeOf = (error: unknown) => NOTICES[error instanceof Error ? error.message : ''] ?? '没能回退，可以再试一次。';

/**
 * 回到这里之前, on each of the owner's settled messages. It opens a card with what going back would do, read from the
 * rewind Vine's preview: the files put back or deleted, those it cannot put back, and whether some changes were never
 * seen. The owner chooses the files, a new conversation from here, or both. The original conversation stays.
 */
export function RewindAction({ conversationId, requestId, turn, writable }: MessageActionProps) {
  const cwd = useContext(LinkBase);
  const { openConversation } = useWorkspace();
  const [open, setOpen] = useState(false);
  const [plan, setPlan] = useState<RewindPlan | null>(null);
  const [notice, setNotice] = useState<string>();
  const [files, setFiles] = useState(true);
  const [conversation, setConversation] = useState(true);
  const [working, setWorking] = useState(false);
  const card = useRef<HTMLDivElement>(null);
  const asked = useRewindAsked(state => state.asked);
  const settled = turn !== null && turn !== 'pending';
  // `/rewind` opens this card when this is the message it asked for.
  useEffect(() => {
    if (asked?.requestId !== requestId || !settled) return;
    void show();
    requestAnimationFrame(() => card.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));
  }, [asked]);
  if (!settled) return null;

  async function show() {
    setOpen(true);
    setPlan(null);
    setNotice(undefined);
    try {
      const value = await rewindClient.preview({ conversationId, requestId });
      setPlan(value);
      setFiles(value.files.length > 0);
    } catch (error) { setNotice(noticeOf(error)); }
  }

  async function rewind() {
    setWorking(true);
    setNotice(undefined);
    try {
      const result = await rewindClient.rewind({ conversationId, requestId, files: files && (plan?.files.length ?? 0) > 0, conversation });
      setOpen(false);
      toast.success(outcomeOf(result));
      if (result.failed.length) toast.warning(`有 ${result.failed.length} 个文件没能恢复：${result.failed.map(path => shownPath(path, cwd)).join('、')}`);
      if (result.conversationId) openConversation(result.conversationId);
    } catch (error) { setNotice(noticeOf(error)); } finally { setWorking(false); }
  }

  const restorable = plan?.files.length ?? 0;
  const chosen = conversation || (files && restorable > 0);
  return (
    <>
      <MessageActionButton data-state={open ? 'open' : 'closed'} disabled={!writable} onClick={() => void (open ? setOpen(false) : show())}>
        <Undo2Icon aria-hidden="true" />回到这里之前
      </MessageActionButton>
      {open && (
        <Confirmation ref={card} open className="basis-full text-left" aria-label="回到这条消息之前">
          <ConfirmationTitle>回到这条消息之前</ConfirmationTitle>
          <ConfirmationDescription>{plan ? `${scopeOf(plan)}原来的对话会保留。` : notice ? null : '正在查看会恢复什么…'}</ConfirmationDescription>
          {plan && plan.files.length > 0 && (
            <ul aria-label="会恢复的文件" className="max-h-40 overflow-y-auto rounded-xl border border-line-soft bg-well px-3 py-1.5 font-mono text-xs leading-6">
              {plan.files.map(file => (
                <li key={file.path} className="flex min-w-0 gap-2">
                  <span className={file.action === 'delete' ? 'shrink-0 text-destructive' : 'shrink-0 text-success'}>{file.action === 'delete' ? '删除' : '恢复'}</span>
                  <span className="min-w-0 truncate text-foreground">{shownPath(file.path, cwd)}</span>
                </li>
              ))}
            </ul>
          )}
          {plan && plan.files.length === 0 && <p className="text-sm text-muted-foreground">没有文件需要恢复。</p>}
          {plan && plan.missed.length > 0 && <p className="text-xs text-waiting">这些文件改过，但没有记下改之前的内容，不会恢复：{plan.missed.map(path => shownPath(path, cwd)).join('、')}</p>}
          {plan?.incomplete && <p className="text-xs text-waiting">有些改动没有被看到，比如被 Git 忽略的文件、在 Git 项目之外用 shell 写的文件，它们不会恢复。</p>}
          {plan && (
            <div className="flex flex-col gap-2 text-sm">
              <label className="flex items-center gap-2">
                <Checkbox checked={files && restorable > 0} disabled={restorable === 0} onCheckedChange={value => setFiles(value === true)} />
                恢复文件{restorable > 0 && `（${restorable} 个）`}
              </label>
              <label className="flex items-center gap-2">
                <Checkbox checked={conversation} onCheckedChange={value => setConversation(value === true)} />
                从这条消息之前开一个新对话
              </label>
            </div>
          )}
          {notice && <p role="status" className="text-xs text-destructive">{notice}</p>}
          <ConfirmationActions>
            <ConfirmationAction variant="ghost" onClick={() => setOpen(false)}>取消</ConfirmationAction>
            <ConfirmationAction disabled={!plan || !chosen || working || !writable} onClick={() => void rewind()}>{working ? '正在回退…' : '回退'}</ConfirmationAction>
          </ConfirmationActions>
        </Confirmation>
      )}
    </>
  );
}
