import { ConversationActions } from '@/actions/ActionConfirmation';
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ui/conversation';
import { Message, MessageContent } from '@/components/ui/message';
import { Markdown } from '@/markdown/Markdown';
import { Skeleton } from '@/components/ui/skeleton';
import { LiveActivity } from './LiveActivity';
import { AskItem } from '@/ask/AskItem';
import { ReasoningTrace } from '@/trace/ReasoningTrace';
import { ToolTrace } from '@/trace/ToolTrace';
import type { TranscriptItem } from '@wivyn/accord';
import { Button } from '@/components/ui/button';
import { transcriptView, type ReadingPosition, type TranscriptGroup } from './model';
import { TranscriptReadingPosition } from './ReadingPosition';
import { loadEarlier, useTranscript } from './use-transcript';

function OwnerMessage({ text }: { text: string }) {
  return (
    <Message from="user">
      <div className="text-xs text-subtle-foreground">你 · 已保存</div>
      <MessageContent>{text}</MessageContent>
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
      <div className="text-xs text-subtle-foreground">Wivyn{note && ` · ${note}`}</div>
      <MessageContent className="whitespace-normal">
        <Markdown text={text} streaming={live} />
      </MessageContent>
    </Message>
  );
}

/**
 * Messages, asks, stopped partials and failures; reasoning and tool calls are trace rows. Live items render as each
 * poll brings them, so an answer streams and a running command shows its output as it grows.
 */
function Item({ item, conversationId, writable }: { item: TranscriptItem; conversationId: string; writable: boolean }) {
  if (item.type === 'ask') return <AskItem conversationId={conversationId} callId={item.callId} ask={item} writable={writable} />;
  if (item.type === 'reasoning') return <ReasoningTrace text={item.text} live={item.live} />;
  if (item.type === 'tool') return <ToolTrace item={item} />;
  if (item.type === 'message') return item.role === 'owner' ? <OwnerMessage text={item.text} /> : <WivynMessage text={item.text} live={item.live} />;
  if (item.type === 'partial') return <WivynMessage text={item.text} note="已停止" />;
  if (item.type === 'error') return <p className="text-xs text-destructive" role="status">回答失败。你的消息已保存。</p>;
  return null;
}

const isTrace = (item: TranscriptItem) => item.type === 'reasoning' || item.type === 'tool';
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

function Group({ group, conversationId, writable }: { group: TranscriptGroup; conversationId: string; writable: boolean }) {
  const first = group.items[0];
  // A page can start mid-turn; the ledger still knows the owner's message.
  const ownerMissing = group.message !== null && !(first?.type === 'message' && first.role === 'owner');
  const failed = group.items.some(item => item.type === 'error');
  // Once Wivyn has produced anything for this turn, its own items show the progress.
  const started = group.items.some(item => !(item.type === 'message' && item.role === 'owner'));
  return (
    <section data-request-id={group.key} className="space-y-5" aria-label="一轮对话">
      {ownerMissing && <OwnerMessage text={group.message!} />}
      {runs(group.items).map(run => run.trace
        ? <div key={run.items[0]!.seq} className="-mx-2 flex flex-col">{run.items.map(item => <Item key={keyOf(item)} item={item} conversationId={conversationId} writable={writable} />)}</div>
        : run.items.map(item => <Item key={keyOf(item)} item={item} conversationId={conversationId} writable={writable} />))}
      {group.status === 'cancelled' && <p className="text-xs text-subtle-foreground" role="status">已停止。你的消息已保存。</p>}
      {group.status === 'failed' && !failed && <p className="text-xs text-destructive" role="status">回答失败。你的消息已保存。</p>}
      {group.status === 'pending' && !started && <p className="text-xs text-waiting" role="status">消息已保存，等待 Wivyn 回答。</p>}
    </section>
  );
}

export function ConversationTranscript({ conversationId, positions, writable }: { conversationId: string; positions: Map<string, ReadingPosition>; writable: boolean }) {
  const { read, activity, items, loadingEarlier } = useTranscript(conversationId);
  const turns = read.status === 'ready' ? transcriptView(read.value, items) : null;
  return (
    <Conversation aria-label="对话内容">
      <ConversationContent>
        {read.status === 'loading' && <div className="space-y-4" role="status" aria-label="正在读取对话"><Skeleton className="h-3 w-24" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>}
        {read.status === 'failed' && <p className="py-16 text-center text-sm text-subtle-foreground" role="status">暂时无法读取对话，正在重试。</p>}
        {read.status === 'ready' && turns && (
          <>
            {read.refreshFailed && <p className="text-xs text-waiting" role="status">暂时无法更新，已保留上次读取的内容。</p>}
            {turns.hasEarlier && <Button variant="ghost" size="sm" className="self-center" disabled={loadingEarlier} onClick={() => void loadEarlier(conversationId)}>{loadingEarlier ? '正在读取…' : '显示更早的内容'}</Button>}
            {!turns.groups.length && !turns.journal && <p className="py-16 text-center text-sm text-subtle-foreground">这个对话还没有消息。</p>}
            {turns.groups.map(group => <Group key={group.key} group={group} conversationId={conversationId} writable={writable} />)}
            {turns.journal && (
              <Message from="user" data-request-id={`journal-${turns.journal.requestId}`}>
                <div className="text-xs text-waiting">你 · 正在确认发送结果</div>
                <MessageContent>{turns.journal.message}</MessageContent>
                <p className="text-xs text-waiting">{turns.journalConflict ? '发送记录与已保存内容不一致。这里保留了原始输入。' : '输入已保留在本机，尚未确认是否已由 Heartwood 保存。'}</p>
              </Message>
            )}
            {read.value.snapshot.progress.state === 'awaiting_configuration' && <p className="text-xs text-waiting">配置模型后，Wivyn 才能继续回答。</p>}
            <ConversationActions conversationId={conversationId} writable={writable} />
            <LiveActivity activity={activity} stateOnly />
          </>
        )}
      </ConversationContent>
      <TranscriptReadingPosition ready={read.status === 'ready'} conversationId={conversationId} positions={positions} />
      {read.status === 'ready' && <ConversationScrollButton />}
    </Conversation>
  );
}
