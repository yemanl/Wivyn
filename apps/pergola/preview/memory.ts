// Development-only memory world for the preview. Every value is parsed by its contract, writes change
// the world like the Engine would (create replays by id, revisions guard edits), and all text is synthetic.
import {
  AutomaticMemoryStatusSchema, MemoryRecordSchema, type ConversationMetadata, type DesktopBridge, type MemoryRecord,
} from '@wivyn/accord';

const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
const hash = () => Array.from(crypto.getRandomValues(new Uint8Array(32)), b => b.toString(16).padStart(2, '0')).join('');
const fail = (code: string) => Promise.reject(new Error(code));

/** ?memory=empty starts with nothing; ?memory=lose drops the next write reply after applying it; ?memory=off has learning off. */
export function memoryPreview(params: URLSearchParams, conversations: ConversationMetadata[]) {
  const scenario = params.get('memory');
  let loseNext = scenario === 'lose';
  const origin = conversations[0]?.conversationId ?? crypto.randomUUID();
  const records = new Map<string, MemoryRecord>();
  const add = (text: string, category: MemoryRecord['category'], minutes: number, extra: Partial<MemoryRecord> = {}) => {
    const value = MemoryRecordSchema.parse({
      id: crypto.randomUUID(), text, category, scope: { kind: 'global' }, source: { kind: 'manual' }, authority: 'user',
      createdAt: ago(minutes + 60), updatedAt: ago(minutes), revision: 1, ...extra,
    });
    records.set(value.id, value);
  };
  const learned = (): Partial<MemoryRecord> => ({
    authority: 'automatic', source: { kind: 'auto', conversationId: origin, requestId: crypto.randomUUID(), evidenceHash: hash() },
    identity: { subjectKey: 'owner', attributeKey: crypto.randomUUID().slice(0, 8) },
  });
  if (scenario !== 'empty') {
    add('我更喜欢简短的回答，先给结论，再给理由。', 'preference', 30);
    add('写代码时用两个空格缩进，注释只解释为什么。', 'preference', 60 * 26);
    add('早上通常在通勤，消息尽量放在 9 点以后。', 'preference', 60 * 50, learned());
    add('Wivyn 是 Electron 桌面应用，Heartwood 独占 SQLite。', 'project_fact', 60 * 4, { scope: { kind: 'project', projectKey: 'Wivyn' } });
    add('阅读笔记放在 notes/reading，每周日整理一次。', 'project_fact', 60 * 72, { ...learned(), scope: { kind: 'project', projectKey: '阅读' } });
    add('界面文字用简体中文，专业名词保留英文。', 'decision', 60 * 8, { scope: { kind: 'project', projectKey: 'Wivyn' }, revision: 3 });
    add('十月去京都，住在四条附近。\n第三天下雨，改成了室内行程。', 'experience', 60 * 24 * 9, learned());
  }
  let automatic = AutomaticMemoryStatusSchema.parse({ enabled: scenario !== 'off', available: true, blocked: false });

  const reply = <T>(value: T) => {
    if (!loseNext) return Promise.resolve(structuredClone(value));
    loseNext = false;
    return fail('runtime_unavailable');
  };
  const matches = (record: MemoryRecord, input: { category?: string | undefined; scope?: MemoryRecord['scope'] | undefined }) =>
    (!input.category || record.category === input.category)
    && (!input.scope || (record.scope.kind === input.scope.kind && (input.scope.kind === 'global' || (record.scope.kind === 'project' && record.scope.projectKey === input.scope.projectKey))));

  const memory: DesktopBridge['memory'] = {
    list: async (input = {}) => [...records.values()].filter(record => matches(record, input)),
    get: async id => structuredClone(records.get(id) ?? null),
    search: async input => {
      const query = input.query.toLowerCase();
      return [...records.values()].filter(record => matches(record, input) && record.text.toLowerCase().includes(query)).slice(0, input.limit ?? 10);
    },
    create: async input => {
      const existing = records.get(input.id);
      if (existing) return existing.text === input.text ? reply(existing) : fail('conflict');
      if (records.size >= 256) return fail('capacity');
      const now = new Date().toISOString();
      const record = MemoryRecordSchema.parse({ ...input, authority: 'user', createdAt: now, updatedAt: now, revision: 1 });
      records.set(record.id, record);
      return reply(record);
    },
    update: async ({ id, expectedRevision, patch }) => {
      const current = records.get(id);
      if (!current) return fail('not_found');
      if (current.revision !== expectedRevision) return fail('conflict');
      const record = MemoryRecordSchema.parse({ ...current, ...patch, authority: 'user', revision: current.revision + 1, updatedAt: new Date().toISOString() });
      records.set(id, record);
      return reply(record);
    },
    remove: async ({ id, expectedRevision }) => {
      const current = records.get(id);
      if (!current) return { deleted: false };
      if (current.revision !== expectedRevision) return fail('conflict');
      records.delete(id);
      return reply({ deleted: true });
    },
  };
  const automaticMemory: DesktopBridge['automaticMemory'] = {
    status: async () => automatic,
    setEnabled: async enabled => { automatic = { ...automatic, enabled }; return automatic; },
  };
  return { memory, automaticMemory };
}
