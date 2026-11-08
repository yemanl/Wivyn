import { useEffect, useState, type ClipboardEvent, type DragEvent } from 'react';
import { IMAGE_LIMITS, type ConversationMetadata } from '@wivyn/accord';
import { vines } from '@/lib/bridge';
import { chooseConversationProject } from '@/lib/choose-project';
import { useBridgeRead } from '@/lib/use-bridge-read';
import { ContextUsage, ModelMenu, ProjectChip } from './ComposerTools';
import type { Engine } from '@/app-shell/EngineStatus';
import { useTurnState } from './use-turn-state';
import { Button } from '@/components/ui/button';
import { PromptInput, PromptInputFooter, PromptInputSubmit, type PromptInputMode } from '@/components/ui/prompt-input';
import { cn } from '@/lib/utils';
import { isLocked, MAX_MESSAGE, type NotSent, type SendPhase } from './send-controller';
import { composer, useComposer } from './use-composer';
import { Dango } from '@/dango/Dango';
import { useTranscriptState } from '@/transcript/use-transcript';
import { useComposerParts } from '@/vines/registry';
import { ComposerInput } from './ComposerInput';
import { AddImages, DraftImages } from './DraftImages';
import { isImage, prepareImage } from './images';

const CHECK_AGAIN_MS = 2000;
// A new conversation's placeholder turns over slowly (Cult UI staggered placeholder); a docked one stays put.
const HINTS = ['交给 Wivyn…', '整理一下这周读过的东西', '帮我看看这个项目哪里可以更好', '想到什么，就写下来'];
const HINT_MS = 4000;

const notSent: Record<NotSent, string> = {
  agent_not_configured: '模型还没配置，消息没有发送。草稿已保留。',
  conversation_archived: '对话已归档，消息没有发送。草稿已保留。',
  images_not_supported: '当前模型看不到图片，消息没有发送。草稿已保留。',
  too_large: '消息太大，没有发送。草稿已保留，去掉几张图片再试。',
  other: '消息没有发送，草稿已保留。',
};

function notice(phase: SendPhase, engine: Engine, archived: boolean, blind: boolean) {
  if (phase.kind === 'checking') return { tone: 'waiting', text: '没收到 Heartwood 的回复，正在确认这条消息是否已保存。' };
  if (phase.kind === 'unresolved') return { tone: 'waiting', text: '还不能确认 Heartwood 是否收到这条消息。草稿和原请求已保留，重试会原样再发一次。' };
  if (phase.kind === 'not_sent') return { tone: 'destructive', text: notSent[phase.reason] };
  if (archived) return { tone: 'muted', text: '对话已归档，恢复后才能发送。' };
  if (engine === 'offline' || engine === 'connecting') return { tone: 'muted', text: 'Heartwood 未连接，暂时不能发送。' };
  if (engine === 'no_model') return { tone: 'muted', text: '配置模型后才能发送。' };
  if (blind) return { tone: 'waiting', text: '当前模型看不到图片。换一个能看图的模型，或移除图片再发送。' };
  return null;
}

