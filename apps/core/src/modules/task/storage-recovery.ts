import type { Conversation, ConversationDocToken } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import type { SubagentState } from './background-spawn.js';
import type { TasksLedger } from './ledger.js';

const OBSOLETE_DOC_KEYS = [
  'role',
  'workspaceMode',
  'workspaceProjectCwd',
  'workspaceBranch',
  'workspaceMountPath',
] as const;

/**
 * Idempotent Pi-document migration for `wivyn.subagent`:
 * - Sets `isSubagent: true` on any pre-M12 document carrying a legacy `role` string so tool
 *   wrappers and boundaries never mistake a legacy child for a root conversation.
 * - Strips removed workspace/LayerFS fields (`workspaceMode`, `workspaceProjectCwd`,
 *   `workspaceBranch`, `workspaceMountPath`) from persisted `wivyn.subagent` documents.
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
    if (!snap) continue;
    const record = snap as Record<string, unknown>;
    const legacyRole = 'role' in record ? record.role : undefined;
    const needsIdentityFix = !snap.isSubagent && legacyRole !== null && legacyRole !== undefined;
    const hasObsoleteFields = OBSOLETE_DOC_KEYS.some(key => key in record);
    if (!needsIdentityFix && !hasObsoleteFields) continue;
    await handle.commit(async tx => {
      const target = (await tx.doc(doc, id)) as Record<string, unknown>;
      if (needsIdentityFix) {
        target.isSubagent = true;
        if (legacyRole === 'explorer' || legacyRole === 'explore') {
          target.parentPlanning = true;
        }
      }
      for (const key of OBSOLETE_DOC_KEYS) {
        if (key in target) delete target[key];
      }
    }, context);
  }
  ledger.finishStorageMigration();
}
