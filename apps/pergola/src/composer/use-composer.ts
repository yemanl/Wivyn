import { create } from 'zustand';
import { bridge } from '@/lib/bridge';
import { SendController, type ComposerState } from './send-controller';

type Store = { states: Record<string, ComposerState> };

/** Drafts live as long as the window, not across quits; only Main's journal survives a relaunch. */
const useStore = create<Store>(() => ({ states: {} }));

export const composer = new SendController(
  { submitMessage: input => bridge().submitMessage(input), getConversation: id => bridge().getConversation(id), cancelTurn: input => bridge().cancelTurn(input) },
  (id, state) => useStore.setState(store => ({ states: { ...store.states, [id]: state } })),
);

export const useComposer = (conversationId: string) => useStore(store => store.states[conversationId]) ?? composer.get(conversationId);
