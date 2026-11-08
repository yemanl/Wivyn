import { z } from 'zod';
import { defineContract } from '../contract.js';
import { ConversationIdSchema } from '../conversation.js';

export const REVIEW_LIMITS = { files: 1000, paths: 200, path: 4096, diff: 200_000, message: 5000, detail: 2000 } as const;

/** How a file differs: in the index from the last commit (`staged`), or in the work tree from the index (`unstaged`). */
export const ReviewChangeSchema = z.enum(['added', 'modified', 'deleted', 'renamed', 'copied', 'typechange', 'untracked', 'conflicted']);
export type ReviewChange = z.infer<typeof ReviewChangeSchema>;

/** A path relative to the repository's top level, as Git names it. */
export const ReviewPathSchema = z.string().min(1).max(REVIEW_LIMITS.path);

/** One changed file: its path, the path it was renamed or copied from, and how it differs staged and unstaged. */
export const ReviewFileSchema = z.strictObject({
  path: ReviewPathSchema,
  from: ReviewPathSchema.nullable(),
  staged: ReviewChangeSchema.nullable(),
  unstaged: ReviewChangeSchema.nullable(),
});
export type ReviewFile = z.infer<typeof ReviewFileSchema>;

/**
 * The project's repository: its top level, the branch (null when detached), its upstream and how far the branch is
 * ahead and behind it, and the changed files (at most `REVIEW_LIMITS.files`; `truncated` says there were more).
 * `no_project`: the conversation has no project folder. `not_git`: the folder is in no Git repository.
 */
export const ReviewStatusSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('no_project') }),
  z.strictObject({ kind: z.literal('not_git'), cwd: z.string() }),
  z.strictObject({
    kind: z.literal('repository'), root: z.string(), branch: z.string().nullable(), upstream: z.string().nullable(),
    ahead: z.number().int().nonnegative(), behind: z.number().int().nonnegative(), files: z.array(ReviewFileSchema).max(REVIEW_LIMITS.files), truncated: z.boolean(),
  }),
]);
export type ReviewStatus = z.infer<typeof ReviewStatusSchema>;

/** A file's diff in Wivyn's line format (`-3 old`, `+3 new`, ` 4 same`, `...` between hunks), as the trace shows it. */
export const ReviewDiffSchema = z.strictObject({ path: ReviewPathSchema, staged: z.boolean(), diff: z.string().max(REVIEW_LIMITS.diff), binary: z.boolean(), truncated: z.boolean() });
export type ReviewDiff = z.infer<typeof ReviewDiffSchema>;

/**
 * Why a commit or push did not happen, with Git's own words in `detail`. `nothing_staged`, `conflicted`, `identity` (no
 * user.name or user.email), `detached` (no branch to push), `no_remote`, `rejected` (the remote has commits this branch
 * lacks), `auth`, `network`, `timeout`, `failed` (anything else, such as a hook that refused).
 */
export const ReviewFailureSchema = z.enum(['nothing_staged', 'conflicted', 'identity', 'detached', 'no_remote', 'rejected', 'auth', 'network', 'timeout', 'failed']);
export type ReviewFailure = z.infer<typeof ReviewFailureSchema>;
const FailedSchema = z.strictObject({ ok: z.literal(false), reason: ReviewFailureSchema, detail: z.string().max(REVIEW_LIMITS.detail) });

export const ReviewCommitSchema = z.discriminatedUnion('ok', [z.strictObject({ ok: z.literal(true), commit: z.string().regex(/^[0-9a-f]{7,64}$/), summary: z.string() }), FailedSchema]);
export type ReviewCommit = z.infer<typeof ReviewCommitSchema>;
export const ReviewPushSchema = z.discriminatedUnion('ok', [z.strictObject({ ok: z.literal(true), remote: z.string(), branch: z.string() }), FailedSchema]);
export type ReviewPush = z.infer<typeof ReviewPushSchema>;

const conversation = { conversationId: ConversationIdSchema };
const PathsSchema = z.strictObject({ ...conversation, paths: z.array(ReviewPathSchema).min(1).max(REVIEW_LIMITS.paths) });

/**
 * Review, the last mile of coding: the changes in a conversation's project repository, staged, discarded, committed and
 * pushed. Every method runs Git in that repository only, and `stage`, `unstage` and `discard` take only paths `status`
 * lists, refusing any other (`unknown_path`). `discard` throws away the work tree's changes to a file: back to the
 * index, or deleted when untracked. `draft` writes a commit message for what is staged with the default model.
 * Errors: `unknown_conversation`, `no_project`, `not_git`, `unknown_path`, `nothing_staged`, `no_model`, `git_failed`.
 */
export const review = defineContract({
  name: 'review',
  methods: {
    status: { input: z.strictObject(conversation), output: ReviewStatusSchema },
    diff: { input: z.strictObject({ ...conversation, path: ReviewPathSchema, staged: z.boolean() }), output: ReviewDiffSchema },
    stage: { input: PathsSchema, output: ReviewStatusSchema },
    unstage: { input: PathsSchema, output: ReviewStatusSchema },
    discard: { input: PathsSchema, output: ReviewStatusSchema },
    commit: { input: z.strictObject({ ...conversation, message: z.string().trim().min(1).max(REVIEW_LIMITS.message) }), output: ReviewCommitSchema },
    push: { input: z.strictObject(conversation), output: ReviewPushSchema },
    draft: { input: z.strictObject(conversation), output: z.strictObject({ message: z.string().min(1).max(REVIEW_LIMITS.message) }) },
  },
});
