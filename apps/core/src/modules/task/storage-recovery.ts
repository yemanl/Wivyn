import type { Conversation, ConversationDocToken } from '@earendil-works/pi-durable';
import { readProjectFile } from '../../runtime/file-observe.js';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import type { WorkspaceFileEdit } from './workspace.js';
import type { SubagentState } from './background.js';
import type { SubagentRecord, TasksLedger } from './ledger.js';

function legacyPayload(row: SubagentRecord, typed: boolean) {
  const status = row.status === 'completed' ? 'finished' : 'failed';
  const kind = row.role === 'explorer' ? 'explore' : 'general';
  const body =
    status === 'finished'
      ? row.resultSummary?.trim() || 'The subagent finished without an answer.'
      : 'Error: ' + (row.error?.trim() || 'The subagent stopped without an answer.');
  const full =
    '[Background task ' +
    status +
    ' · ' +
    row.id +
    ' · ' +
    row.description +
    ']\n' +
    (typed ? 'Source: background task report (not from the owner)\n' : '') +
    'Kind: ' +
    kind +
    '\n\n' +
    body;
  return full.length <= 4000 ? full : full.slice(0, 3997).trimEnd() + '...';
}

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
    const role = String((await harness.snapshot(doc, id, context))?.role);
    if (role !== 'explore' && role !== 'general') continue;
    await handle.commit(async tx => {
      (await tx.doc(doc, id)).role = role === 'explore' ? 'explorer' : 'worker';
    }, context);
  }
  for (const row of ledger.listReportableTerminal()) {
    if (row.nickname || row.turnCount !== 1) continue;
    const report = {
      taskId: row.id,
      kind: row.role,
      description: row.description,
      status: row.status === 'completed' ? ('finished' as const) : ('failed' as const),
    };
    // Reconcile inherited copies even if the original notification was acknowledged.
    for (const typed of [false, true]) {
      const confirmed = await conversations.reconcileLegacyReport({
        conversationId: row.ownerConversationId,
        requestId: row.reportRequestId,
        legacyMessage: legacyPayload(row, typed),
        report,
      });
      if (confirmed.includes(row.ownerConversationId) && row.reportedAt === null) {
        ledger.markOutboxReported(row.reportRequestId);
      }
    }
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

// A crash can occur after writing the host but before the SQLite outcome transaction.
// Only claim success if every intended byte and mode is present.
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
    if (complete) ledger.completeStagedBranchApply(row.branch, row.ownerConversationId, app.applicationId);
    else ledger.cancelApplication(row.branch, app.applicationId);
  }
}
