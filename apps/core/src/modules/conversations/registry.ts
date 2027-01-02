import { randomUUID } from 'node:crypto';
import { defineEntry, type EntryId, type EntryRecord, type LiveState } from '@earendil-works/pi-durable';
import { z } from 'zod';
import {
  AttachmentPathSchema,
  ConversationMetadataSchema,
  FILE_ATTACHMENT_LIMITS,
  type InputProvenance,
  InputProvenanceSchema,
  type MessageSource,
  MessageSourceSchema,
  SUBAGENT_LIMITS,
  SubmissionSchema,
  ThinkingLevelSchema,
  type ThinkingLevel,
} from '@wivyn/protocol';
import { assistantTruncation } from '../../runtime/completion-errors.js';
import { defineDoc, type PlacedSubmissions, ROUTINE_TRIGGER_MAX_MESSAGE_CHARS } from '../../runtime/module.js';
import type { FeedbackEntryData, InternalReportMeta, RoutineMeta } from './types.js';

/** Every conversation starts with this title; only a conversation still carrying it is named automatically. */
export const DEFAULT_TITLE = 'Conversation';

/** Custom Pi Durable entry kind for internal background task completion reports. */
export const TASK_REPORT_ENTRY_KIND = 'wivyn.task-report' as const;

/** Custom Pi Durable entry kind for internal routine (automation) triggers. */
export const ROUTINE_TRIGGER_ENTRY_KIND = 'wivyn.routine-trigger' as const;

/** Display-only custom Pi Durable entry kind for internal onYield review feedback attribution. */
export const FEEDBACK_ENTRY_KIND = 'wivyn.feedback' as const;

export const FeedbackEntry = defineEntry<FeedbackEntryData>(FEEDBACK_ENTRY_KIND);

export const InternalReportContributorSchema = z.strictObject({
  taskId: z.string().min(1).max(128),
  status: z.enum(['finished', 'failed']),
});

export const InternalReportMetaSchema = z
  .strictObject({
    taskId: z.string().min(1).max(128),
    status: z.enum(['finished', 'failed']),
    kind: z.string().trim().min(1).max(64),
    description: z.string().trim().min(1).max(SUBAGENT_LIMITS.description),
    contributors: z.array(InternalReportContributorSchema).max(64).optional(),
  })
  .transform(({ contributors, ...rest }): InternalReportMeta => (contributors ? { ...rest, contributors } : rest));

export const RoutineMetaSchema = z.strictObject({
  automationId: z.string().min(1).max(128),
  runId: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(100),
});

export const FEEDBACK_METADATA_LIMITS = {
  producer: 128,
  reason: 1_000,
  summary: 2_000,
} as const;

export const FeedbackEntryDataSchema = z.strictObject({
  producer: z.string().min(1).max(FEEDBACK_METADATA_LIMITS.producer),
  reviewTaskId: z.number().int().nonnegative(),
  generationTaskId: z.number().int().nonnegative(),
  conversationId: SubmissionSchema.shape.conversationId,
  delegationRequestId: SubmissionSchema.shape.requestId.nullable(),
  runRequestIds: z.array(SubmissionSchema.shape.requestId),
  candidateAnswerEntryId: z.number().int().nonnegative(),
  decision: z.enum(['continue', 'accept', 'aborted', 'failed']),
  decidedAt: z.number().int().nonnegative(),
  reason: z.string().max(FEEDBACK_METADATA_LIMITS.reason).optional(),
  summary: z.string().max(FEEDBACK_METADATA_LIMITS.summary).optional(),
});

