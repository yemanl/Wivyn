import { AgentDoc, type Conversation } from '@earendil-works/pi-durable';
import {
  type Admission,
  AdmissionSchema,
  type MessageImage,
  ModuleError,
  type Submission,
  SubmissionSchema,
  TASK_LIMITS,
  TaskKindSchema,
  ThinkingLevelSchema,
} from '@wivyn/protocol';
import { z } from 'zod';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import { inputOf, type storedImages, type waitingImages } from './input.js';
import {
  Admissions,
  DEFAULT_TITLE,
  type Entry,
  type Ledger,
  LedgerSchema,
  Registry,
  RegistrySchema,
  TASK_REPORT_ENTRY_KIND,
} from './registry.js';
import type { InternalReportMeta, WorkingActivity } from './types.js';

const InternalReportMetaSchema = z.strictObject({
  taskId: z.string().min(1).max(128),
  status: z.enum(['finished', 'failed']),
  kind: TaskKindSchema,
  description: z.string().trim().min(1).max(TASK_LIMITS.description),
});

function sameFiles(left: readonly string[] | undefined, right: readonly string[] | undefined): boolean {
  const a = left ?? [];
  const b = right ?? [];
  return a.length === b.length && a.every((file, index) => file === b[index]);
}

function sameSubmission(
  existing: {
    message: string;
    images?: number | undefined;
    files?: string[] | undefined;
    mode?: 'followUp' | 'steer' | undefined;
    origin?: 'pulse' | 'backgroundTask' | undefined;
  },
  input: Submission,
  expectedOrigin?: 'pulse' | 'backgroundTask',
): boolean {
  return (
    existing.message === input.message &&
    (existing.images ?? 0) === (input.images?.length ?? 0) &&
    sameFiles(existing.files, input.files) &&
    existing.mode === input.mode &&
    existing.origin === expectedOrigin
  );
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
  changed: (conversationId: string) => void;
  workingListeners: ReadonlySet<
    (conversationId: string, working: boolean, activity?: WorkingActivity) => void
  >;
  firstMessageListeners: ReadonlySet<(conversationId: string, message: string) => void>;
};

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
  if (prior && !sameSubmission(prior, input)) throw new ModuleError('request_id_conflict');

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
      if (existing && !sameSubmission(existing, input)) throw new ModuleError('request_id_conflict');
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

  for (const listener of workingListeners) {
    listener(input.conversationId, true, { origin: entry.origin ?? 'owner', ownerMessage: true });
  }
  if (!(await isRequestSubmitted(conversation, input.requestId))) {
    const content = await buildMessageContent(
      ctx,
      entry,
      input.requestId,
      input.message,
      input.images ?? [],
      input.files ?? [],
    );
    await waitForRecovery();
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
  input: { conversationId: string; requestId: string; message: string; report: InternalReportMeta },
): Promise<Admission> {
  const { ctx, requireReady, find, ledger, waitForRecovery, changed, workingListeners } = deps;
  const parsed = SubmissionSchema.parse({
    schemaVersion: 1,
    conversationId: input.conversationId,
    requestId: input.requestId,
    message: input.message,
    mode: 'followUp',
  });
  const report = InternalReportMetaSchema.parse(input.report);

  requireReady();
  await waitForRecovery();
  requireReady();
  const { entry, conversation } = await find(parsed.conversationId);
  const prior = (await ledger(conversation)).requests.find(r => r.requestId === parsed.requestId);
  if (prior && !sameSubmission(prior, parsed, 'backgroundTask')) throw new ModuleError('request_id_conflict');
  if (prior && (await isRequestSubmitted(conversation, parsed.requestId))) {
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
    if (existing && !sameSubmission(existing, parsed, 'backgroundTask')) {
      throw new ModuleError('request_id_conflict');
    }
    const alreadySubmitted =
      (await tx.submissionByRequest(conversation.id, parsed.requestId)) !== undefined;
    if (existing && alreadySubmitted) return;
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
      listener(parsed.conversationId, true, { origin: entry.origin ?? 'owner' });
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
