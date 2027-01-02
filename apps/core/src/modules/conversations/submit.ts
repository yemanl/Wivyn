import { AgentDoc, type Conversation, type EntryId } from '@earendil-works/pi-durable';
import {
  type Admission,
  AdmissionSchema,
  type MessageImage,
  ModuleError,
  QueueModeSchema,
  type Submission,
  SubmissionSchema,
  ThinkingLevelSchema,
} from '@wivyn/protocol';
import { z } from 'zod';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import { inputOf, type storedImages, type waitingImages } from './input.js';
import {
  Admissions,
  DEFAULT_TITLE,
  type Entry,
  InternalReportMetaSchema,
  type Ledger,
  LedgerSchema,
  Registry,
  RegistrySchema,
  ROUTINE_TRIGGER_ENTRY_KIND,
  ROUTINE_TRIGGER_MAX_MESSAGE_CHARS,
  RoutineMetaSchema,
  TASK_REPORT_ENTRY_KIND,
} from './registry.js';

const RoutineTriggerSubmissionSchema = z.strictObject({
  schemaVersion: z.literal(1),
  requestId: SubmissionSchema.shape.requestId,
  conversationId: SubmissionSchema.shape.conversationId,
  message: z.string().trim().min(1).max(ROUTINE_TRIGGER_MAX_MESSAGE_CHARS),
  mode: QueueModeSchema.optional(),
});
const InternalReportSubmissionSchema = RoutineTriggerSubmissionSchema;
import type { InternalReportMeta, LegacyReportLookup, RoutineMeta, WorkingActivity } from './types.js';

function sameFiles(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((file, index) => file === b[index]);
}

function sameReportMeta(
  left: InternalReportMeta | undefined,
  right: InternalReportMeta | undefined,
): boolean {
  if (left === undefined && right === undefined) return true;
  if (!left || !right) return false;
  const leftContrib = left.contributors ?? [];
  const rightContrib = right.contributors ?? [];
  return (
    left.taskId === right.taskId &&
    left.status === right.status &&
    left.kind === right.kind &&
    left.description === right.description &&
    leftContrib.length === rightContrib.length &&
    leftContrib.every(
      (item, index) =>
        item.taskId === rightContrib[index]?.taskId && item.status === rightContrib[index]?.status,
    )
  );
}

function sameRoutineMeta(
  left: RoutineMeta | undefined,
  right: RoutineMeta | undefined,
): boolean {
  if (left === undefined && right === undefined) return true;
  if (!left || !right) return false;
  return (
    left.automationId === right.automationId &&
    left.runId === right.runId &&
    left.name === right.name
  );
}

export function sameSubmission(
  existing: {
    message: string;
    images?: number | undefined;
    files?: string[] | undefined;
    mode?: 'followUp' | 'steer' | undefined;
    origin?: 'pulse' | 'backgroundTask' | 'routine' | undefined;
    report?: InternalReportMeta | undefined;
    routine?: RoutineMeta | undefined;
  },
  input: Pick<Submission, 'message' | 'mode'> & {
    images?: Submission['images'];
    files?: Submission['files'];
  },
  expectedOrigin?: 'pulse' | 'backgroundTask' | 'routine',
  expectedReport?: InternalReportMeta,
  expectedRoutine?: RoutineMeta,
): boolean {
  return (
    existing.message === input.message &&
    (existing.images ?? 0) === (input.images?.length ?? 0) &&
    sameFiles(existing.files, input.files) &&
    existing.mode === input.mode &&
    existing.origin === expectedOrigin &&
    sameReportMeta(existing.report, expectedReport) &&
    sameRoutineMeta(existing.routine, expectedRoutine)
  );
}

function isLegacyReportMatch(
  existing: {
    message: string;
    images?: number | undefined;
    files?: string[] | undefined;
    mode?: 'followUp' | 'steer' | undefined;
    origin?: 'pulse' | 'backgroundTask' | 'routine' | undefined;
    report?: InternalReportMeta | undefined;
    inherited?: { entry: number; status: 'answered' | 'failed' | 'cancelled'; answer?: number | undefined } | undefined;
  },
  legacyMessage: string | undefined,
  expectedReport: InternalReportMeta,
): boolean {
  if (legacyMessage === undefined) return false;
  if (existing.message !== legacyMessage) return false;
  if ((existing.images ?? 0) !== 0 || (existing.files?.length ?? 0) !== 0) return false;
  if (existing.inherited) {
    // Pre-upgrade forks omitted `mode` on inherited admissions.
    if (existing.mode !== undefined && existing.mode !== 'followUp') return false;
  } else if (existing.mode !== 'followUp') {
    return false;
  }
  if (existing.origin === undefined && existing.report === undefined) return true;
  return existing.origin === 'backgroundTask' && sameReportMeta(existing.report, expectedReport);
}