/** Bounds diagnostic strings and validates a feedback payload against the exact reader schema before appending. */
export function normalizeFeedbackEntryData(input: FeedbackEntryData): FeedbackEntryData {
  const trimmedProducer = input.producer.trim();
  const producer = (trimmedProducer.length > 0 ? trimmedProducer : 'unknown').slice(
    0,
    FEEDBACK_METADATA_LIMITS.producer,
  );
  const reason =
    input.reason !== undefined ? input.reason.slice(0, FEEDBACK_METADATA_LIMITS.reason) : undefined;
  const summary =
    input.summary !== undefined ? input.summary.slice(0, FEEDBACK_METADATA_LIMITS.summary) : undefined;
  const parsed = FeedbackEntryDataSchema.parse({
    producer,
    reviewTaskId: input.reviewTaskId,
    generationTaskId: input.generationTaskId,
    conversationId: input.conversationId,
    delegationRequestId: input.delegationRequestId,
    runRequestIds: [...input.runRequestIds],
    candidateAnswerEntryId: input.candidateAnswerEntryId,
    decision: input.decision,
    decidedAt: input.decidedAt,
    ...(reason !== undefined ? { reason } : {}),
    ...(summary !== undefined ? { summary } : {}),
  });
  return {
    producer: parsed.producer,
    reviewTaskId: parsed.reviewTaskId,
    generationTaskId: parsed.generationTaskId,
    conversationId: parsed.conversationId,
    delegationRequestId: parsed.delegationRequestId,
    runRequestIds: parsed.runRequestIds,
    candidateAnswerEntryId: parsed.candidateAnswerEntryId,
    decision: parsed.decision,
    decidedAt: parsed.decidedAt,
    ...(parsed.reason !== undefined ? { reason: parsed.reason } : {}),
    ...(parsed.summary !== undefined ? { summary: parsed.summary } : {}),
  };
}

/** How a request a fork carried over settled in the conversation it came from. */
export type Inherited = {
  entry: number;
  status: 'answered' | 'failed' | 'cancelled';
  answer?: number;
};
/**
 * A conversation's admitted messages by request ID, oldest first. Its `conversationId` maps it to the public ID. A
 * request a fork carried over is `inherited`: its message is already in the history at `entry` and it settled as
 * `status`, so it is never submitted again.
 */
export type AdmittedSnapshot = {
  projectCwd?: string | null;
  model?: { provider: string; modelId: string };
  thinkingLevel?: ThinkingLevel;
};

export const AdmittedSnapshotSchema = z.strictObject({
  projectCwd: z.string().min(1).max(4096).nullable().optional(),
  model: z
    .strictObject({ provider: z.string().min(1).max(100), modelId: z.string().min(1).max(200) })
    .optional(),
  thinkingLevel: ThinkingLevelSchema.optional(),
});

export { ROUTINE_TRIGGER_MAX_MESSAGE_CHARS };

export const LedgerSchema = z.strictObject({
  conversationId: SubmissionSchema.shape.conversationId,
  requests: z.array(
    z.strictObject({
      admittedAt: z.number().int().optional(),
      requestId: SubmissionSchema.shape.requestId,
      message: z.string().trim().max(ROUTINE_TRIGGER_MAX_MESSAGE_CHARS),
      images: z.number().int().positive().optional(),
      files: z.array(AttachmentPathSchema).min(1).max(FILE_ATTACHMENT_LIMITS.count).optional(),
      mode: z.enum(['followUp', 'steer']).optional(),
      inherited: z
        .strictObject({
          entry: z.number().int().nonnegative(),
          status: z.enum(['answered', 'failed', 'cancelled']),
          answer: z.number().int().nonnegative().optional(),
        })
        .optional(),
      snapshot: AdmittedSnapshotSchema.optional(),
      origin: z.enum(['pulse', 'backgroundTask', 'routine']).optional(),
      report: InternalReportMetaSchema.optional(),
      routine: RoutineMetaSchema.optional(),
    }),
  ),
});
export type Ledger = z.output<typeof LedgerSchema>;
export const Admissions = defineDoc<{
  conversationId: string;
  requests: {
    admittedAt?: number;
    requestId: string;
    message: string;
    images?: number;
    files?: string[];
    mode?: 'followUp' | 'steer';
    origin?: 'pulse' | 'backgroundTask' | 'routine';
    report?: InternalReportMeta;
    routine?: RoutineMeta;
    inherited?: Inherited;
    snapshot?: AdmittedSnapshot;
  }[];
}>({
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.admissions',
  version: 1,
  scope: 'conversation',
  history: 'latest',
  fork: 'initial',
  initial: () => ({ conversationId: randomUUID(), requests: [] }),
});

