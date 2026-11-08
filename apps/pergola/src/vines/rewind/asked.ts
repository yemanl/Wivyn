import { create } from 'zustand';

/** The message `/rewind` asked to go back before; its action opens its card. `at` tells a second ask for it apart. */
export const useRewindAsked = create<{ asked: { requestId: string; at: number } | null; ask(requestId: string): void }>(set => ({
  asked: null,
  ask: requestId => set({ asked: { requestId, at: Date.now() } }),
}));
