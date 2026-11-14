import type { ChangesetDraft, TurnRef } from '../../runtime/mind.js';

export interface PulseApi {
  commit(draft: ChangesetDraft): Promise<string>;
  revert(changesetId: string): Promise<string>;
  forget(target: { node: string } | { turns: readonly TurnRef[] }): Promise<string>;
  clock(): number;
}

declare module '../../runtime/module.js' {
  interface ModuleApis { pulse: PulseApi }
}