function titleSeed(input: Submission): string {
  if (input.message) return input.message;
  return [
    ...(input.files ?? []),
    ...(input.images?.length ? [`${input.images.length} image(s)`] : []),
  ].join(', ');
}

export async function buildMessageContent(
  ctx: ModuleContext,
  entry: Entry,
  requestId: string,
  message: string,
  images: readonly MessageImage[],
  files: readonly string[],
) {
  const added = await Promise.all(
    ctx.contributions('conversations.input').map(contribute =>
      contribute({
        conversationId: entry.conversationId,
        requestId,
        message,
        files,
        cwd: entry.project?.cwd ?? null,
      }).then(
        parts => [...parts],
        () => [],
      ),
    ),
  );
  return inputOf(message, images, added, files);
}

export async function isRequestSubmitted(conversation: Conversation, requestId: string): Promise<boolean> {
  return (
    (await conversation.commit(tx => tx.submissionByRequest(conversation.id, requestId), context)) !==
    undefined
  );
}

export type SubmitDependencies = {
  ctx: ModuleContext;
  requireReady: () => void;
  find: (conversationId: string, children?: boolean) => Promise<{ entry: Entry; conversation: Conversation }>;
  ledger: (conversation: Conversation) => Promise<Ledger>;
  waiting: ReturnType<typeof waitingImages>;
  attachments: ReturnType<typeof storedImages>;
  waitForRecovery: () => Promise<void>;
  resolveLegacyReport?: ((lookup: LegacyReportLookup) => InternalReportMeta | undefined) | undefined;
  changed: (conversationId: string) => void;
  workingListeners: ReadonlySet<
    (conversationId: string, working: boolean, activity?: WorkingActivity) => void
  >;
  firstMessageListeners: ReadonlySet<(conversationId: string, message: string) => void>;
};

function withResolvedLegacyIdentity<
  T extends {
    requestId: string;
    message: string;
    images?: number | undefined;
    files?: string[] | undefined;
    mode?: 'followUp' | 'steer' | undefined;
    origin?: 'pulse' | 'backgroundTask' | 'routine' | undefined;
    report?: InternalReportMeta | undefined;
    routine?: RoutineMeta | undefined;
    inherited?: { entry: number; status: 'answered' | 'failed' | 'cancelled'; answer?: number | undefined } | undefined;
  },
>(
  conversationId: string,
  row: T,
  resolveLegacyReport?: (lookup: LegacyReportLookup) => InternalReportMeta | undefined,
): T {
  if (row.origin !== undefined || row.report !== undefined || !resolveLegacyReport) return row;
  const legacy = resolveLegacyReport({
    conversationId,
    requestId: row.requestId,
    message: row.message,
    images: row.images,
    files: row.files,
    mode: row.mode,
    inherited: Boolean(row.inherited),
  });
  if (!legacy) return row;
  return { ...row, origin: 'backgroundTask' as const, report: legacy };
}

