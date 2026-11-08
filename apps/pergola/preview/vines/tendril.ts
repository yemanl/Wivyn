import { implement, tendril } from '@wivyn/accord';
import { conversations, PROJECT, selection } from '../state';

const FILES = ['README.md', 'package.json', 'src/words.ts', 'src/words.test.ts', 'src/summary.ts', 'src/legacy/count.ts', 'notes/plan.md', 'notes/reading-2026-11.md'];

/** The project's files to mention, by substring; a conversation without a project has none. */
export default implement(tendril, {
  async files({ conversationId, query }) {
    const root = conversations.find(item => item.conversationId === conversationId)?.project?.cwd ?? (conversationId === selection.current ? PROJECT : null);
    return { root, files: root ? FILES.filter(path => path.toLowerCase().includes(query.toLowerCase())) : [] };
  },
});
