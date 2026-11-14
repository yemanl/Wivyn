import { z } from 'zod';
import { defineContract } from '../wire/contract.js';
import { ConversationIdSchema } from './conversations/schemas.js';
import { ChangesetIdSchema, EdgeViewSchema, EvidenceViewSchema, MindCursorSchema, MindIdSchema, NodeKindSchema, NodeSummarySchema, NodeViewSchema } from './mind.js';
const SnippetSchema = z.string().max(600);

/** A paragraph of a memory file that matched: the file and the line the paragraph starts on. */
export const MemoryHitSchema = z.strictObject({ path: z.string().max(4096), line: z.number().int().positive(), snippet: SnippetSchema });
/** A message of a past conversation that matched. */
export const SessionHitSchema = z.strictObject({
  conversationId: ConversationIdSchema, title: z.string().max(200), project: z.string().max(4096).nullable(),
  role: z.enum(['owner', 'wivyn']), at: z.iso.datetime(), snippet: SnippetSchema,
});
const PathSchema = z.string().min(1).max(4096);

/**
 * One memory file: its absolute path, its kind, its name in that kind (the file name, a project's folder, or a note's
 * day), the project directory a project memory belongs to when known, and its size and time; `modified` is null for a
 * file not written yet.
 */
export const MemoryFileSchema = z.strictObject({
  path: PathSchema,
  kind: z.enum(['user', 'memory', 'project', 'note', 'vesper']),
  name: z.string().max(200),
  project: PathSchema.nullable(),
  size: z.number().int().nonnegative(),
  modified: z.iso.datetime().nullable(),
});
export type MemoryFile = z.infer<typeof MemoryFileSchema>;

/** A hit as a Module builds it, before the contract checks it. */
export type MemoryHit = z.input<typeof MemoryHitSchema>;
export type SessionHit = z.input<typeof SessionHitSchema>;

/**
 * Memory, memory as files (ADR-0018). `files` lists every memory file, including the curated ones not written yet;
 * `read`, `write` and `remove` take only a memory file's absolute path and refuse any other path, `..` and symbolic
 * links (`not_memory_file`, `symbolic_link`). `search` looks through the memory files and past conversations by
 * substring, as Wivyn's `memory_search` and `session_search` do; `project` keeps conversations in that directory only.
 * `changed` says a memory file changed, whoever changed it.
 */
export const memory = defineContract({
  name: 'memory',
  methods: {
    nodes: {
      input: z.strictObject({ query: z.string().trim().min(1).max(200).optional(), kind: NodeKindSchema.optional(), scope: z.string().max(4096).optional(), cursor: MindCursorSchema.optional() }),
      output: z.strictObject({ nodes: z.array(NodeSummarySchema).max(100), next: MindCursorSchema.nullable() }),
    },
    node: {
      input: z.strictObject({ id: MindIdSchema }),
      output: z.strictObject({ node: NodeViewSchema, edges: z.array(EdgeViewSchema).max(2_000), evidence: z.array(EvidenceViewSchema).max(1_000) }),
    },
    revise: {
      input: z.strictObject({ id: MindIdSchema, title: z.string().min(1).max(500).optional(), content: z.string().min(1).max(100_000).optional(), whenToRecall: z.string().min(1).max(2_000).optional() }).refine(value => value.title !== undefined || value.content !== undefined || value.whenToRecall !== undefined),
      output: ChangesetIdSchema,
    },
    forget: { input: z.strictObject({ id: MindIdSchema }), output: ChangesetIdSchema },
    files: { input: z.strictObject({}), output: z.strictObject({ files: z.array(MemoryFileSchema).max(2_000) }) },
    read: { input: z.strictObject({ path: PathSchema }), output: z.strictObject({ path: PathSchema, text: z.string().max(1_048_576) }) },
    write: { input: z.strictObject({ path: PathSchema, text: z.string().max(262_144) }), output: z.null() },
    remove: { input: z.strictObject({ path: PathSchema }), output: z.null() },
    search: {
      input: z.strictObject({ query: z.string().trim().min(1).max(200), project: z.string().max(4096).optional() }),
      output: z.strictObject({ memory: z.array(MemoryHitSchema).max(50), sessions: z.array(SessionHitSchema).max(50) }),
    },
  },
  events: {
    /** A memory file was written, changed or removed, by Wivyn, Vesper, the owner or any other program. */
    changed: z.strictObject({}),
  },
});