export async function submitConversationMessage(
  deps: SubmitDependencies,
  input: Submission,
): Promise<Admission> {
  const {
    ctx,
    requireReady,
    find,
    ledger,
    waiting,
    attachments,
    waitForRecovery,
    resolveLegacyReport,
    changed,
    workingListeners,
    firstMessageListeners,
  } = deps;
  const models = ctx.use('models');

  requireReady();
  const { entry, conversation } = await find(input.conversationId);
  if (input.images && !models.seesImages((await conversation.agent(context)).model)) {
    throw new ModuleError('images_not_supported');
  }
  const prior = (await ledger(conversation)).requests.find(r => r.requestId === input.requestId);
  if (prior && !sameSubmission(withResolvedLegacyIdentity(input.conversationId, prior, resolveLegacyReport), input)) {
    throw new ModuleError('request_id_conflict');
  }

  // Idempotently recognize already admitted and submitted (or inherited) requests without re-committing or blocking on recovery.
  if (prior && (prior.inherited || (await isRequestSubmitted(conversation, input.requestId)))) {
    await waiting.drop(input.requestId);
    return AdmissionSchema.parse({
      schemaVersion: 1,
      conversationId: input.conversationId,
      requestId: input.requestId,
      durable: true,
    });
  }
  if (!prior && entry.archived) throw new ModuleError('conversation_archived');

  // Prepare input contributions before awaiting recovery so early owner admissions can prepare context
  // without touching Admissions, working notifications, or Pi Durable scheduling; then gate persisting
  // the new admission on successful recovery so a rejected submission can never be replayed later.
  const content = await buildMessageContent(
    ctx,
    entry,
    input.requestId,
    input.message,
    input.images ?? [],
    input.files ?? [],
  );
  await waitForRecovery();
  requireReady();

  let first = false;
  if (input.images && !prior) {
    await waiting.keep(input.requestId, input.images);
    await attachments.save(input.requestId, input.images).catch(() => {});
  }

  try {
    await conversation.commit(async tx => {
      const doc = await tx.doc(Admissions, conversation.id);
      LedgerSchema.parse(doc);
      const index = await tx.doc(Registry);
      RegistrySchema.parse(index);
      const target = index.conversations.find(item => item.conversationId === input.conversationId)!;
      const existing = doc.requests.find(request => request.requestId === input.requestId);
      if (
        existing &&
        !sameSubmission(withResolvedLegacyIdentity(input.conversationId, existing, resolveLegacyReport), input)
      ) {
        throw new ModuleError('request_id_conflict');
      }
      if (existing) return;
      if (target.archived) throw new ModuleError('conversation_archived');
      first = doc.requests.length === 0 && target.title === DEFAULT_TITLE;
      const agentDoc = await tx.doc(AgentDoc, conversation.id);
      const parsedThinking = ThinkingLevelSchema.safeParse(agentDoc.thinkingLevel);
      doc.requests.push({
        requestId: input.requestId,
        admittedAt: ctx.now(),
        message: input.message,
        ...(input.images?.length ? { images: input.images.length } : {}),
        ...(input.files?.length ? { files: input.files } : {}),
        ...(input.mode ? { mode: input.mode } : {}),
        snapshot: {
          projectCwd: target.project?.cwd ?? null,
          ...(agentDoc.model
            ? { model: { provider: agentDoc.model.provider, modelId: agentDoc.model.modelId } }
            : {}),
          ...(parsedThinking.success ? { thinkingLevel: parsedThinking.data } : {}),
        },
      });
      target.updatedAt = new Date(ctx.now()).toISOString();
    }, context);
  } catch (error) {
    if (!prior) await waiting.drop(input.requestId);
    throw error;
  }

  if (!(await isRequestSubmitted(conversation, input.requestId))) {
    await drainBeforeOwnerInput(ctx, entry, conversation);
    for (const listener of workingListeners) {
      listener(input.conversationId, true, {
        origin: entry.origin ?? 'owner',
        ownerMessage: true,
        requestId: input.requestId,
      });
    }
    await conversation.submit(
      {
        type: 'input',
        content,
        requestId: input.requestId,
        ...(input.mode ? { whenBusy: input.mode } : {}),
      },
      context,
    );
  }
  await waiting.drop(input.requestId);
  changed(input.conversationId);
  const seed = titleSeed(input);
  if (first && seed) {
    for (const listener of firstMessageListeners) listener(input.conversationId, seed);
  }
  return AdmissionSchema.parse({
    schemaVersion: 1,
    conversationId: input.conversationId,
    requestId: input.requestId,
    durable: true,
  });
}