/**
 * Public conversation metadata by public ID, with the native Pi Durable ID behind each. The root comes first. A child
 * conversation, which a Module runs for one of its calls (a subagent), names its `parent`; it is read like any other but
 * only listed after explicit promotion.
 */
export const RegistrySchema = z
  .strictObject({
    conversations: z
      .array(
        ConversationMetadataSchema.extend({
          nativeId: z.number().int().nonnegative(),
          origin: z.enum(['owner', 'pulse']).optional(),
          parent: SubmissionSchema.shape.conversationId.optional(),
          backgroundTaskId: z.string().min(1).optional(),
        }),
      )
      .min(1),
  })
  .superRefine((value, ctx) => {
    for (const key of ['conversationId', 'nativeId'] as const)
      if (new Set(value.conversations.map(item => item[key])).size !== value.conversations.length)
        ctx.addIssue({ code: 'custom', message: 'Duplicate conversation identity' });
  });
export type Entry = z.infer<typeof RegistrySchema>['conversations'][number];
export const Registry = defineDoc<{
  conversations: {
    conversationId: string;
    nativeId: number;
    title: string;
    createdAt: string;
    updatedAt: string;
    archived: boolean;
    project?: { cwd: string; branch: string | null } | null;
    origin?: 'owner' | 'pulse';
    parent?: string;
    backgroundTaskId?: string;
  }[];
}>({
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.conversations',
  version: 1,
  scope: 'session',
  initial: () => ({ conversations: [] }),
});

/** The conversation the owner last selected; a window opens on it. */
export const Selection = defineDoc<{ conversationId: string | null }>({
  checkpointWhen: (_value, _ops, info) => info.deltasSinceBase >= 100,
  kind: 'wivyn.selection',
  version: 1,
  scope: 'session',
  initial: () => ({ conversationId: null }),
});

export function newEntry(conversationId: string, at: number) {
  const now = new Date(at).toISOString();
  return {
    conversationId,
    title: DEFAULT_TITLE,
    createdAt: now,
    updatedAt: now,
    archived: false,
    project: null,
  };
}

export type InputProvenanceKind =
  | 'owner'
  | 'backgroundTask'
  | 'routine'
  | 'pulse'
  | 'delegation'
  | 'internalFeedback';

export type FeedbackExecutionStatus = 'executed' | 'pending' | 'abandoned';

export type DerivedFeedbackRecord = {
  readonly entryId: EntryId;
  readonly data: FeedbackEntryData;
  readonly status?: FeedbackExecutionStatus | undefined;
  readonly continuationEntryId?: EntryId | undefined;
};

export type ClassifiableRequest = {
  readonly requestId: string;
  readonly status: 'pending' | 'answered' | 'failed' | 'cancelled';
  readonly entry: EntryId | undefined;
  readonly answerEntryId?: EntryId | undefined;
  readonly source?: MessageSource | undefined;
  readonly provenance?: InputProvenance | undefined;
};

export type EntryClassification = {
  readonly inputKindByEntry: ReadonlyMap<EntryId, InputProvenanceKind>;
  readonly wireProvenanceByEntry: ReadonlyMap<EntryId, InputProvenance>;
  readonly internalFeedbackEntryIds: ReadonlySet<EntryId>;
  readonly candidateAnswerEntryIds: ReadonlySet<EntryId>;
  readonly supersededAnswerEntryIds: ReadonlySet<EntryId>;
  readonly finalAnswerEntryIds: ReadonlySet<EntryId>;
  readonly feedbackRecords: readonly DerivedFeedbackRecord[];
  readonly abortedReviewAnswerEntryIds: ReadonlySet<EntryId>;
  readonly failedReviewAnswerEntryIds: ReadonlySet<EntryId>;
};

export function taskReportSource(data: unknown): MessageSource | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const record = data as Record<string, unknown>;
  const parsed = MessageSourceSchema.safeParse({
    kind: 'backgroundTask',
    taskId: record.taskId,
    status: record.status,
  });
  return parsed.success ? parsed.data : undefined;
}

