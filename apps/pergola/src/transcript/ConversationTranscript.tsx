import { ImageIcon } from 'lucide-react';
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ui/conversation';
import { Message, MessageContent } from '@/components/ui/message';
import { Markdown } from '@/markdown/Markdown';
import { LinkBase } from '@/markdown/links';
import { Skeleton } from '@/components/ui/skeleton';
import { LiveActivity } from './LiveActivity';
import { ReasoningTrace } from '@/trace/ReasoningTrace';
import { ToolTrace } from '@/trace/ToolTrace';
import { TraceGroup } from '@/trace/TraceGroup';
import { diffLines, diffOf, pathOf } from '@/trace/describe';
import { Shimmer } from '@/trace/TraceRow';
import { Dango } from '@/dango/Dango';
import type { ActivityState } from './activity-state';
import { isLiveMood, moodOf, moodWords } from './mood';
import { TurnChanges } from './TurnChanges';
import { MessageActions } from './MessageActions';
import type { TranscriptItem } from '@wivyn/accord';
import { toolView } from '@/vines/registry';
import type { TurnStatus } from '@/vines/types';
import { Button } from '@/components/ui/button';
import { transcriptView, type ReadingPosition, type TranscriptGroup } from './model';
import { TranscriptReadingPosition } from './ReadingPosition';
import { loadEarlier, useTranscript } from './use-transcript';

/** The owner's message, how many images it showed, and what the Vines offer on it once it has started a turn. */
function OwnerMessage({ text, images, conversationId, requestId, turn, writable }: { text: string; images: number; conversationId: string; requestId: string | null; turn: TurnStatus; writable: boolean }) {
  return (
    <Message from="user">
      <span className="sr-only">你</span>
      <MessageContent>{text}</MessageContent>
      {images > 0 && <p className="flex items-center gap-1 text-xs text-subtle-foreground"><ImageIcon aria-hidden="true" className="size-3.5" />{images} 张图片</p>}
      {requestId && <MessageActions conversationId={conversationId} requestId={requestId} turn={turn} writable={writable} />}
    </Message>
  );
}

/**
 * Wivyn's words, saved or still generating. A live item and the saved item that replaces it share a seq, so React
 * keeps this element and only the streaming caret goes away: the text neither jumps nor shows twice.
 */
function WivynMessage({ text, live = false, note }: { text: string; live?: boolean; note?: string }) {
  return (
    <Message from="assistant">
      <MessageContent className="whitespace-normal">
        <Markdown text={text} streaming={live} />
      </MessageContent>
      {note && <p className="text-xs text-subtle-foreground">{note}</p>}
    </Message>
  );
}

/**
 * Messages, stopped partials, failures and tools a Vine shows on their own; reasoning and other tool calls are trace
 * rows. Live items render as each poll brings them, so an answer streams and a running command shows its output as it grows.
 */
function Item({ item, conversationId, turn, writable }: { item: TranscriptItem; conversationId: string; turn: TurnStatus; writable: boolean }) {
  if (item.type === 'reasoning') return <ReasoningTrace text={item.text} live={item.live} />;
  if (item.type === 'tool') {
    const Call = toolView(item.name)?.Call;
    return Call ? <Call item={item} conversationId={conversationId} turn={turn} writable={writable} /> : <ToolTrace item={item} />;
  }
  if (item.type === 'changes') return <TurnChanges item={item} />;
  if (item.type === 'message') return item.role === 'owner'
    ? <OwnerMessage text={item.text} images={item.images ?? 0} conversationId={conversationId} requestId={item.requestId} turn={turn} writable={writable} />
    : <WivynMessage text={item.text} live={item.live} />;
  if (item.type === 'partial') return <WivynMessage text={item.text} note="已停止" />;
  if (item.type === 'error') return <p className="text-xs text-destructive" role="status">回答失败。你的消息已保存。</p>;
  return null;
}