export async function admitInternalReportMessage(
  deps: SubmitDependencies,
  input: {
    conversationId: string;
    requestId: string;
    message: string;
    report: InternalReportMeta;
    legacyMessage?: string | undefined;
  },
): Promise<Admission> {
  const { ctx, requireReady, find, ledger, waitForRecovery, changed, workingListeners } = deps;
  const parsed = InternalReportSubmissionSchema.parse({
    schemaVersion: 1,
    conversationId: input.conversationId,
    requestId: input.requestId,
    message: input.message,
    mode: 'followUp',
  });
  const report = InternalReportMetaSchema.parse(input.report);
  const legacyMessage = input.legacyMessage?.trim();

  requireReady();
  await waitForRecovery();
  requireReady();
  const { entry, conversation } = await find(parsed.conversationId);
  const prior = (await ledger(conversation)).requests.find(r => r.requestId === parsed.requestId);
  const priorSubmitted = prior ? await isRequestSubmitted(conversation, parsed.requestId) : false;
  const priorDurable = Boolean(prior?.inherited) || priorSubmitted;
  const matchesReport = (
    row: Parameters<typeof sameSubmission>[0] & { inherited?: unknown },
  ) =>
    sameSubmission(row, parsed, 'backgroundTask', report) ||
    Boolean(
      row.inherited &&
        row.mode === undefined &&
        sameSubmission({ ...row, mode: 'followUp' }, parsed, 'backgroundTask', report),
    );
  const priorMatchesCurrent = prior ? matchesReport(prior) : false;
  const priorMatchesLegacy = Boolean(
    prior && priorDurable && isLegacyReportMatch(prior, legacyMessage, report),
  );
  if (prior && !priorMatchesCurrent && !priorMatchesLegacy) {
    throw new ModuleError('request_id_conflict');
  }
  if (prior && priorDurable && (priorMatchesCurrent || prior.origin === 'backgroundTask')) {
    return AdmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parsed.conversationId,
      requestId: parsed.requestId,
      durable: true,
    });
  }
  if (entry.archived && !priorMatchesLegacy) throw new ModuleError('conversation_archived');

  let submittedNow = false;
  let upgradedLegacy = false;
  await conversation.commit(async tx => {
    const doc = await tx.doc(Admissions, conversation.id);
    LedgerSchema.parse(doc);
    const index = await tx.doc(Registry);
    RegistrySchema.parse(index);
    const target = index.conversations.find(item => item.conversationId === parsed.conversationId)!;
    const existing = doc.requests.find(request => request.requestId === parsed.requestId);
    const alreadySubmitted =
      (await tx.submissionByRequest(conversation.id, parsed.requestId)) !== undefined;
    const alreadyDurable = Boolean(existing?.inherited) || alreadySubmitted;
    const matchesCurrent = existing ? matchesReport(existing) : false;
    const matchesLegacy = Boolean(
      existing && alreadyDurable && isLegacyReportMatch(existing, legacyMessage, report),
    );
    if (existing && !matchesCurrent && !matchesLegacy) {
      throw new ModuleError('request_id_conflict');
    }
    if (existing && alreadyDurable) {
      if (matchesLegacy && (existing.origin !== 'backgroundTask' || !sameReportMeta(existing.report, report))) {
        existing.origin = 'backgroundTask';
        existing.report = report;
        upgradedLegacy = true;
      }
      return;
    }
    if (target.archived) throw new ModuleError('conversation_archived');
    const agentDoc = !existing ? await tx.doc(AgentDoc, conversation.id) : undefined;

    if (!alreadySubmitted) {
      // Must precede any table write in this commit; document reads/writes may occur before and after.
      await conversation.admit(tx, {
        type: 'input',
        content: parsed.message,
        requestId: parsed.requestId,
        whenBusy: 'followUp',
        onAbort: 'keep',
        entry: {
          kind: TASK_REPORT_ENTRY_KIND,
          data: {
            taskId: report.taskId,
            status: report.status,
            kind: report.kind,
            description: report.description,
            ...(report.contributors?.length ? { contributors: report.contributors } : {}),
          },
        },
      });
      submittedNow = true;
    }

    if (!existing) {
      const parsedThinking = ThinkingLevelSchema.safeParse(agentDoc?.thinkingLevel);
      doc.requests.push({
        requestId: parsed.requestId,
        admittedAt: ctx.now(),
        message: parsed.message,
        mode: 'followUp',
        origin: 'backgroundTask',
        report,
        snapshot: {
          projectCwd: target.project?.cwd ?? null,
          ...(agentDoc?.model
            ? { model: { provider: agentDoc.model.provider, modelId: agentDoc.model.modelId } }
            : {}),
          ...(parsedThinking.success ? { thinkingLevel: parsedThinking.data } : {}),
        },
      });
      target.updatedAt = new Date(ctx.now()).toISOString();
    }
  }, context);

  if (submittedNow) {
    for (const listener of workingListeners) {
      listener(parsed.conversationId, true, {
        origin: entry.origin ?? 'owner',
        requestId: parsed.requestId,
      });
    }
    changed(parsed.conversationId);
  } else if (upgradedLegacy) {
    changed(parsed.conversationId);
  }

  return AdmissionSchema.parse({
    schemaVersion: 1,
    conversationId: parsed.conversationId,
    requestId: parsed.requestId,
    durable: true,
  });
}

