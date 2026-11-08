// Development-only: what the preview's stand-in Vines share. Each Vine's stand-in is in `vines/<name>.ts`.
import { ConversationMetadataSchema, type ConversationMetadata, type VineEvent } from '@wivyn/accord';
import { transcriptPreview } from './transcript';

/** The page's query: each stand-in reads the scenarios it knows, such as `?transcript=work` or `?review=none`. */
export const params = new URLSearchParams(location.search);

const sample = (title: string, minutesAgo: number, archived = false) => ConversationMetadataSchema.parse({
  conversationId: crypto.randomUUID(), title, archived,
  createdAt: new Date(Date.now() - minutesAgo * 60_000 - 3_600_000).toISOString(),
  updatedAt: new Date(Date.now() - minutesAgo * 60_000).toISOString(),
});
/** The saved conversations; `?conversations=0` has none. A stand-in that creates one pushes it here. */
export const conversations: ConversationMetadata[] = params.get('conversations') === '0' ? [] : [
  sample('整理本周的阅读笔记', 3),
  sample('给周报写一份摘要', 40),
  sample('比较两种本地向量索引', 180),
  sample('旧的旅行计划', 4000, true),
];
/** The selected conversation, which the scenarios fill: its plan, its task list, its processes. */
export const selection: { current: string | null } = { current: conversations[0]?.conversationId ?? null };
/** The selected conversation's project. */
export const PROJECT = '/Users/preview/notes';

/** Transcript, activity and ask answers, by `?transcript=` and `?activity=` scenario. */
export const transcript = transcriptPreview(params, conversations);

const listeners = new Set<(event: VineEvent) => void>();
/** Send an event to the window, as a Vine's `ctx.emit` does. */
export const emit = (event: VineEvent) => { for (const listener of listeners) listener(event); };
export const listen = (listener: (event: VineEvent) => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };

/** A reply that takes a moment, so pending states show. */
export const wait = (ms: number) => new Promise(resolve => setTimeout(resolve, ms));
