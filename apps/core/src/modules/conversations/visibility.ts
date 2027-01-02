import type { Conversation } from '@earendil-works/pi-durable';
import { type ConversationMetadata, ConversationMetadataSchema, ModuleError } from '@wivyn/protocol';
import { BACKGROUND_CONTEXT as context, type ModuleContext } from '../../runtime/module.js';
import { type Entry, Registry, RegistrySchema } from './registry.js';

/** Promotion changes owner visibility but preserves task ownership and Pi recovery semantics. */
export function conversationVisibility(ctx: ModuleContext) {
  const harness = () => ctx.harness();
  const registry = async () => RegistrySchema.parse(await harness().snapshot(Registry, context));
  const promotedIds = () => ctx.has('task') ? ctx.use('task').promotedIds() : new Set<string>();
  const publicEntry = ({
    nativeId: _nativeId,
    parent: _parent,
    origin: _origin,
    backgroundTaskId: _backgroundTaskId,
    ...entry
  }: Entry) => ConversationMetadataSchema.parse(entry);
  async function visible() {
    const ids = promotedIds();
    return (await registry()).conversations.filter(entry =>
      entry.origin !== 'pulse' && (!entry.parent || ids.has(entry.conversationId)));
  }
  const roots = async () => (await registry()).conversations.filter(entry => !entry.parent);
  const owned = async () => (await roots()).filter(entry => entry.origin !== 'pulse');

  let workspaceCursor = 0;
  const ownerWorkspaceIndices: number[] = [];
  async function ownerWorkspaces(): Promise<ConversationMetadata[]> {
    const index = await harness().snapshot(Registry, context);
    if (!index) throw new Error('missing_conversation_registry');
    // Registry entries are append-only; activity changes only the existing row's fields.
    for (; workspaceCursor < index.conversations.length; workspaceCursor++) {
      const entry = index.conversations[workspaceCursor]!;
      if (!entry.parent && entry.origin !== 'pulse') ownerWorkspaceIndices.push(workspaceCursor);
    }
    return ownerWorkspaceIndices.flatMap(i => {
      const entry = index.conversations[i]!;
      if (entry.parent || entry.origin === 'pulse') return [];
      const {
        nativeId: _nativeId,
        parent: _parent,
        origin: _origin,
        backgroundTaskId: _backgroundTaskId,
        ...metadata
      } = entry;
      return [ConversationMetadataSchema.parse(metadata)];
    });
  }

  async function find(conversationId: string, children = false) {
    const entry = (await registry()).conversations.find(
      item => item.conversationId === conversationId && (children || !item.parent || promotedIds().has(item.conversationId)),
    );
    if (!entry) throw new ModuleError('unknown_conversation');
    const conversation = await harness().conversation(entry.nativeId as Conversation['id'], context);
    if (!conversation) throw new Error('missing_native_conversation');
    return { entry, conversation };
  }

  async function workspaces(options?: { includeChildren?: boolean }) {
    const ids = promotedIds();
    return (await registry()).conversations
      .filter(entry => options?.includeChildren || !entry.parent || ids.has(entry.conversationId))
      .map(entry => ({
        ...publicEntry(entry),
        ...(entry.origin ? { origin: entry.origin } : {}),
      }));
  }

  async function restoreChildProject(native: number, cwd: string) {
    await harness().commit(async tx => {
      const entry = (await tx.doc(Registry)).conversations.find(item => item.nativeId === native);
      if (entry?.backgroundTaskId && !entry.project) entry.project = { cwd, branch: null };
    }, context);
  }

  return { registry, promotedIds, publicEntry, visible, roots, owned, ownerWorkspaces, workspaces, find, restoreChildProject };
}
