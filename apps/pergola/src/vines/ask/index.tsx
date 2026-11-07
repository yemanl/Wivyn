import { ASK_TOOL } from '@wivyn/accord';
import { ToolTrace } from '@/trace/ToolTrace';
import type { PergolaVine, ToolCallProps } from '../types';
import { askOf } from './ask';
import { AskItem } from './AskItem';

/** An `ask_owner` call reads as the "Wivyn 问你" card; arguments that are not an ask fall back to the trace row. */
function AskCall({ item, conversationId, turn, writable }: ToolCallProps) {
  const ask = askOf(item, turn);
  return ask ? <AskItem conversationId={conversationId} callId={item.callId} ask={ask} writable={writable} /> : <ToolTrace item={item} />;
}

export const askVine: PergolaVine = {
  name: 'ask',
  tools: { [ASK_TOOL]: { Call: AskCall, waiting: (item, turn) => askOf(item, turn)?.status === 'open' } },
};