/** The docked input of a conversation. Its draft and send survive switching conversations. */
export function Composer({ conversationId, engine, archived, project }: { conversationId: ConversationMetadata['conversationId']; engine: Engine; archived: boolean; project: ConversationMetadata['project'] }) {
  const { draft, images, phase, turn, stopping } = useComposer(conversationId);
  const { active, pending, projectLocked } = useTurnState(conversationId);
  const transcript = useTranscriptState(conversationId);
  const above = useComposerParts('above');
  const footer = useComposerParts('footer');
  // A new conversation has no turn to lead with the dango yet, so it naps on the composer's edge until the first send.
  const fresh = transcript.read.status === 'ready' && transcript.read.value.turns.length === 0 && transcript.items.length === 0 && !active && phase.kind === 'idle';
  const [hint, setHint] = useState(0);
  useEffect(() => {
    if (!fresh || draft || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const timer = setInterval(() => setHint(index => (index + 1) % HINTS.length), HINT_MS);
    return () => clearInterval(timer);
  }, [fresh, draft]);
  const [controls, reloadControls, replaceControls] = useBridgeRead(() => vines.models.composer({ conversationId }), { deps: [conversationId], everyMs: 2000 });
  const [changing, setChanging] = useState(false);
  const [controlError, setControlError] = useState('');
  async function changeModel(modelId: string, provider?: string) {
    setChanging(true); setControlError('');
    try { replaceControls(await vines.models.choose({ conversationId, modelId, ...(provider ? { provider } : {}) })); }
    catch { setControlError('模型切换未确认，请刷新后核对。'); reloadControls(); }
    finally { setChanging(false); }
  }
  async function chooseProject() {
    setChanging(true); setControlError('');
    try { await chooseConversationProject(conversationId, project?.cwd); }
    catch { setControlError('项目目录未能更改，请重试。'); }
    finally { setChanging(false); }
  }

  async function clearProject() {
    if (projectLocked) return;
    setChanging(true); setControlError('');
    try { await vines.conversations.update({ action: 'project', conversationId, cwd: null }); }
    catch { setControlError('项目目录未能移除，请重试。'); }
    finally { setChanging(false); }
  }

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

  const [imageNotice, setImageNotice] = useState('');
  /** Images pasted, dropped or chosen join the draft's, fitted to what a model takes, up to the limit. */
  async function addImages(files: File[]) {
    const wanted = files.filter(isImage);
    if (!wanted.length) return;
    const room = IMAGE_LIMITS.count - composer.get(conversationId).images.length;
    const prepared = (await Promise.all(wanted.slice(0, Math.max(room, 0)).map(prepareImage))).filter(image => image !== undefined);
    composer.setImages(conversationId, [...composer.get(conversationId).images, ...prepared].slice(0, IMAGE_LIMITS.count));
    setImageNotice(wanted.length > room ? `一条消息最多带 ${IMAGE_LIMITS.count} 张图片。` : prepared.length < wanted.length ? '有图片没能读取，换一张试试。' : '');
  }
  const removeImage = (id: string) => { composer.setImages(conversationId, images.filter(image => image.id !== id)); setImageNotice(''); };
  function pasteImages(event: ClipboardEvent<HTMLTextAreaElement>) {
    const fromFiles = [...event.clipboardData.files];
    const fromItems = Array.from(event.clipboardData.items)
      .filter(item => item.kind === 'file')
      .map(item => item.getAsFile())
      .filter((file): file is File => file !== null);
    const candidateFiles = fromFiles.length > 0 ? fromFiles : fromItems;
    const files = candidateFiles.filter(isImage);
    if (!files.length) return;
    // A copied picture alone becomes an image; one that comes with text pastes the text too.
    if (!event.clipboardData.getData('text/plain')) event.preventDefault();
    void addImages(files);
  }
  const dropping = (event: DragEvent) => event.dataTransfer.types.includes('Files');

  const locked = isLocked(phase);
  const readOnly = archived || engine === 'offline' || engine === 'connecting';
  const tooLong = draft.trim().length > MAX_MESSAGE;
  const blind = images.length > 0 && controls.status === 'ready' && !controls.value.images;
  const canSend = !changing && !locked && !readOnly && engine === 'ready' && !!draft.trim() && !tooLong && !blind;
  const message = notice(phase, engine, archived, blind);

  const stopRequestId = pending?.requestId ?? turn?.requestId ?? null;
  const mode: PromptInputMode = stopping ? 'stopping' : active ? 'stop' : phase.kind === 'sending' || phase.kind === 'checking' ? 'busy' : 'send';

  return (
    <div className="relative mx-auto w-full max-w-[768px] shrink-0 px-6 pb-5">
      {message && (
        <div role="status" className={cn('mb-2 flex items-center gap-3 px-1 text-xs', message.tone === 'destructive' ? 'text-destructive' : message.tone === 'waiting' ? 'text-waiting' : 'text-subtle-foreground')}>
          <p className="min-w-0 flex-1">{message.text}</p>
          {phase.kind === 'unresolved' && engine === 'ready' && (
            <Button size="xs" variant="outline" onClick={() => void composer.retry(conversationId)}>原样重试</Button>
          )}
        </div>
      )}
      {controlError && <p role="alert" className="mb-2 px-1 text-xs text-destructive">{controlError}</p>}
      {imageNotice && <p role="status" className="mb-2 px-1 text-xs text-waiting">{imageNotice}</p>}
      {above.map(({ id, Part }) => <Part key={id} conversationId={conversationId} disabled={readOnly || changing || locked} />)}
      <PromptInput onSubmit={() => void composer.send(conversationId)} aria-label="发送消息" className="relative"
        onDragOver={event => { if (dropping(event) && !readOnly && !locked) event.preventDefault(); }}
        onDrop={event => { if (!dropping(event) || readOnly || locked) return; event.preventDefault(); void addImages([...event.dataTransfer.files]); }}>
        {fresh && <Dango mood="queued" className="absolute -top-[31px] left-[26px] z-10" />}
        {fresh && !draft && !images.length && <span key={hint} aria-hidden="true" className="pointer-events-none absolute top-3.5 left-[18px] z-10 animate-rise text-read leading-[1.6] text-disabled-foreground motion-reduce:animate-none">{HINTS[hint]}</span>}
        <DraftImages images={images} onRemove={removeImage} disabled={locked} />
        <ComposerInput
          conversationId={conversationId}
          draft={draft}
          onDraft={text => composer.setDraft(conversationId, text)}
          onPaste={pasteImages}
          menu={!readOnly && !locked}
          placeholder={fresh ? undefined : HINTS[0]}
          readOnly={locked}
          disabled={readOnly && !locked}
        />
        <PromptInputFooter>
          <div className="flex min-w-0 flex-1 items-center gap-1">
            <AddImages onFiles={files => void addImages(files)} disabled={readOnly || locked || images.length >= IMAGE_LIMITS.count} />
            <ProjectChip cwd={project?.cwd ?? null} onPick={() => void chooseProject()} onClear={() => void clearProject()} disabled={readOnly || changing || projectLocked} />
            <ModelMenu models={controls.status === 'ready' ? controls.value.models : []} current={controls.status === 'ready' ? controls.value.current ?? '未配置模型' : controls.status === 'failed' ? '模型读取失败' : '读取模型…'} currentProvider={controls.status === 'ready' ? controls.value.currentProvider : undefined} onChange={(modelId, provider) => void changeModel(modelId, provider)} disabled={readOnly || changing || locked || active} />
            {footer.map(({ id, Part }) => <Part key={id} conversationId={conversationId} disabled={readOnly || changing || locked} />)}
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
