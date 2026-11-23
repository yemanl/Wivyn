import type { DatabaseSync } from 'node:sqlite';
import type { ModuleContext } from '../../runtime/module.js';
export const WORKSPACE_ACTIVITY_SCHEMA = `CREATE TABLE workspace_activity(
 conversation_id TEXT PRIMARY KEY,title TEXT NOT NULL,cwd TEXT,last_owner_at INTEGER,last_wivyn_at INTEGER
);`;
export function workspaceActivity(db: DatabaseSync, ctx: ModuleContext) {
  let unsubscribe = () => {};
  let updates = Promise.resolve();
  const roots = async () => (await ctx.use('conversations').ownerWorkspaces()).filter(row => !row.archived);
  async function refresh() {
    const windows = await roots();
    const put = db.prepare(
      'INSERT INTO workspace_activity(conversation_id,title,cwd) VALUES (?,?,?) ON CONFLICT(conversation_id) DO UPDATE SET title=excluded.title,cwd=excluded.cwd',
    );
    for (const row of windows) put.run(row.conversationId, row.title, row.project?.cwd ?? null);
    return windows;
  }
  return {
    refresh,
    async start() {
      if (!ctx.has('conversations')) return;
      unsubscribe = ctx.use('conversations').onWorking((id, working) => {
        if (working) return;
        const at = ctx.now();
        updates = updates
          .then(refresh)
          .then(windows => {
            if (windows.some(row => row.conversationId === id))
              db.prepare('UPDATE workspace_activity SET last_wivyn_at=? WHERE conversation_id=?').run(at, id);
          })
          .catch(error =>
            console.error('pulse workspace failed', error instanceof Error ? error.name : 'Error'),
          );
      });
      await refresh();
    },
    async stop() {
      unsubscribe();
      await updates;
    },
  };
}