export function routineTriggerProvenance(data: unknown): Extract<InputProvenance, { kind: 'routine' }> | undefined {
  if (!data || typeof data !== 'object') return undefined;
  const record = data as Record<string, unknown>;
  const parsed = InputProvenanceSchema.safeParse({
    kind: 'routine',
    automationId: record.automationId,
    runId: record.runId,
    name: record.name,
  });
  return parsed.success && parsed.data.kind === 'routine' ? parsed.data : undefined;
}

/**
 * True when `entry` is a committed non-tool-call, non-aborted, non-error, non-truncated `pi.assistant` entry
 * that can represent a candidate or final answer (not tool-round narration or a partial/aborted response).
 */
export function isCandidateEligibleAssistant(entry: EntryRecord): boolean {
  if (entry.kind !== 'pi.assistant' || !entry.model?.length) return false;
  if (assistantTruncation(entry)) return false;
  let sawAssistant = false;
  for (let i = 0; i < entry.model.length; i++) {
    const msg = entry.model[i]!;
    if (msg.role !== 'assistant') continue;
    sawAssistant = true;
    if (msg.stopReason === 'aborted' || msg.stopReason === 'error' || msg.stopReason === 'length' || msg.stopReason === 'toolUse') {
      return false;
    }
    if (Array.isArray(msg.content)) {
      for (let b = 0; b < msg.content.length; b++) {
        const block = msg.content[b] as { type?: string };
        if (block?.type === 'toolCall') return false;
      }
    }
  }
  return sawAssistant;
}

/**
 * True when `entry` is a `pi.assistant` entry that can enter Pi Durable's `answer()` / `onYield` path
 * (`stopReason: 'stop'`, `stopReason: 'length'`, or `stopReason: 'toolUse'` with zero `toolCall` blocks).
 * Separate from `isCandidateEligibleAssistant`, which governs answer-stage (`candidate` / `final`) tagging.
 */
export function isAnswerPhaseAssistant(entry: EntryRecord): boolean {
  if (entry.kind !== 'pi.assistant' || !entry.model?.length) return false;
  let sawAssistant = false;
  for (let i = 0; i < entry.model.length; i++) {
    const msg = entry.model[i]!;
    if (msg.role !== 'assistant') continue;
    sawAssistant = true;
    if (msg.stopReason === 'stop' || msg.stopReason === 'length') continue;
    if (msg.stopReason === 'toolUse') {
      const hasToolCall =
        Array.isArray(msg.content) &&
        msg.content.some(block => (block as { type?: string } | undefined)?.type === 'toolCall');
      if (!hasToolCall) continue;
    }
    return false;
  }
  return sawAssistant;
}

function hasUserModelMessage(entry: EntryRecord): boolean {
  if (!entry.model?.length) return false;
  for (let i = 0; i < entry.model.length; i++) {
    if (entry.model[i]?.role === 'user') return true;
  }
  return false;
}

/**
 * Sorted unique entry IDs that establish input request boundaries across `entries`: every placed Wivyn-admitted
 * request plus every independently placed Pi `input` submission visible in `entries`. Passive `write` submissions
 * are deliberately excluded so they never truncate an active request's span.
 */
export function requestBoundaryEntries(
  entries: readonly EntryRecord[],
  admitted: readonly { readonly entry: EntryId | undefined }[],
  placedSubmissions?: PlacedSubmissions,
): EntryId[] {
  const ids = new Set<EntryId>();
  for (let i = 0; i < admitted.length; i++) {
    const entryId = admitted[i]!.entry;
    if (entryId !== undefined) ids.add(entryId);
  }
  if (placedSubmissions && placedSubmissions.inputs.size > 0) {
    for (let i = 0; i < entries.length; i++) {
      const id = entries[i]!.id;
      if (placedSubmissions.inputs.has(id)) ids.add(id);
    }
  }
  return [...ids].sort((a, b) => a - b);
}

export function nextBoundaryAfter(boundaries: readonly EntryId[], entryId: EntryId): number {
  for (let i = 0; i < boundaries.length; i++) {
    if (boundaries[i]! > entryId) return boundaries[i]!;
  }
  return Infinity;
}

