import type { ConversationMetadata } from '@wivyn/accord';
import { WisteriaBackdrop } from '@/backdrop/WisteriaBackdrop';
import { Dango } from '@/dango/Dango';
import { cn } from '@/lib/utils';

// How much paper lies over the art follows the owner's 纸色 (WIVYN-52, --paper-veil, 72% by default). The start page's
// veil keeps its old shape, 8% → 30% → 50% at the default, scaled in proportion.
const veil = (share: number) => `color-mix(in oklab, var(--paper) calc(var(--paper-veil) * ${share}), transparent)`;
const START_VEIL = `linear-gradient(180deg, ${veil(8 / 72)} 0%, ${veil(30 / 72)} 55%, ${veil(50 / 72)} 100%)`;
const READING_VEIL = veil(1);

/**
 * The wisteria behind a conversation, edge to edge (WIVYN-49). On the start page it is in full view; once there is a
 * transcript to read it steps back under a veil of paper, still there but never competing with the words. The same
 * instance stays mounted across the change, so nothing is repainted.
 */
export function ConversationBackdrop({ quiet }: { quiet: boolean }) {
  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
      <WisteriaBackdrop className="absolute inset-0" />
      <div className={cn('absolute inset-0 transition-opacity duration-500 ease-soft motion-reduce:transition-none', quiet ? 'opacity-0' : 'opacity-100')} style={{ background: START_VEIL }} />
      <div className={cn('absolute inset-0 transition-opacity duration-500 ease-soft motion-reduce:transition-none', quiet ? 'opacity-100' : 'opacity-0')} style={{ background: READING_VEIL }} />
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
