import type { TurnRef } from '../../runtime/mind.js';

export type RewindAfter = (input: {
  operationId: string;
  conversationId: string;
  forkedConversationId: string;
  turns: readonly TurnRef[];
  mode: 'remember' | 'erase';
}) => void | Promise<void>;

declare module '../../runtime/module.js' {
  interface ContributionPoints { 'rewind.after': RewindAfter }
}
