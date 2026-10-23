import { ConversationActions } from '@/actions/ActionConfirmation';
import { Conversation, ConversationContent, ConversationScrollButton } from '@/components/ui/conversation';
import { Message, MessageContent } from '@/components/ui/message';
import { Skeleton } from '@/components/ui/skeleton';
import { ActivityTrace } from './ActivityTrace';
import { transcriptTurns, type ReadingPosition, type SavedTurn } from './model';
import { TranscriptReadingPosition } from './ReadingPosition';
import { useTranscript } from './use-transcript';

function SavedMessage({ turn }: { turn: SavedTurn }) {
  return (
    <section data-request-id={turn.requestId} className="space-y-5" aria-label="一轮对话">
      <Message from="user">
        <div className="text-xs text-subtle-foreground">你 · 已保存</div>
        <MessageContent>{turn.message}</MessageContent>
      </Message>
      {turn.outcome.status === 'answered' ? (
        <Message from="assistant">
          <div className="text-xs text-subtle-foreground">Wivyn</div>
          <MessageContent>{turn.outcome.answer}</MessageContent>
        </Message>
      ) : turn.outcome.status === 'cancelled' ? (
        <>
          {turn.outcome.partial && (
            <Message from="assistant">
              <div className="text-xs text-subtle-foreground">Wivyn · 已停止</div>
              <MessageContent>{turn.outcome.partial}</MessageContent>
            </Message>
          )}
          <p className="text-xs text-subtle-foreground" role="status">已停止。你的消息已保存。</p>
        </>
      ) : turn.outcome.status === 'failed' ? (
        <p className="text-xs text-destructive" role="status">回答失败。你的消息已保存。</p>
      ) : <p className="text-xs text-waiting" role="status">消息已保存，等待 Wivyn 回答。</p>}
    </section>
  );
}

export function ConversationTranscript({ conversationId, positions, writable }: { conversationId: string; positions: Map<string, ReadingPosition>; writable: boolean }) {
  const { read, activity } = useTranscript(conversationId);
  const turns = read.status === 'ready' ? transcriptTurns(read.value) : null;
  return (
    <Conversation aria-label="对话内容">
      <ConversationContent>
        {read.status === 'loading' && <div className="space-y-4" role="status" aria-label="正在读取对话"><Skeleton className="h-3 w-24" /><Skeleton className="h-4 w-3/4" /><Skeleton className="h-4 w-1/2" /></div>}
        {read.status === 'failed' && <p className="py-16 text-center text-sm text-subtle-foreground" role="status">暂时无法读取对话，正在重试。</p>}
        {read.status === 'ready' && turns && (
          <>
            {read.refreshFailed && <p className="text-xs text-waiting" role="status">暂时无法更新，已保留上次读取的内容。</p>}
            {!turns.saved.length && !turns.journal && <p className="py-16 text-center text-sm text-subtle-foreground">这个对话还没有消息。</p>}
            {turns.saved.map(turn => <SavedMessage key={turn.requestId} turn={turn} />)}
            {turns.journal && (
              <Message from="user" data-request-id={`journal-${turns.journal.requestId}`}>
                <div className="text-xs text-waiting">你 · 正在确认发送结果</div>
                <MessageContent>{turns.journal.message}</MessageContent>
                <p className="text-xs text-waiting">{turns.journalConflict ? '发送记录与已保存内容不一致。这里保留了原始输入。' : '输入已保留在本机，尚未确认是否已由 Heartwood 保存。'}</p>
              </Message>
            )}
            {read.value.snapshot.progress.state === 'awaiting_configuration' && <p className="text-xs text-waiting">配置模型后，Wivyn 才能继续回答。</p>}
            <ConversationActions conversationId={conversationId} writable={writable} />
            <ActivityTrace activity={activity} />
          </>
        )}
      </ConversationContent>
      <TranscriptReadingPosition ready={read.status === 'ready'} conversationId={conversationId} positions={positions} />
      {read.status === 'ready' && <ConversationScrollButton />}
    </Conversation>
  );
}