export async function admitRoutineTriggerMessage(
  deps: SubmitDependencies,
  input: {
    conversationId: string;
    requestId: string;
    message: string;
    routine: RoutineMeta;
    mode?: 'followUp' | 'steer' | undefined;
  },
): Promise<Admission> {
  const { ctx, requireReady, find, ledger, waitForRecovery, changed, workingListeners } = deps;
  const parsed = RoutineTriggerSubmissionSchema.parse({
    schemaVersion: 1,
    conversationId: input.conversationId,
    requestId: input.requestId,
    message: input.message,
    ...(input.mode ? { mode: input.mode } : {}),
  });
  const routine = RoutineMetaSchema.parse(input.routine);

  requireReady();
  await waitForRecovery();
  requireReady();
  const { entry, conversation } = await find(parsed.conversationId);
  const prior = (await ledger(conversation)).requests.find(r => r.requestId === parsed.requestId);
  const priorSubmitted = prior ? await isRequestSubmitted(conversation, parsed.requestId) : false;
  const priorDurable = Boolean(prior?.inherited) || priorSubmitted;
  if (prior && !sameSubmission(prior, parsed, 'routine', undefined, routine)) {
    throw new ModuleError('request_id_conflict');
  }
  if (prior && priorDurable) {
    return AdmissionSchema.parse({
      schemaVersion: 1,
      conversationId: parsed.conversationId,
      requestId: parsed.requestId,
      durable: true,
    });
  }
  if (entry.archived) throw new ModuleError('conversation_archived');

  let submittedNow = false;
  await conversation.commit(async tx => {
    const doc = await tx.doc(Admissions, conversation.id);
    LedgerSchema.parse(doc);
    const index = await tx.doc(Registry);
    RegistrySchema.parse(index);
    const target = index.conversations.find(item => item.conversationId === parsed.conversationId)!;
    const existing = doc.requests.find(request => request.requestId === parsed.requestId);
    const alreadySubmitted =
      (await tx.submissionByRequest(conversation.id, parsed.requestId)) !== undefined;
    const alreadyDurable = Boolean(existing?.inherited) || alreadySubmitted;
    if (existing && !sameSubmission(existing, parsed, 'routine', undefined, routine)) {
      throw new ModuleError('request_id_conflict');
    }
    if (existing && alreadyDurable) return;
    if (target.archived) throw new ModuleError('conversation_archived');
    const agentDoc = await tx.doc(AgentDoc, conversation.id);
    const silentTool = 'routine_report_silent';
    const currentTools = agentDoc.modelTools;
    if (Array.isArray(currentTools)) {
      if (!currentTools.includes(silentTool)) {
        agentDoc.modelTools = [...currentTools, silentTool];
      }
    } else {
      const add = currentTools?.add ?? [];
      const remove = (currentTools?.remove ?? []).filter(name => name !== silentTool);
      if (!add.includes(silentTool) || remove.length !== (currentTools?.remove?.length ?? 0)) {
        agentDoc.modelTools = {
          ...(remove.length > 0 ? { remove } : {}),
          add: add.includes(silentTool) ? [...add] : [...add, silentTool],
        };
      }
    }

    if (!alreadySubmitted) {
      await conversation.admit(tx, {
        type: 'input',
        content: parsed.message,
        requestId: parsed.requestId,
        ...(parsed.mode ? { whenBusy: parsed.mode } : {}),
        entry: {
          kind: ROUTINE_TRIGGER_ENTRY_KIND,
          data: {
            automationId: routine.automationId,
            runId: routine.runId,
            name: routine.name,
          },
        },
      });
      submittedNow = true;
    }

    if (!existing) {
      const parsedThinking = ThinkingLevelSchema.safeParse(agentDoc?.thinkingLevel);
      doc.requests.push({
        requestId: parsed.requestId,
        admittedAt: ctx.now(),
        message: parsed.message,
        ...(parsed.mode ? { mode: parsed.mode } : {}),
        origin: 'routine',
        routine,
        snapshot: {
          projectCwd: target.project?.cwd ?? null,
          ...(agentDoc?.model
            ? { model: { provider: agentDoc.model.provider, modelId: agentDoc.model.modelId } }
            : {}),
          ...(parsedThinking.success ? { thinkingLevel: parsedThinking.data } : {}),
        },
      });
      target.updatedAt = new Date(ctx.now()).toISOString();
    }
  }, context);

  if (submittedNow) {
    for (const listener of workingListeners) {
      listener(parsed.conversationId, true, {
        origin: entry.origin ?? 'owner',
        requestId: parsed.requestId,
        routine: true,
      });
    }
    changed(parsed.conversationId);
  }

  return AdmissionSchema.parse({
    schemaVersion: 1,
    conversationId: parsed.conversationId,
    requestId: parsed.requestId,
    durable: true,
  });
}

