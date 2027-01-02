import type { Conversation, EntryRecord, Submission as DurableSubmission, Tx } from '@earendil-works/pi-durable';
import type { Admission, ConversationMetadata, SubmissionSchema, Turn } from '@wivyn/protocol';
import type { z } from 'zod';
import type { EvidenceTurn } from '../../runtime/mind.js';
import type { TurnCompletionEvidence } from './evidence.js';
import type { DerivedFeedbackRecord, EntryClassification } from './registry.js';

export type { TurnCompletionEvidence };
import type { ConversationMessage, TruncationKind } from './transcript.js';

export type SubmissionInput = z.input<typeof SubmissionSchema>;

export type RequestToolResult = {
  readonly callId: string;
  readonly name: string;
  readonly isError: boolean;
  readonly output: string;
  readonly details: unknown;
  readonly inAnswerRound?: boolean;
};

export type RequestResult = {
  readonly requestId: string;
  readonly status: Turn['status'];
  readonly reply: string;
  readonly finalAnswer?: string;
  readonly toolResults: readonly RequestToolResult[];
  readonly truncation?: TruncationKind;
};

export type WorkingActivity = {
  origin: 'owner' | 'pulse';
  ownerMessage?: boolean;
  requestId?: string;
  routine?: boolean;
};

export type InternalReportContributor = {
  taskId: string;
  status: 'finished' | 'failed';
};

export type InternalReportMeta = {
  taskId: string;
  status: 'finished' | 'failed';
  kind: string;
  description: string;
  contributors?: InternalReportContributor[];
};

export type RoutineMeta = {
  readonly automationId: string;
  readonly runId: string;
  readonly name: string;
};

export type FeedbackDecision = 'continue' | 'accept' | 'aborted' | 'failed';

export type FeedbackEntryData = {
  producer: string;
  reviewTaskId: number;
  generationTaskId: number;
  conversationId: string;
  delegationRequestId: string | null;
  runRequestIds: string[];
  candidateAnswerEntryId: number;
  decision: FeedbackDecision;
  decidedAt: number;
  reason?: string;
  summary?: string;
};

export type LegacyReportLookup = {
  readonly conversationId: string;
  readonly requestId: string;
  readonly message: string;
  readonly images?: number | undefined;
  readonly files?: readonly string[] | undefined;
  readonly mode?: 'followUp' | 'steer' | undefined;
  readonly inherited?: boolean | undefined;
};

export type SettledRun = {
  at: number;
  requestId: string;
  entry: number;
  throughEntry: number;
  text: string;
  tokens: number;
  owner: string;
  wivyn: string;
  attachments: boolean;
  origin: 'owner' | 'pulse' | 'backgroundTask' | 'routine';
};

export type ActiveRunPlacedInput = {
  readonly requestId: string;
  readonly entryId: number;
  readonly message: string;
  readonly origin: 'owner' | 'pulse' | 'backgroundTask' | 'routine';
  readonly mode?: 'followUp' | 'steer' | undefined;
};

export type ActiveRunInputs = {
  readonly rootConversationId: string;
  readonly rootOrigin: 'owner' | 'pulse';
  /** Placed inputs belonging to the executing run, ordered chronologically by committed `entryId` ascending. */
  readonly placedInputs: readonly ActiveRunPlacedInput[];
  /** Original (earliest placed) input of the executing run, if any. */
  readonly originalInput?: ActiveRunPlacedInput | undefined;
  /** Latest placed input of the executing run (e.g. a placed steer), if any. */
  readonly latestInput?: ActiveRunPlacedInput | undefined;
};

