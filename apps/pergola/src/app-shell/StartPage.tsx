import type { ConversationMetadata } from '@wivyn/accord';
import { WisteriaBackdrop } from '@/backdrop/WisteriaBackdrop';
import { Dango } from '@/dango/Dango';

/** The start page's art: the wisteria fades into the paper before it reaches the composer. */
export function StartBackdrop() {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-x-0 top-0 overflow-hidden">
      <WisteriaBackdrop className="w-full" />
      <div className="absolute inset-0 bg-[linear-gradient(180deg,transparent_0%,color-mix(in_oklab,var(--paper)_25%,transparent)_30%,color-mix(in_oklab,var(--paper)_92%,transparent)_56%,var(--paper)_66%)]" />
    </div>
  );
}

export function StartHeading() {
  return <h2 className="relative mb-6 font-serif text-[34px] leading-tight font-semibold tracking-[.02em]">今天，想让什么生长？</h2>;
}

/** One way back into work: the conversation touched most recently, other than this new one. */
export function StartContinue({ conversations, currentId, open }: { conversations: readonly ConversationMetadata[]; currentId: string; open: (conversationId: string) => void }) {
  const last = conversations.filter(item => !item.archived && item.conversationId !== currentId)
    .reduce<ConversationMetadata | null>((best, item) => !best || item.updatedAt > best.updatedAt ? item : best, null);
  if (!last) return null;
  return (
    <div className="relative mx-auto mt-3 w-full max-w-[768px] px-6">
      <button type="button" onClick={() => open(last.conversationId)}
        className="flex h-10 w-full min-w-0 items-center gap-3 rounded-xl px-3.5 text-left text-sm outline-none transition-colors duration-120 hover:bg-tint focus-visible:ring-2 focus-visible:ring-ring">
        <span className="grid w-[22px] shrink-0 place-items-center"><Dango size="s" mood="settled" playing={false} /></span>
        <span className="shrink-0 text-highlight-foreground">继续</span>
        <span className="min-w-0 truncate text-muted-foreground">{last.title}</span>
      </button>
    </div>
  );
}