export async function reconcileLegacyReportMessage(
  deps: Pick<SubmitDependencies, 'find' | 'ledger' | 'changed'> & {
    owned: () => Promise<Entry[]>;
  },
  input: {
    conversationId: string;
    requestId: string;
    legacyMessage: string;
    report: InternalReportMeta;
  },
): Promise<string[]> {
  const { find, ledger, changed, owned } = deps;
  const report = InternalReportMetaSchema.parse(input.report);
  const legacyMessage = input.legacyMessage.trim();
  const candidates = await owned();
  const ownerEntry = candidates.find(item => item.conversationId === input.conversationId);
  const ownerNativeId = ownerEntry?.nativeId;
  const upgradedConversations: string[] = [];

  for (const candidate of candidates) {
    const { conversation } = await find(candidate.conversationId);
    const prior = (await ledger(conversation)).requests.find(r => r.requestId === input.requestId);
    if (!prior) continue;
    if (!prior.inherited && candidate.conversationId !== input.conversationId) continue;
    if (!isLegacyReportMatch(prior, legacyMessage, report)) continue;

    let upgraded = false;
    await conversation.commit(async tx => {
      const doc = await tx.doc(Admissions, conversation.id);
      LedgerSchema.parse(doc);
      const existing = doc.requests.find(r => r.requestId === input.requestId);
      if (!existing) return;
      if (!existing.inherited && candidate.conversationId !== input.conversationId) return;
      if (!isLegacyReportMatch(existing, legacyMessage, report)) return;

      let confirmed = false;
      if (existing.inherited) {
        const entryId = existing.inherited.entry as EntryId;
        const page = await tx.scanEntries(
          { conversationId: conversation.id, minEntryId: entryId, maxEntryId: entryId },
          1,
        );
        const visible = page.items[0];
        confirmed = Boolean(
          visible &&
            (visible.kind === 'pi.user' || visible.kind === TASK_REPORT_ENTRY_KIND) &&
            (ownerNativeId === undefined || visible.conversationId === ownerNativeId),
        );
      } else {
        confirmed = (await tx.submissionByRequest(conversation.id, input.requestId)) !== undefined;
      }
      if (!confirmed) return;
      if (existing.report) {
        upgraded = true;
        return;
      }
      existing.origin = 'backgroundTask';
      existing.report = report;
      upgraded = true;
    }, context);

    if (upgraded) {
      changed(candidate.conversationId);
      upgradedConversations.push(candidate.conversationId);
    }
  }
  return upgradedConversations;
}

export async function appendChildRequestAdmission(
  deps: Pick<SubmitDependencies, 'find'>,
  conversationId: string,
  input: { requestId: string; message: string },
): Promise<void> {
  const { conversation } = await deps.find(conversationId, true);
  await conversation.commit(async tx => {
    const doc = await tx.doc(Admissions, conversation.id);
    if (!doc.requests.some(item => item.requestId === input.requestId)) {
      doc.requests.push({ requestId: input.requestId, message: input.message });
    }
    LedgerSchema.parse(doc);
  }, context);
}

export async function drainBeforeOwnerInput(ctx: ModuleContext, entry: Entry, conversation: Conversation) {
  if (!entry.parent && ctx.has('task')) {
    await ctx.use('task').drainRootMailboxBeforeTurn(entry.conversationId, conversation);
  }
}
