import type { ChangesetDraft, Rejection } from '../../runtime/mind.js';

export interface PulseApi {
  commit(draft: ChangesetDraft): Promise<{ changesetId: string; rejected: readonly Rejection[] }>;
  revert(changesetId: string): Promise<{ changesetId: string; skipped: readonly Rejection[] }>;
}

declare module '../../runtime/module.js' {
  interface ModuleApis { pulse: PulseApi }
}
