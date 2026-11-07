import { create } from 'zustand';
import { vines } from '@/lib/bridge';
import { SendController, type ComposerState } from './send-controller';

type Store = { states: Record<string, ComposerState> };

/** Drafts live as long as the window, not across quits. */
const useStore = create<Store>(() => ({ states: {} }));

export const composer = new SendController(
  vines.conversations,
  (id, state) => useStore.setState(store => ({ states: { ...store.states, [id]: state } })),
);

export const useComposer = (conversationId: string) => useStore(store => store.states[conversationId]) ?? composer.get(conversationId);