/** What other Modules get from `use('conversations')`. */
export type ConversationsApi = {
  /** The Pi Durable conversation behind a public ID, a child's too; `unknown_conversation` otherwise. */
  resolve(conversationId: string): Promise<Conversation>;
  /** The public ID of a Pi Durable conversation; undefined for one that is not registered. */
  idOf(native: Conversation['id']): Promise<string | undefined>;
  /** Creation timestamp (ms) of a registered conversation; undefined if not found. */
  createdAtOf(native: Conversation['id']): Promise<number | undefined>;
  /**
   * The public ID of the owner's conversation a Pi Durable conversation works for: its own, or a child's top parent's,
   * so what a subagent leaves running shows where the owner looks. Undefined for one that is not registered.
   */
  rootOf(native: Conversation['id']): Promise<string | undefined>;
  /**
   * Attribution for an active tool call in `native`: the root owner conversation, the child conversation (when running
   * inside a subagent), and the root conversation's currently active `requestId` (if one is running).
   */
  activeTurnOf(
    native: Conversation['id'],
    options?: { taskId?: number | undefined; workspace?: boolean },
  ): Promise<
    | {
        rootConversationId: string;
        childConversationId?: string | undefined;
        rootRequestId?: string | undefined;
        origin?: 'owner' | 'pulse' | 'backgroundTask' | 'routine' | 'internalFeedback';
        routine?: { automationId: string; runId: string; name: string } | undefined;
        report?:
          | {
              taskId: string;
              status: 'finished' | 'failed';
              contributors?: readonly InternalReportContributor[] | undefined;
            }
          | undefined;
      }
    | undefined
  >;
  /**
   * Resolves the executing run's placed inputs and committed entry IDs in one bounded operation using
   * `LiveDoc`, submission records, and the admissions ledger without scanning historical conversation entries.
   * Returns `undefined` for unregistered or child conversations.
   */
  activeRunInputs(native: Conversation['id']): Promise<ActiveRunInputs | undefined>;
  /**
   * Verified M3 provenance for an active tool call or task in `native`, distinguishing `owner`, `routine`,
   * `backgroundTask`, `pulse`, `internalFeedback` (`onYield` continuation), and `delegation` (child subagent).
   */
  provenanceOf(
    native: Conversation['id'],
    taskId?: number,
  ): Promise<
    | {
        provenance: 'owner' | 'pulse' | 'backgroundTask' | 'routine' | 'internalFeedback' | 'delegation';
        rootConversationId: string;
        childConversationId?: string | undefined;
        rootRequestId?: string | undefined;
        routine?: { automationId: string; runId: string; name: string } | undefined;
        report?:
          | {
              taskId: string;
              status: 'finished' | 'failed';
              contributors?: readonly InternalReportContributor[] | undefined;
            }
          | undefined;
      }
    | undefined
  >;
  /** Public IDs of direct child conversations registered under `parentConversationId`. */
  childrenOf(parentConversationId: string): Promise<string[]>;
  /** The public metadata of every conversation of the owner's, the archived ones included; children are not listed. */
  list(): Promise<ConversationMetadata[]>;
  /** Create (or idempotently return) an owner conversation visible in `conversations.list()`. */
  create(input: {
    conversationId: string;
    cwd?: string | undefined;
    title?: string | undefined;
  }): Promise<ConversationMetadata>;
  /** Admit and submit an owner turn through the durable Admissions ledger (idempotent by `requestId`). */
  submit(input: SubmissionInput): Promise<Admission>;
  /**
   * Internal-only: idempotently admit and submit a background task report into an owner conversation with
   * `whenBusy: 'followUp'` and `onAbort: 'keep'`, without emitting duplicate working notifications on retries.
   * When `legacyMessage` is provided, a confirmed pre-upgrade admission matching that legacy text is reconciled
   * in place without resubmitting.
   */
  admitInternalReport(input: {
    conversationId: string;
    requestId: string;
    message: string;
    report: InternalReportMeta;
    legacyMessage?: string | undefined;
  }): Promise<Admission>;
  /**
   * Internal-only: idempotently admit and submit a routine (automation) trigger with durable `origin: 'routine'`
   * provenance and custom `wivyn.routine-trigger` entry kind. Never exposed on the public wire contract, never
   * invokes `firstMessageListeners` or owner-speech input contributions.
   */
  admitRoutineTrigger(input: {
    conversationId: string;
    requestId: string;
    message: string;
    routine: RoutineMeta;
    mode?: 'followUp' | 'steer' | undefined;
  }): Promise<Admission>;
  /**
   * Durable internal feedback records (`wivyn.feedback`) for a conversation, with execution status derived from
   * committed entries and live state (`executed` with `continuationEntryId`, `pending`, or `abandoned`).
   */
  feedbackRecords(conversationId: string): Promise<readonly DerivedFeedbackRecord[]>;
  /**
   * Classify the complete durable history of a native Pi Durable conversation using its Admissions ledger,
   * independently verified Pi submissions, and live state. Returns `undefined` when the conversation cannot be
   * resolved so callers can fall back conservatively without asserting owner authorship.
   */
  classifyNativeConversation(
    nativeId: Conversation['id'],
  ): Promise<
    { readonly classification: EntryClassification; readonly allEntries: readonly EntryRecord[] } | undefined
  >;
  /**
   * Returns true if the settled answer for `requestId` ended via an aborted `onYield` review or aborted run-end
   * cut (`decision: 'aborted'` or terminal generation outcome `'aborted'`), so notification consumers never
   * announce unverified aborted reviews as completed.
   */
  wasReviewAborted(conversationId: string, requestId: string): Promise<boolean>;
  /**
   * Structured per-turn completion evidence (edits, verifications, staleness, consulted sources,
   * unresolved asks, subagent conflicts, and detected gaps) for `requestId`.
   */
  completionEvidence(conversationId: string, requestId: string): Promise<TurnCompletionEvidence | undefined>;
  /**
   * The latest placed turn of a conversation ordered by committed entry ID (falling back to the last admitted
   * turn when none is placed), so notification consumers select by placement order rather than admission order.
   */
  latestPlacedTurn(conversationId: string): Promise<Turn | undefined>;
  /**
   * Internal-only: upgrade existing legacy background task report admissions in place (both the original
   * owner conversation and any pre-upgrade forks holding inherited admissions) without submitting or enabling
   * scheduling. Returns the public IDs of any upgraded conversations.
   */
  reconcileLegacyReport(input: {
    conversationId: string;
    requestId: string;
    legacyMessage: string;
    report: InternalReportMeta;
  }): Promise<string[]>;
  /** Find a registered background child conversation by its `backgroundTaskId`. */
  findBackgroundChild(
    backgroundTaskId: string,
  ): Promise<{ nativeId: Conversation['id']; conversationId: string } | undefined>;
  /**
   * Resolves `true` once all pre-resume barriers (e.g. stopped background child cleanup) have succeeded,
   * or `false` if Core is stopping before they succeed. Never enables Pi Durable scheduling.
   */
  waitForPreResume(): Promise<boolean>;
  /**
   * Runs or awaits pre-resume barriers without enabling scheduling. Returns `true` when all pre-resume
   * cleanup has succeeded, or `false` if stopped or a pre-resume hook failed.
   */
  ensurePreResume(): Promise<boolean>;
  /** Resolves once the initial start-up admission recovery attempt has settled (or immediately if stopped). */
  recovered(): Promise<void>;
  /**
   * Ensures admission recovery (including pre-resume hooks and `harness().resume()`) has completed. Safe to call
   * repeatedly; serialized in-process. Returns false if stopped, models are not ready, or a pre-resume hook failed.
   */
  ensureRecovered(): Promise<boolean>;
  /** Called when deferred or retried recovery completes and enables scheduling. Returns an unsubscribe function. */
  onRecovered(listener: () => void): () => void;
  /** Reacquire the Pi Durable submission handle for an admitted request, if submitted. */
  submission(conversationId: string, requestId: string): Promise<DurableSubmission | undefined>;
  /** Read status, reply text, and structured tool results scoped strictly to `requestId`. */
  requestResult(conversationId: string, requestId: string): Promise<RequestResult>;
  exploration(input: { conversationId: string; cwd: string; title: string }): Promise<Conversation>;
  appendExploration(input: {
    conversationId: string;
    requestId: string;
    message: string;
  }): ReturnType<Conversation['submit']>;
  projectDirectories(): Promise<readonly string[]>;
  promote(conversationId: string): Promise<ConversationMetadata>;
  projectDirectory(path: string): Promise<string>;
  restoreChildProject(native: number, cwd: string): Promise<void>;
  workspaces(options?: { includeChildren?: boolean }): Promise<(ConversationMetadata & { origin?: 'owner' | 'pulse' })[]>;
  ownerWorkspaces(): Promise<ConversationMetadata[]>;
  /**
   * The owner's and Wivyn's messages in the entries after `after`, oldest first, and the last entry read, so an index
   * reads only what is new. Tool calls, their output and reasoning are left out.
   */
  messages(
    conversationId: string,
    after?: number,
  ): Promise<{ messages: ConversationMessage[]; last: number | undefined }>;
  /** The public ID of every conversation of the owner's; read inside `tx` when given, so a check and a write share one commit. */
  ids(tx?: Tx, options?: { includeExploration?: boolean }): Promise<string[]>;
  /** The conversation's admitted request IDs, oldest first. */
  requestIds(conversationId: string): Promise<string[]>;
  /** The conversation's turns, oldest first: each admitted message and how it settled. */
  turns(conversationId: string): Promise<Turn[]>;
  /** Root mind work ranges from durable admissions; inherited turns are already accounted for. */
  settledRuns(conversationId: string): Promise<SettledRun[]>;
  /** The active context boundary changes after compaction/context edits, clearing per-context mind exclusions. */
  inputState(conversationId: string): Promise<{ root: boolean; epoch: number }>;
  evidenceTurns(conversationId: string): Promise<readonly EvidenceTurn[]>;
  isOwnerRequest(conversationId: string, requestId: string): Promise<boolean>;
  requestEntry(conversationId: string, requestId: string): Promise<number | undefined>;
  /**
   * Verifies that `conversationId` can be forked at `requestId` right now (`unknown_conversation`, `unknown_request`,
   * or `conversation_busy` otherwise). Shared with `rewind` so journals are never written for unforkable targets.
   */
  assertForkable(conversationId: string, requestId: string): Promise<void>;
  /**
   * The request IDs that an exclusive fork (rewind) before `requestId` would undo, derived from placed entry order
   * so out-of-order steers and queued follow-ups stay consistent with the forked history.
   */
  undoneRequestIds(conversationId: string, requestId: string): Promise<string[]>;
  /**
   * A new conversation of the owner's, titled `title`, with this one's history up to just before `requestId`'s
   * message: the turns before it, as they settled, its agent and project, and every conversation document as its
   * definition forks. This conversation stays as it is. Refused while a turn of it is pending.
   */
  fork(conversationId: string, requestId: string, title: string): Promise<ConversationMetadata>;
  /**
   * Runs `operation` inside the same exclusive mutation queue that serializes `submit`, `update` and `fork`, so
   * `rewind.apply` can validate, restore files and publish its fork without concurrent submissions interleaving.
   */
  withMutationLock<T>(operation: () => Promise<T>): Promise<T>;
  /**
   * Forks `conversationId` before `requestId` while the caller ALREADY holds `withMutationLock`. Optionally pins
   * `forkConversationId` for idempotent crash-recovery replay and selects the forked conversation.
   */
  forkUnlocked(options: {
    conversationId: string;
    requestId: string;
    title: string;
    forkConversationId?: string | undefined;
    select?: boolean | undefined;
  }): Promise<ConversationMetadata>;
  /** Whether `conversationId` (or any of its subagents) currently has a running foreground task. */
  isWorking(conversationId: string): boolean;
  /**
   * Register a child conversation created in `tx`: gives it its own ledger with the opening message and records it
   * under `parent` so `snapshot` can read it and `list` leaves it out. Idempotent on `native`.
   */
  child(
    tx: Tx,
    native: Conversation['id'],
    input: {
      parent: string;
      title: string;
      requestId: string;
      message: string;
      backgroundTaskId?: string | undefined;
      projectCwd?: string | null;
    },
  ): Promise<string>;
  /**
   * Append a follow-up request to a child conversation's Admissions ledger (idempotent on `requestId`),
   * so `requestResult` and transcript projections track multi-turn subagent interactions cleanly.
   */
  appendChildRequest(
    conversationId: string,
    input: { requestId: string; message: string },
  ): Promise<void>;
  /** Name an untitled conversation; no-op once the owner or a title has named it. */
  nameIfUntitled(conversationId: string, title: string): Promise<void>;
  /** Called when an untitled conversation gets its first message. Returns an unsubscribe function. */
  onFirstMessage(listener: (conversationId: string, message: string) => void): () => void;
  /** Called when an owner conversation starts or stops working. Returns an unsubscribe function. */
  onWorking(
    listener: (conversationId: string, working: boolean, activity?: WorkingActivity) => void,
  ): () => void;
};

declare module '../../runtime/module.js' {
  interface ContributionPoints {
    /**
     * Non-resuming cleanup barriers that MUST complete while Pi Durable scheduling is paused before any
     * scheduling-enabled operation (forgetting edits, exploration aborts, submissions, cancels, resume) runs.
     */
    'conversations.preResume': () => Promise<void>;
    /** Run before pending turns are resumed on start-up, after all pre-resume barriers have succeeded. */
    'conversations.recovery': () => Promise<void>;
    /**
     * Synchronous on-demand resolver identifying unmigrated legacy background task report admissions from
     * verified task-ledger linkage, so queue controls and projections never misclassify them during delayed
     * or failed migration.
     */
    'conversations.legacyReport': (lookup: LegacyReportLookup) => InternalReportMeta | undefined;
  }
  interface ModuleApis {
    conversations: ConversationsApi;
  }
}
