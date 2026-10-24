import { useEffect, useState } from 'react';
import type { ConversationMetadata } from '@wivyn/accord';
import { bridge } from '@/lib/bridge';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { ContextUsage, ModelMenu, ProjectChip } from './ComposerTools';
import type { Engine } from '@/app-shell/EngineStatus';
import { useTranscriptState } from '@/transcript/use-transcript';
import { Button } from '@/components/ui/button';
import { PromptInput, PromptInputFooter, PromptInputSubmit, PromptInputTextarea, type PromptInputMode } from '@/components/ui/prompt-input';
import { cn } from '@/lib/utils';
import { isLocked, MAX_MESSAGE, type NotSent, type SendPhase } from './send-controller';
import { composer, useComposer } from './use-composer';

const CHECK_AGAIN_MS = 2000;

const notSent: Record<NotSent, string> = {
  agent_not_configured: '模型还没配置，消息没有发送。草稿已保留。',
  conversation_archived: '对话已归档，消息没有发送。草稿已保留。',
  journal_full: '本机未确认的消息太多（64 条），这条没有发送。先处理其他对话里正在确认的消息。',
  other: '消息没有发送，草稿已保留。',
};

function notice(phase: SendPhase, engine: Engine, archived: boolean) {
  if (phase.kind === 'checking') return { tone: 'waiting', text: '没收到 Heartwood 的回复，正在确认这条消息是否已保存。' };
  if (phase.kind === 'unresolved') return { tone: 'waiting', text: '还不能确认 Heartwood 是否收到这条消息。草稿和原请求已保留，重试会原样再发一次。' };
  if (phase.kind === 'not_sent') return { tone: 'destructive', text: notSent[phase.reason] };
  if (archived) return { tone: 'muted', text: '对话已归档，恢复后才能发送。' };
  if (engine === 'offline' || engine === 'connecting') return { tone: 'muted', text: 'Heartwood 未连接，暂时不能发送。' };
  if (engine === 'no_model') return { tone: 'muted', text: '配置模型后才能发送。' };
  return null;
}

/** The docked input of a conversation. Its draft and send survive switching conversations. */
export function Composer({ conversationId, engine, archived, project }: { conversationId: string; engine: Engine; archived: boolean; project?: ConversationMetadata['project'] }) {
  const { draft, phase, turn, quiet, stopping } = useComposer(conversationId);
  const transcript = useTranscriptState(conversationId);
  const [controls, reloadControls, replaceControls] = useBridgeRead(wivyn => wivyn.composer.get(conversationId), { deps: [conversationId], everyMs: 2000 });
  const [changing, setChanging] = useState(false);
  const [controlError, setControlError] = useState('');
  async function changeModel(modelId: string) {
    setChanging(true); setControlError('');
    try { replaceControls(await bridge().composer.model(conversationId, modelId)); }
    catch { setControlError('模型切换未确认，请刷新后核对。'); reloadControls(); }
    finally { setChanging(false); }
  }
  async function chooseProject() {
    setChanging(true); setControlError('');
    try { await bridge().chooseConversationProject?.(conversationId); }
    catch { setControlError('项目目录未能更改，请重试。'); }
    finally { setChanging(false); }
  }

  useEffect(() => { void composer.restore(conversationId); }, [conversationId]);
  // A lost reply is decided only by a fresh snapshot; keep reading until one arrives.
  useEffect(() => {
    if (phase.kind !== 'checking') return;
    const timer = setTimeout(() => void composer.check(conversationId), CHECK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [conversationId, phase]);
  // Same for a stop whose reply was lost: keep reading until the request reads back terminal.
  useEffect(() => {
    if (!stopping?.verify) return;
    const timer = setTimeout(() => void composer.checkStop(conversationId), CHECK_AGAIN_MS);
    return () => clearTimeout(timer);
  }, [conversationId, stopping]);

  const locked = isLocked(phase);
  const readOnly = archived || engine === 'offline' || engine === 'connecting';
  const tooLong = draft.trim().length > MAX_MESSAGE;
  const canSend = !changing && !locked && !readOnly && engine === 'ready' && !!draft.trim() && !tooLong;
  const message = notice(phase, engine, archived);

  // A turn is outstanding when the snapshot still has a pending turn, the activity stream
  // shows live work, or a just-admitted send has not been observed terminal yet.
  const pending = transcript.read.status === 'ready'
    ? [...transcript.read.value.snapshot.turns].reverse().find(turn => turn.status === 'pending') ?? null
    : null;
  const live = ['queued', 'running', 'tools', 'retrying'].includes(transcript.activity?.projection?.status ?? 'idle');
  const observed = transcript.read.status === 'ready' && turn
    ? transcript.read.value.snapshot.turns.find(saved => saved.requestId === turn.requestId)
    : undefined;
  const turnActive = turn !== undefined && (observed === undefined || observed.status === 'pending');
  const active = !quiet && (pending !== null || live || turnActive);
  const stopRequestId = pending?.requestId ?? turn?.requestId ?? null;
  const mode: PromptInputMode = stopping ? 'stopping' : active ? 'stop' : phase.kind === 'sending' || phase.kind === 'checking' ? 'busy' : 'send';

  return (
    <div className="mx-auto w-full max-w-[808px] shrink-0 px-6 pb-5">
      {message && (
        <div role="status" className={cn('mb-2 flex items-center gap-3 px-1 text-xs', message.tone === 'destructive' ? 'text-destructive' : message.tone === 'waiting' ? 'text-waiting' : 'text-subtle-foreground')}>
          <p className="min-w-0 flex-1">{message.text}</p>
          {phase.kind === 'unresolved' && engine === 'ready' && (
            <Button size="xs" variant="outline" onClick={() => void composer.retry(conversationId)}>原样重试</Button>
          )}
        </div>
      )}
      {controlError && <p role="alert" className="mb-2 px-1 text-xs text-destructive">{controlError}</p>}
      <PromptInput onSubmit={() => void composer.send(conversationId)} aria-label="发送消息">
        <PromptInputTextarea
          aria-label="消息"
          placeholder="给 Wivyn 发消息"
          value={draft}
          readOnly={locked}
          disabled={readOnly && !locked}
          onChange={event => composer.setDraft(conversationId, event.currentTarget.value)}
        />
        <PromptInputFooter>
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <ProjectChip cwd={project?.cwd ?? null} onPick={() => void chooseProject()} disabled={readOnly || changing || locked || active || !bridge().chooseConversationProject} />
            <ModelMenu models={controls.status === 'ready' ? controls.value.models : []} current={controls.status === 'ready' ? controls.value.current ?? '未配置模型' : controls.status === 'failed' ? '模型读取失败' : '读取模型…'} onChange={modelId => void changeModel(modelId)} disabled={readOnly || changing || locked || active} />
            <div className="ml-auto">
              {controls.status === 'ready' && controls.value.context && <ContextUsage used={controls.value.context.tokens} limit={controls.value.context.limit} context={controls.value.context} />}
            </div>
            {tooLong && <span className="text-xs tabular-nums text-destructive">{draft.trim().length} / {MAX_MESSAGE}</span>}
          </div>
          <PromptInputSubmit
            mode={mode}
            disabled={!canSend}
            onStop={stopRequestId === null ? undefined : () => void composer.stop(conversationId, stopRequestId)}
          />
        </PromptInputFooter>
      </PromptInput>
    </div>
  );
}
