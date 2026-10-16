import { z } from 'zod';
import type { EntryId, Tx } from '@earendil-works/pi-durable';
import { TaskSourceSchema, WebSearchResultSchema, WebFetchResultSchema } from '@wivyn/contracts';
import type { TaskResult } from '@wivyn/contracts';
import { nativeTasks } from './service.js';
import type { Row } from './service.js';
import { refuse } from './storage.js';

const actionReceipt = z.strictObject({ untrusted: z.literal(true), proposalId: z.uuid(), status: z.enum(['proposed', 'approved', 'denied', 'executing', 'applied', 'uncertain', 'failed', 'stale']), path: z.string().max(512), proposedDigest: z.string().regex(/^[a-f0-9]{64}$/) });
/** Read committed native receipts, never URLs/UUIDs guessed from the final answer or Activity. */
export async function taskResultSources(tx: Tx, row: Row): Promise<Pick<TaskResult, 'sources' | 'sourcesKnown'>> {
  const sources: TaskResult['sources'] = [];
  for (const task of await nativeTasks(tx, row)) {
    if (task.kind !== 'pi.tool' || task.state.status !== 'terminal' || task.state.outcome.status !== 'completed') continue;
    const receipt = task.state.outcome.result;
    if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || typeof receipt.entryId !== 'number') continue;
    const entry = await tx.entry(receipt.entryId as EntryId);
    if (!entry || entry.kind !== 'pi.tool-result' || entry.conversationId !== row.nativeId) refuse('corrupt_store');
    const input = task.input;
    let call: { id: string; name: string } | undefined;
    if (input && typeof input === 'object' && !Array.isArray(input)) {
      if (input.kind === 'model' && typeof input.assistant === 'number') {
        const assistant = await tx.entry(input.assistant as EntryId);
        if (!assistant || assistant.conversationId !== row.nativeId || assistant.kind !== 'pi.assistant') refuse('corrupt_store');
        for (const message of assistant.model ?? []) if (message.role === 'assistant') {
          const match = message.content.find(c => c.type === 'toolCall' && c.id === input.callId);
          if (match?.type === 'toolCall') call = match;
        }
      } else if (input.kind === 'nested') {
        const parsed = z.object({ id: z.string(), name: z.string() }).safeParse(input.call); if (parsed.success) call = parsed.data;
      }
    }
    if (!call) refuse('corrupt_store');
    for (const message of entry.model ?? []) {
      if (message.role !== 'toolResult') continue;
      if (message.toolName !== call.name || message.toolCallId !== call.id) refuse('corrupt_store');
      if (message.isError || !row.tools.includes(message.toolName)) continue;
      if (!['web_search', 'web_fetch', 'propose_text_action'].includes(message.toolName)) continue;
      const text = typeof message.content === 'string' ? message.content : message.content.filter(c => c.type === 'text').map(c => c.text).join('\n');
      if (Buffer.byteLength(text) > 100_000) continue;
      let value: unknown; try { value = JSON.parse(text); } catch { continue; }
      const web = message.toolName === 'web_search' ? WebSearchResultSchema.safeParse(value) : message.toolName === 'web_fetch' ? WebFetchResultSchema.safeParse(value) : null;
      if (web?.success) {
        const items = 'sources' in web.data ? web.data.sources : [web.data.source];
        for (const item of items) {
          let label = (item.title || item.url).slice(0, 120); if (/[\uD800-\uDBFF]$/.test(label)) label = label.slice(0, -1);
          sources.push(TaskSourceSchema.parse({ kind: 'web', label, url: item.url }));
        }
      } else if (message.toolName === 'propose_text_action') {
        const action = actionReceipt.safeParse(value); if (action.success) sources.push({ kind: 'action', proposalId: action.data.proposalId });
      }
    }
  }
  const unique = [...new Map(sources.map(s => [JSON.stringify(s), s])).values()].slice(0, 32);
  return { sources: unique, sourcesKnown: unique.length > 0 };
}
