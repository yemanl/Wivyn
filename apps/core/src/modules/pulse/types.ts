import type { ForgetTarget } from '../memory/types.js';
import type { ChangesetDraft, Rejection } from '../../runtime/mind.js';

export interface PulseApi {
  replayDesktop(kind: 'reminder' | 'presence', id: string, allowed: () => boolean): 'delivered' | 'obsolete' | 'retry';
  whenReady(): Promise<void>;
  presence(): { text: string | null; composedAt: number | null };
  markPresenceShown(composedAt: number): Promise<void>;
  sleeps(): readonly Record<string, unknown>[];
  revertSleep(id: string): Promise<{ skipped: readonly Rejection[] }>;
  forget(
    target: ForgetTarget,
  ): Promise<{ changesetId: string; rejected: readonly Rejection[] }>;
  drainDue(): Promise<number>;
  commit(draft: ChangesetDraft): Promise<{ changesetId: string; rejected: readonly Rejection[] }>;
  revert(changesetId: string): Promise<{ changesetId: string; skipped: readonly Rejection[] }>;
}

declare module '../../runtime/module.js' {
  interface ModuleApis {
    pulse: PulseApi;
  }
}
