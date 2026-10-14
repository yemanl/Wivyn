// Synthetic, in-memory test fixture only; never a production client fallback.
import type { MemoryRecord, MemoryWritePort } from './client-types';
import { filterRecords } from './view-model';
export const record = (patch: Partial<MemoryRecord> = {}): MemoryRecord => ({
  id: '00000000-0000-4000-8000-000000000001', text: '偏好中文 <script>alert(1)</script>', category: 'preference',
  scope: { kind: 'global' }, source: { kind: 'manual' }, createdAt: '2026-01-01T00:00:00.000Z',
  updatedAt: '2026-01-01T00:00:00.000Z', revision: 1, ...patch,
});
export class TestClient implements MemoryWritePort {
  records: MemoryRecord[];
  calls: { method: string; input: unknown }[] = [];
  failRead = false;
  failWrite: 'before' | 'after' | null = null;
  constructor(records: MemoryRecord[] = []) { this.records = structuredClone(records); }
  async list(input: Parameters<MemoryWritePort['list']>[0] = {}) {
    this.calls.push({ method: 'list', input });
    if (this.failRead) throw new Error('PRIVATE read error');
    return structuredClone(filterRecords(this.records, { query: '', category: input.category ?? '', scopeKind: input.scope?.kind ?? 'all', projectKey: input.scope?.kind === 'project' ? input.scope.projectKey : '' }));
  }
  async search(input: Parameters<MemoryWritePort['search']>[0]) {
    this.calls.push({ method: 'search', input });
    const records = await this.list(input);
    return filterRecords(records, { query: input.query, category: '', scopeKind: 'all', projectKey: '' }).slice(0, input.limit ?? 10);
  }
  async get(id: string) {
    this.calls.push({ method: 'get', input: id });
    if (this.failRead) throw new Error('PRIVATE read error');
    return structuredClone(this.records.find(item => item.id === id) ?? null);
  }
  private before() { if (this.failWrite === 'before') throw new Error('PRIVATE write error'); }
  private after() { if (this.failWrite === 'after') throw new Error('PRIVATE lost reply'); }
  async create(input: Parameters<MemoryWritePort['create']>[0]) {
    this.calls.push({ method: 'create', input: structuredClone(input) });
    this.before();
    let current = this.records.find(item => item.id === input.id);
    if (current) {
      if (JSON.stringify({ id: current.id, text: current.text, category: current.category, scope: current.scope, source: current.source }) !== JSON.stringify({ id: input.id, text: input.text, category: input.category, scope: input.scope, source: input.source })) throw new Error('conflict');
    } else { current = record(input); this.records.push(current); }
    this.after();
    return structuredClone(current);
  }
  async update(input: Parameters<MemoryWritePort['update']>[0]) {
    this.calls.push({ method: 'update', input: structuredClone(input) });
    this.before();
    const index = this.records.findIndex(item => item.id === input.id);
    const current = this.records[index];
    if (!current || current.revision !== input.expectedRevision) throw new Error('conflict');
    const next = { ...current, text: input.patch.text ?? current.text, category: input.patch.category ?? current.category, scope: input.patch.scope ?? current.scope, revision: current.revision + 1 };
    this.records[index] = next;
    this.after();
    return structuredClone(next);
  }
  async remove(input: Parameters<MemoryWritePort['remove']>[0]) {
    this.calls.push({ method: 'remove', input: structuredClone(input) });
    this.before();
    const current = this.records.find(item => item.id === input.id);
    if (current && current.revision !== input.expectedRevision) throw new Error('conflict');
    this.records = this.records.filter(item => item.id !== input.id);
    this.after();
    return { deleted: !!current };
  }
}