type ToolItem = Extract<TranscriptItem, { type: 'tool' }>;
const isTrace = (item: TranscriptItem) => item.type === 'reasoning' || (item.type === 'tool' && !toolView(item.name)?.Call);
// A tool keeps its call id from pending to done, so an open row stays open when the live item is replaced.
const keyOf = (item: TranscriptItem) => item.type === 'tool' ? item.callId : item.seq;

/** Consecutive trace rows sit together as one block of work; everything else keeps the message spacing. */
function runs(items: readonly TranscriptItem[]) {
  const result: { trace: boolean; items: TranscriptItem[] }[] = [];
  for (const item of items) {
    const last = result.at(-1);
    if (last && last.trace && isTrace(item)) last.items.push(item);
    else result.push({ trace: isTrace(item), items: [item] });
  }
  return result;
}

/** Within a block of work, two or more tool calls in a row fold into one card; reasoning stays a row of its own. */
function Work({ items }: { items: TranscriptItem[] }) {
  const parts: (TranscriptItem | ToolItem[])[] = [];
  for (const item of items) {
    const last = parts.at(-1);
    if (item.type === 'tool' && Array.isArray(last)) last.push(item);
    else parts.push(item.type === 'tool' ? [item] : item);
  }
  return (
    <div className="-mx-2.5 flex flex-col gap-1">
      {parts.map(part => !Array.isArray(part)
        ? part.type === 'reasoning' && <ReasoningTrace key={part.seq} text={part.text} live={part.live} />
        : part.length === 1 ? <ToolTrace key={part[0]!.callId} item={part[0]!} /> : <div key={part[0]!.callId} className="mx-2.5"><TraceGroup tools={part} /></div>)}
    </div>
  );
}

/** One quiet line once a turn with tool work is answered: how much was done, in counts the transcript holds. */
function TurnSummary({ items }: { items: TranscriptItem[] }) {
  const tools = items.filter((item): item is ToolItem => item.type === 'tool' && !toolView(item.name)?.Call);
  const changes = items.find(item => item.type === 'changes');
  const edits = tools.filter(tool => tool.contentType === 'diff' && diffOf(tool));
  const files = changes ? changes.files.length : new Set(edits.map(tool => pathOf(tool) ?? tool.callId)).size;
  const lines = edits.flatMap(tool => diffLines(diffOf(tool)!));
  const failed = tools.filter(tool => tool.status === 'error').length;
  // A single call already reads as one row; the summary earns its place once there is more to count.
  if (tools.length < 2 && files === 0) return null;
  return (
    <div className="flex items-center gap-2.5 text-[13px] text-muted-foreground">
      <span className="grid w-6 place-items-center"><Dango size="s" mood="settled" playing={false} /></span>
      <span>{tools.length} 个工具{files > 0 && ` · ${files} 个文件`}{failed > 0 && ` · ${failed} 个没成`}</span>
      {lines.length > 0 && <span className="font-mono text-xs"><span className="text-success">+{lines.filter(line => line.kind === 'add').length}</span> <span className="text-destructive">−{lines.filter(line => line.kind === 'remove').length}</span></span>}
    </div>
  );
}

const isOwner = (item: TranscriptItem) => item.type === 'message' && item.role === 'owner';

/** The dango that leads Wivyn's part of a turn. Only the newest turn moves; history holds still. */
function TurnMark({ group, newest, queued }: { group: TranscriptGroup; newest: boolean; queued: boolean }) {
  const mood = moodOf(group, queued);
  const word = newest ? moodWords[mood] : undefined;
  return (
    <div className="flex min-h-10 items-center gap-2.5">
      <span className="-ml-1.5 grid size-10 shrink-0 place-items-center"><Dango mood={mood} playing={newest && (isLiveMood(mood) || mood === 'settled')} /></span>
      <span className="sr-only">Wivyn</span>
      {word && <span className="text-sm"><Shimmer>{word}</Shimmer></span>}
    </div>
  );
}

