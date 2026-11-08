import { ConversationMetadataSchema, implement, rewind } from '@wivyn/accord';
import { conversations, wait } from '../state';

const REWOUND = [['/Users/preview/notes/src/words.ts', 'restore'], ['/Users/preview/notes/src/words.test.ts', 'restore'], ['/Users/preview/notes/src/blank.ts', 'delete']] as const;

// Going back to before any settled message: two files put back, one deleted, one that cannot be.
export default implement(rewind, {
  async preview() {
    await wait(300);
    return { turns: 2, files: REWOUND.map(([path, action]) => ({ path, action })), missed: ['/Users/preview/notes/assets/cover.png'], incomplete: true };
  },
  async rewind({ conversationId, files, conversation }) {
    await wait(400);
    let forked: string | null = null;
    if (conversation) {
      const source = conversations.find(item => item.conversationId === conversationId);
      const now = new Date().toISOString();
      const entry = ConversationMetadataSchema.parse({ conversationId: crypto.randomUUID(), title: `${source?.title ?? '对话'}（回退）`, createdAt: now, updatedAt: now, archived: false });
      conversations.push(entry);
      forked = entry.conversationId;
    }
    return { restored: files ? REWOUND.map(([path]) => path) : [], failed: [], conversationId: forked };
  },
});
