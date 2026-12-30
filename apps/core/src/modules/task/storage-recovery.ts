import type { Conversation, ConversationDocToken } from '@earendil-works/pi-durable';
import { readProjectFile } from '../../runtime/file-observe.js';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import type { SubagentState } from './background-spawn.js';
import type { TasksLedger } from './ledger.js';
import type { WorkspaceFileEdit } from './workspace.js';

/**
 * One-time V1 -> V2 conversation-doc migration: sets `isSubagent: true` on any pre-M12
 * `wivyn.subagent` document that still carries a legacy `role` string so tool wrappers and
 * boundaries never mistake a legacy child for a root conversation.
 */
export async function migrateSubagentStorage(
  ctx: ModuleContext,
  ledger: TasksLedger,
  doc: ConversationDocToken<SubagentState>,
) {
  if (ledger.storageMigrated()) return;
  const conversations = ctx.use('conversations');
  const harness = ctx.harness();
  const nativeIds = new Set(ledger.childIds());
  for (const owner of await conversations.list()) {
    for (const child of await conversations.childrenOf(owner.conversationId)) {
      nativeIds.add((await conversations.resolve(child)).id);
    }
  }
  for (const native of nativeIds) {
    const id = native as Conversation['id'];
    const handle = await harness.conversation(id, context);
    if (!handle) continue;
    const snap = await harness.snapshot(doc, id, context);
    if (!snap || snap.isSubagent) continue;
    const legacyRole = 'role' in snap ? snap.role : undefined;
    if (legacyRole === null || legacyRole === undefined) continue;
    await handle.commit(async tx => {
      const target = await tx.doc(doc, id);
      target.isSubagent = true;
      if (legacyRole === 'explorer' || legacyRole === 'explore') {
        target.parentPlanning = true;
      }
      if ('role' in target) delete target.role;
    }, context);
  }
  ledger.finishStorageMigration();
}

async function matchesHost(project: string, edit: WorkspaceFileEdit): Promise<boolean> {
  let host: Awaited<ReturnType<typeof readProjectFile>>;
  try {
    host = await readProjectFile(project, edit.relPath);
  } catch {
    return false;
  }
  return edit.action === 'delete'
    ? host === null
    : Boolean(host && edit.content.equals(host.content) && host.mode === edit.mode);
}

export async function recoverFinalizations(ledger: TasksLedger, agentId?: string) {
  for (const pending of ledger.pendingFinalizations()) {
    if (agentId && pending.agentId !== agentId) continue;
    const changedFiles: string[] = [];
    const conflictFiles: string[] = [];
    for (const edit of pending.edits) {
      const matches = await matchesHost(pending.project, edit);
      (matches ? changedFiles : conflictFiles).push(edit.relPath);
    }
    ledger.finishFinalization({ ...pending, changedFiles, conflictFiles, mergedFiles: [] });
  }
}

/**
 * A crash can occur after writing the host but before the SQLite outcome transaction.
 * Only claim success if every intended byte and mode is present.
 */
export async function recoverApplications(ledger: TasksLedger, onlyBranch?: string) {
  for (const row of ledger.pendingApplications()) {
    if (onlyBranch && row.branch !== onlyBranch) continue;
    const app = ledger.application(row.branch, row.ownerConversationId)!;
    let complete = true;
    for (const edit of app.edits) {
      if (!(await matchesHost(row.projectCwd, edit))) {
        complete = false;
        break;
      }
    }
    if (complete) {
      ledger.completeStagedBranchApply(row.branch, row.ownerConversationId, app.applicationId);
    } else {
      ledger.cancelApplication(row.branch, app.applicationId);
    }
  }
}
