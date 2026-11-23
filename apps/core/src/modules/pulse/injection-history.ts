import type { DatabaseSync } from 'node:sqlite';
import { promptConstants } from './prompts.js';
type Row = { node_ids: unknown; content: unknown; created_at: unknown; window_versions: unknown };
type Summary = {
  excluded: Set<string>;
  windows: Map<string, string>;
  ownerLine: string | undefined;
  version: number;
  external: number;
  epoch: number;
  lastAt: number;
};
export function injectionHistory(db: DatabaseSync) {
  // Temporary invalidation follows SQL transactions, including compensation and validation rollback.
  db.exec(`CREATE TEMP TABLE injection_versions(conversation TEXT,epoch INTEGER,version INTEGER NOT NULL,PRIMARY KEY(conversation,epoch));
 CREATE TEMP TRIGGER injection_version_insert AFTER INSERT ON main.injections BEGIN
 INSERT INTO injection_versions VALUES(new.conversation_id,new.epoch,1) ON CONFLICT(conversation,epoch) DO UPDATE SET version=version+1; END;
 CREATE TEMP TRIGGER injection_version_delete AFTER DELETE ON main.injections BEGIN
 INSERT INTO injection_versions VALUES(old.conversation_id,old.epoch,1) ON CONFLICT(conversation,epoch) DO UPDATE SET version=version+1; END;
 CREATE TEMP TRIGGER injection_version_update AFTER UPDATE ON main.injections BEGIN
 INSERT INTO injection_versions VALUES(old.conversation_id,old.epoch,1) ON CONFLICT(conversation,epoch) DO UPDATE SET version=version+1;
 INSERT INTO injection_versions SELECT new.conversation_id,new.epoch,1 WHERE old.conversation_id<>new.conversation_id OR old.epoch<>new.epoch ON CONFLICT(conversation,epoch) DO UPDATE SET version=version+1; END;`);
  const versions = db.prepare('SELECT version FROM injection_versions WHERE conversation=? AND epoch=?');
  const history = db.prepare(
    'SELECT node_ids,content,created_at,window_versions FROM injections WHERE conversation_id=? AND epoch=? ORDER BY created_at,rowid',
  );
  const caches = new Map<string, Summary>();
  const version = (conversation: string, epoch: number) =>
    Number(versions.get(conversation, epoch)?.version ?? 0);
  const dataVersion = db.prepare('PRAGMA data_version');
  const external = () => Number(dataVersion.get()!.data_version);
  function absorb(state: Summary, row: Row) {
    for (const id of JSON.parse(String(row.node_ids)) as string[]) state.excluded.add(id);
    const lines = String(row.content).split('\n');
    for (const [id, version] of Object.entries(
      JSON.parse(String(row.window_versions ?? '{}')) as Record<string, string>,
    ))
      state.windows.set(id, version);
    const owner = lines.find(line => line.startsWith(`${promptConstants.ownerState}:`));
    if (owner) state.ownerLine = owner;
    state.lastAt = Number(row.created_at);
  }
  function read(conversation: string, epoch: number) {
    const v = version(conversation, epoch),
      e = external(),
      cached = caches.get(conversation);
    if (cached && cached.epoch === epoch && cached.version === v && cached.external === e) return cached;
    const state: Summary = {
      excluded: new Set(),
      windows: new Map(),
      ownerLine: undefined,
      version: v,
      external: e,
      epoch,
      lastAt: -Infinity,
    };
    for (const row of history.all(conversation, epoch)) absorb(state, row as Row);
    caches.set(conversation, state);
    return state;
  }
  function append(conversation: string, epoch: number, row: Row) {
    const cached = caches.get(conversation),
      v = version(conversation, epoch);
    if (
      !cached ||
      cached.epoch !== epoch ||
      cached.version + 1 !== v ||
      Number(row.created_at) < cached.lastAt ||
      cached.external !== external()
    ) {
      caches.delete(conversation);
      return;
    }
    absorb(cached, row);
    cached.version = v;
  }
  return { read, append };
}
