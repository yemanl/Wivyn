import { AgentDoc, type Conversation, type ConversationDocToken } from '@earendil-works/pi-durable';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import type { SubagentState } from './background-spawn.js';
import type { TasksLedger } from './ledger.js';
import { childInstructions } from './prompts.js';

const OBSOLETE_DOC_KEYS = [
  'role',
  'parentPlanning',
  'workspaceMode',
  'workspaceProjectCwd',
  'workspaceBranch',
  'workspaceMountPath',
] as const;

const LEGACY_PLANNING_CHILD_INSTRUCTION =
  'Your parent is currently in Plan Mode: you are restricted to read-only inspection and search.';

/**
 * Idempotent Pi-document migration for `wivyn.subagent`:
 * - Sets `isSubagent: true` on any pre-M12 document carrying a legacy `role` string so tool
 *   wrappers and boundaries never mistake a legacy child for a root conversation.
 * - Detects legacy planning-created children (`parentPlanning === true` or obsolete Plan Mode
 *   instructions) BEFORE removing `parentPlanning`, restoring ordinary child tools and
 *   regenerating built-in shared-workspace instructions while preserving child restrictions.
 * - Strips removed fields (`role`, `parentPlanning`, and LayerFS workspace keys) from persisted
 *   `wivyn.subagent` documents.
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
  const taskApi = ctx.has('task') ? ctx.use('task') : undefined;
  for (const native of nativeIds) {
    const id = native as Conversation['id'];
    const handle = await harness.conversation(id, context);
    if (!handle) continue;
    const [snap, agentSnap] = await Promise.all([
      harness.snapshot(doc, id, context),
      harness.snapshot(AgentDoc, id, context),
    ]);
    if (!snap) continue;
    // Before project binding, only the child document carried its inherited working directory.
    const cwd = snap.projectCwd;
    if (cwd) {
      ledger.restoreWorkingDir(native, cwd);
      await conversations.restoreChildProject(native, cwd);
    }
    const record = snap as Record<string, unknown>;
    const legacyRole = 'role' in record ? record.role : undefined;
    const needsIdentityFix = !snap.isSubagent && legacyRole !== null && legacyRole !== undefined;
    const isLegacyPlanningChild =
      record.parentPlanning === true ||
      Boolean(agentSnap?.instructions?.includes(LEGACY_PLANNING_CHILD_INSTRUCTION));
    const hasObsoleteFields = OBSOLETE_DOC_KEYS.some(key => key in record);
    if (!needsIdentityFix && !isLegacyPlanningChild && !hasObsoleteFields) continue;

    const ledgerRow =
      (snap.agentId ? ledger.get(snap.agentId) : undefined) ?? ledger.getByChildNativeId(native);

    await handle.commit(async tx => {
      const target = (await tx.doc(doc, id)) as Record<string, unknown>;
      if (needsIdentityFix) {
        target.isSubagent = true;
      }
      if (isLegacyPlanningChild) {
        const agent = await tx.doc(AgentDoc, id);
        if (taskApi) {
          const installedPermitted = ctx
            .tools()
            .filter(tool => taskApi.isPermittedForSubagent(tool.name))
            .map(tool => tool.name);
          const existingPermitted = Array.isArray(agent.tools)
            ? agent.tools.filter(name => taskApi.isPermittedForSubagent(name))
            : [];
          if (installedPermitted.length > 0) {
            agent.tools = [...new Set([...installedPermitted, ...existingPermitted])];
          }
        }
        const fromInstructions = agent.instructions?.match(
          /^You are a subagent running at path `([^`]+)` \(task name: `([^`]+)`\)\./m,
        );
        const agentPath =
          snap.agentPath ??
          ledgerRow?.agentPath ??
          fromInstructions?.[1] ??
          (snap.agentId ? `/root/${snap.agentId}` : '/root/subagent');
        const taskName =
          ledgerRow?.taskName ??
          fromInstructions?.[2] ??
          agentPath.split('/').filter(Boolean).at(-1) ??
          snap.agentId ??
          'subagent';
        agent.instructions = childInstructions({ taskName, agentPath });
      }
      for (const key of OBSOLETE_DOC_KEYS) {
        if (key in target) delete target[key];
      }
    }, context);
  }
  ledger.finishStorageMigration();
}