function Group({ group, conversationId, writable, newest, activity }: { group: TranscriptGroup; conversationId: string; writable: boolean; newest: boolean; activity: ActivityState | null }) {
  const first = group.items[0];
  // A page can start mid-turn; the ledger still knows the owner's message.
  const ownerMissing = group.message !== null && !(first?.type === 'message' && first.role === 'owner');
  const failed = group.items.some(item => item.type === 'error');
  // Once Wivyn has produced anything for this turn, its own items show the progress.
  const started = group.items.some(item => !isOwner(item));
  const lead = group.items.findIndex(item => !isOwner(item));
  const owners = lead === -1 ? group.items : group.items.slice(0, lead);
  const rest = lead === -1 ? [] : group.items.slice(lead);
  const queued = newest && activity?.projection?.status === 'queued';
  return (
    <section data-request-id={group.key} className="flex flex-col gap-3" aria-label="一轮对话">
      {ownerMissing && <OwnerMessage text={group.message!} images={0} conversationId={conversationId} requestId={group.requestId} turn={group.status} writable={writable} />}
      {owners.map(item => <Item key={keyOf(item)} item={item} conversationId={conversationId} turn={group.status} writable={writable} />)}
      {(started || group.status !== null) && <div className="mt-1.5"><TurnMark group={group} newest={newest} queued={queued} /></div>}
      {runs(rest).map(run => run.trace
        ? <Work key={run.items[0]!.seq} items={run.items} />
        : run.items.map(item => <Item key={keyOf(item)} item={item} conversationId={conversationId} turn={group.status} writable={writable} />))}
      {group.status === 'answered' && <TurnSummary items={rest} />}
      {group.status === 'cancelled' && <p className="text-xs text-subtle-foreground" role="status">已停止。你的消息已保存。</p>}
      {group.status === 'failed' && !failed && <p className="text-xs text-destructive" role="status">回答失败。你的消息已保存。</p>}
      {group.status === 'pending' && !started && <p className="text-xs text-waiting" role="status">消息已保存，等待 Wivyn 回答。</p>}
    </section>
  );
}

export function ConversationTranscript({ conversationId, cwd, positions, writable }: { conversationId: string; cwd: string | null; positions: Map<string, ReadingPosition>; writable: boolean }) {
  const { read, activity, items, loadingEarlier } = useTranscript(conversationId);
  const turns = read.status === 'ready' ? transcriptView(read.value, items) : null;
  return (
    <LinkBase.Provider value={cwd}>
    <Conversation aria-label="对话内容">
      <ConversationContent>
        {read.status === 'loading' && <div className="space-y-4" role="status" aria-label="正在读取对话"><Skeleton className="h-3 w-24" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>}
        {read.status === 'failed' && <p className="py-16 text-center text-sm text-subtle-foreground" role="status">暂时无法读取对话，正在重试。</p>}
        {read.status === 'ready' && turns && (
          <>
            {read.refreshFailed && <p className="text-xs text-waiting" role="status">暂时无法更新，已保留上次读取的内容。</p>}
            {turns.hasEarlier && <Button variant="ghost" size="sm" className="self-center" disabled={loadingEarlier} onClick={() => void loadEarlier(conversationId)}>{loadingEarlier ? '正在读取…' : '显示更早的内容'}</Button>}
            {!turns.groups.length && <p className="py-16 text-center text-sm text-subtle-foreground">这个对话还没有消息。</p>}
            {turns.groups.map((group, index) => <Group key={group.key} group={group} conversationId={conversationId} writable={writable} newest={index === turns.groups.length - 1} activity={activity} />)}
            {read.value.progress.state === 'awaiting_configuration' && <p className="text-xs text-waiting">配置模型后，Wivyn 才能继续回答。</p>}
            <LiveActivity activity={activity} stateOnly />
          </>
        )}
      </ConversationContent>
      <TranscriptReadingPosition ready={read.status === 'ready'} conversationId={conversationId} positions={positions} />
      {read.status === 'ready' && <ConversationScrollButton />}
    </Conversation>
    </LinkBase.Provider>
  );
}