/**
 * Shared provenance, continuation attribution, and candidate/final answer classifier across transcript projection,
 * search indexing, memory evidence, pulse introspection, delivery replies, and compaction.
 *
 * Never infers provenance from message text or prefixes; relies solely on durable Admissions records, independently
 * verified Pi Durable placed submissions, the durable child/parent registry relationship, custom entry kinds
 * (`wivyn.task-report`, `wivyn.routine-trigger`), display-only `wivyn.feedback` records, Pi Durable
 * `EntryRecord.byTaskId`, `SubmissionRecord.answer`, and `LiveState`.
 */
export function classifyEntries(
  entries: readonly EntryRecord[],
  options?: {
    readonly requests?: readonly ClassifiableRequest[] | undefined;
    readonly live?: LiveState | undefined;
    readonly placedSubmissions?: PlacedSubmissions | undefined;
    readonly isChild?: boolean | undefined;
  },
): EntryClassification {
  const requests = options?.requests;
  const live = options?.live;
  const placedSubmissions = options?.placedSubmissions;
  const isChild = Boolean(options?.isChild);
  const defaultInputKind: InputProvenanceKind = isChild ? 'delegation' : 'owner';
  const admittedByEntry = new Map<EntryId, ClassifiableRequest>();
  if (requests) {
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i]!;
      if (r.entry !== undefined) admittedByEntry.set(r.entry, r);
    }
  }

  const rawFeedbacks: Array<{ entryId: EntryId; data: FeedbackEntryData }> = [];
  const continueFeedbackByGenTask = new Map<number, Array<{ entryId: EntryId; data: FeedbackEntryData }>>();
  const abortedReviewAnswerEntryIds = new Set<EntryId>();
  const failedReviewAnswerEntryIds = new Set<EntryId>();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    if (entry.kind !== FEEDBACK_ENTRY_KIND) continue;
    const parsed = FeedbackEntryDataSchema.safeParse(entry.data);
    if (!parsed.success) continue;
    const data: FeedbackEntryData = {
      producer: parsed.data.producer,
      reviewTaskId: parsed.data.reviewTaskId,
      generationTaskId: parsed.data.generationTaskId,
      conversationId: parsed.data.conversationId,
      delegationRequestId: parsed.data.delegationRequestId,
      runRequestIds: parsed.data.runRequestIds,
      candidateAnswerEntryId: parsed.data.candidateAnswerEntryId,
      decision: parsed.data.decision,
      decidedAt: parsed.data.decidedAt,
      ...(parsed.data.reason !== undefined ? { reason: parsed.data.reason } : {}),
      ...(parsed.data.summary !== undefined ? { summary: parsed.data.summary } : {}),
    };
    const record = { entryId: entry.id, data };
    rawFeedbacks.push(record);
    if (data.decision === 'continue') {
      const list = continueFeedbackByGenTask.get(data.generationTaskId) ?? [];
      list.push(record);
      continueFeedbackByGenTask.set(data.generationTaskId, list);
    } else if (data.decision === 'aborted') {
      abortedReviewAnswerEntryIds.add(data.candidateAnswerEntryId as EntryId);
    } else if (data.decision === 'failed') {
      failedReviewAnswerEntryIds.add(data.candidateAnswerEntryId as EntryId);
    }
  }

  const inputKindByEntry = new Map<EntryId, InputProvenanceKind>();
  const wireProvenanceByEntry = new Map<EntryId, InputProvenance>();
  const internalFeedbackEntryIds = new Set<EntryId>();
  const supersededAnswerEntryIds = new Set<EntryId>();
  const continuationsByGenTask = new Map<number, EntryId[]>();
  const entryById = new Map<EntryId, EntryRecord>();
  const answerAssistantByGenTask = new Map<number, EntryRecord>();

  for (let i = 0; i < entries.length; i++) {
    const entry = entries[i]!;
    entryById.set(entry.id, entry);

    if (isAnswerPhaseAssistant(entry) && entry.byTaskId !== undefined) {
      answerAssistantByGenTask.set(entry.byTaskId as number, entry);
    }

    if (entry.kind === TASK_REPORT_ENTRY_KIND && hasUserModelMessage(entry)) {
      inputKindByEntry.set(entry.id, 'backgroundTask');
      const admitted = admittedByEntry.get(entry.id);
      const prov = taskReportSource(entry.data) ?? admitted?.provenance ?? admitted?.source;
      if (prov) wireProvenanceByEntry.set(entry.id, prov);
    } else if (entry.kind === ROUTINE_TRIGGER_ENTRY_KIND && hasUserModelMessage(entry)) {
      inputKindByEntry.set(entry.id, 'routine');
      const admitted = admittedByEntry.get(entry.id);
      const prov = routineTriggerProvenance(entry.data) ?? admitted?.provenance;
      if (prov) wireProvenanceByEntry.set(entry.id, prov);
    } else if (entry.kind === 'pi.user' && hasUserModelMessage(entry)) {
      const admitted = admittedByEntry.get(entry.id);
      if (admitted) {
        const prov = admitted.provenance ?? admitted.source;
        const kind: InputProvenanceKind = prov ? prov.kind : defaultInputKind;
        inputKindByEntry.set(entry.id, kind);
        if (prov) wireProvenanceByEntry.set(entry.id, prov);
      } else if (placedSubmissions?.inputs.has(entry.id) || placedSubmissions?.writes.has(entry.id)) {
        // Independently verified Pi Durable submission absent from Wivyn's Admissions ledger:
        // never suppress as internalFeedback and never satisfy a feedback continuation match.
        inputKindByEntry.set(entry.id, defaultInputKind);
      } else {
        const byTaskId = entry.byTaskId as number | undefined;
        let matchedFeedbacks: Array<{ entryId: EntryId; data: FeedbackEntryData }> | undefined;
        if (byTaskId !== undefined) {
          const candidates = continueFeedbackByGenTask.get(byTaskId);
          if (candidates?.length) {
            const matching = candidates.filter(fb => fb.data.candidateAnswerEntryId < entry.id);
            if (matching.length > 0) matchedFeedbacks = matching;
          }
        }
        const genAnswer = byTaskId !== undefined ? answerAssistantByGenTask.get(byTaskId) : undefined;
        const structuralMatch = genAnswer !== undefined && genAnswer.id < entry.id;

        if (byTaskId !== undefined && (matchedFeedbacks !== undefined || structuralMatch)) {
          inputKindByEntry.set(entry.id, 'internalFeedback');
          internalFeedbackEntryIds.add(entry.id);
          const list = continuationsByGenTask.get(byTaskId) ?? [];
          list.push(entry.id);
          continuationsByGenTask.set(byTaskId, list);
          if (matchedFeedbacks) {
            for (const fb of matchedFeedbacks) {
              supersededAnswerEntryIds.add(fb.data.candidateAnswerEntryId as EntryId);
            }
          }
          if (structuralMatch && genAnswer) {
            supersededAnswerEntryIds.add(genAnswer.id);
          }
        } else {
          inputKindByEntry.set(entry.id, defaultInputKind);
        }
      }
    }
  }

  const feedbackRecords: DerivedFeedbackRecord[] = rawFeedbacks.map(({ entryId, data }) => {
    if (data.decision !== 'continue') {
      return { entryId, data };
    }
    const conts = continuationsByGenTask.get(data.generationTaskId);
    const continuationEntryId = conts?.find(id => id > data.candidateAnswerEntryId);
    if (continuationEntryId !== undefined) {
      return { entryId, data, status: 'executed', continuationEntryId };
    }
    const liveTaskId = live?.run?.taskId as number | undefined;
    const liveYieldAnswer = live?.run?.yield?.answer as number | undefined;
    if (liveTaskId === data.generationTaskId && liveYieldAnswer === data.candidateAnswerEntryId) {
      return { entryId, data, status: 'pending' };
    }
    return { entryId, data, status: 'abandoned' };
  });

  const candidateAnswerEntryIds = new Set<EntryId>();
  for (const id of supersededAnswerEntryIds) {
    const cand = entryById.get(id);
    if (!cand || isCandidateEligibleAssistant(cand)) {
      candidateAnswerEntryIds.add(id);
    }
  }
  for (const id of abortedReviewAnswerEntryIds) {
    const cand = entryById.get(id);
    if (!cand || isCandidateEligibleAssistant(cand)) {
      candidateAnswerEntryIds.add(id);
    }
  }
  for (const id of failedReviewAnswerEntryIds) {
    const cand = entryById.get(id);
    if (!cand || isCandidateEligibleAssistant(cand)) {
      candidateAnswerEntryIds.add(id);
    }
  }
  if (requests && requests.length > 0) {
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i]!;
      if ((r.status === 'failed' || r.status === 'cancelled') && r.answerEntryId !== undefined) {
        const cand = entryById.get(r.answerEntryId);
        if (cand && isCandidateEligibleAssistant(cand)) {
          candidateAnswerEntryIds.add(r.answerEntryId);
        }
      }
    }
  }
  const liveYieldAnswer = live?.run?.yield?.answer;
  if (liveYieldAnswer !== undefined) {
    supersededAnswerEntryIds.add(liveYieldAnswer);
    const liveCandidate = entryById.get(liveYieldAnswer);
    if (liveCandidate && isCandidateEligibleAssistant(liveCandidate)) {
      candidateAnswerEntryIds.add(liveYieldAnswer);
    }
  }

  const finalAnswerEntryIds = new Set<EntryId>();
  const explicitFinalIds = new Set<EntryId>();
  const placedWithoutExplicitAnswer: EntryId[] = [];

  if (requests && requests.length > 0) {
    for (let i = 0; i < requests.length; i++) {
      const r = requests[i]!;
      if (r.entry === undefined || r.status !== 'answered') continue;
      if (r.answerEntryId !== undefined) {
        explicitFinalIds.add(r.answerEntryId);
      } else {
        placedWithoutExplicitAnswer.push(r.entry);
      }
    }
  }

  // Resolve direct Pi input settlement independently of Admissions (for visible placed inputs).
  if (placedSubmissions && placedSubmissions.inputs.size > 0) {
    for (let i = 0; i < entries.length; i++) {
      const entryId = entries[i]!.id;
      if (admittedByEntry.has(entryId)) continue;
      const sub = placedSubmissions.inputs.get(entryId);
      if (sub?.status === 'done' && sub.answer !== undefined) {
        explicitFinalIds.add(sub.answer);
      }
    }
  }

  for (const id of explicitFinalIds) {
    const entry = entryById.get(id);
    if (
      entry &&
      isCandidateEligibleAssistant(entry) &&
      !candidateAnswerEntryIds.has(id) &&
      !supersededAnswerEntryIds.has(id) &&
      !abortedReviewAnswerEntryIds.has(id) &&
      !failedReviewAnswerEntryIds.has(id)
    ) {
      finalAnswerEntryIds.add(id);
    }
  }

  if (placedWithoutExplicitAnswer.length > 0) {
    // Documented legacy fallback: pre-M3 inherited answered requests lacking persisted `inherited.answer`.
    const boundaries = requestBoundaryEntries(entries, requests ?? [], placedSubmissions);
    for (const reqEntry of placedWithoutExplicitAnswer) {
      const nextEntry = nextBoundaryAfter(boundaries, reqEntry);
      let lastEligible: EntryId | undefined;
      for (let ei = 0; ei < entries.length; ei++) {
        const entry = entries[ei]!;
        if (entry.id < reqEntry) continue;
        if (entry.id >= nextEntry) break;
        if (
          isCandidateEligibleAssistant(entry) &&
          !candidateAnswerEntryIds.has(entry.id) &&
          !supersededAnswerEntryIds.has(entry.id)
        ) {
          lastEligible = entry.id;
        }
      }
      if (lastEligible !== undefined) {
        finalAnswerEntryIds.add(lastEligible);
      }
    }
  }

  return {
    inputKindByEntry,
    wireProvenanceByEntry,
    internalFeedbackEntryIds,
    candidateAnswerEntryIds,
    supersededAnswerEntryIds,
    finalAnswerEntryIds,
    feedbackRecords,
    abortedReviewAnswerEntryIds,
    failedReviewAnswerEntryIds,
  };
}
