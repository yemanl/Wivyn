import type { MemoryCategory, MemoryRecord, MemoryScope, MemoryWritePort } from './client-types';

export const categories: Record<MemoryCategory, string> = {
  preference: 'Preference', project_fact: 'Project fact', decision: 'Decision', experience: 'Experience',
};
export type Fields = { text: string; category: MemoryCategory; scopeKind: 'global' | 'project'; projectKey: string };
export type Filters = { query: string; category: MemoryCategory | ''; scopeKind: 'all' | 'global' | 'project'; projectKey: string };
type Editor = { id: string; base: MemoryRecord | null; fields: Fields };
type Pending =
  | { kind: 'create'; input: Parameters<MemoryWritePort['create']>[0] }
  | { kind: 'update'; input: Parameters<MemoryWritePort['update']>[0] }
  | { kind: 'remove'; input: Parameters<MemoryWritePort['remove']>[0] };
export type MemoryState = {
  records: MemoryRecord[]; filters: Filters; loading: boolean; busy: boolean;
  editor: Editor | null; deleting: MemoryRecord | null; pending: Pending | null;
  conflict: boolean; status: string; error: string;
};
export const initialState = (): MemoryState => ({
  records: [], filters: { query: '', category: '', scopeKind: 'all', projectKey: '' },
  loading: false, busy: false, editor: null, deleting: null, pending: null,
  conflict: false, status: '', error: '',
});
const length = (value: string) => Array.from(value).length;
export function validateFields(fields: Fields): string {
  if (!fields.text.trim() || length(fields.text.trim()) > 1200) return 'Enter 1–1,200 characters of memory text.';
  if (!Object.hasOwn(categories, fields.category)) return 'Choose a category.';
  if (fields.scopeKind === 'project' && (!fields.projectKey.trim() || length(fields.projectKey.trim()) > 80)) return 'Enter a project label of 1–80 characters.';
  return '';
}
function scopeOf(fields: Fields): MemoryScope {
  return fields.scopeKind === 'global' ? { kind: 'global' } : { kind: 'project', projectKey: fields.projectKey.trim() };
}
function fieldsOf(record: MemoryRecord): Fields {
  return { text: record.text, category: record.category, scopeKind: record.scope.kind, projectKey: record.scope.kind === 'project' ? record.scope.projectKey : '' };
}
const sameScope = (a: MemoryScope, b: MemoryScope) => a.kind === b.kind && (a.kind !== 'project' || b.kind === 'project' && a.projectKey === b.projectKey);
export function filterRecords(records: MemoryRecord[], filters: Filters): MemoryRecord[] {
  const query = filters.query.normalize('NFKC').toLocaleLowerCase().trim();
  return records.filter(record => (!query || record.text.normalize('NFKC').toLocaleLowerCase().includes(query))
    && (!filters.category || record.category === filters.category)
    && (filters.scopeKind === 'all' || record.scope.kind === filters.scopeKind)
    && (filters.scopeKind !== 'project' || record.scope.kind === 'project' && record.scope.projectKey === filters.projectKey.trim()));
}

// One model per mounted client: no IPC, storage, provider access or automatic writes.
export class MemoryModel {
  private state = initialState();
  private listeners = new Set<() => void>();
  private loadVersion = 0;
  constructor(private client: MemoryWritePort, private uuid: () => string, private selectedConversationId?: string) {}
  getSnapshot = () => this.state;
  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  private set(patch: Partial<MemoryState>) {
    this.state = { ...this.state, ...patch };
    this.listeners.forEach(listener => listener());
  }
  setFilters(filters: Filters) { if (!this.state.loading) this.set({ filters }); }
  async reload() {
    const version = ++this.loadVersion;
    const filters = this.state.filters;
    this.set({ loading: true, error: '' });
    const query = filters.query.trim();
    if (length(query) > 200 || filters.scopeKind === 'project' && (!filters.projectKey.trim() || length(filters.projectKey.trim()) > 80)) {
      this.set({ loading: false, error: 'Use a query of at most 200 characters and a project label of 1–80 characters.' });
      return;
    }
    const input = {
      ...(filters.category ? { category: filters.category } : {}),
      ...(filters.scopeKind === 'global' ? { scope: { kind: 'global' as const } } : filters.scopeKind === 'project' ? { scope: { kind: 'project' as const, projectKey: filters.projectKey.trim() } } : {}),
    };
    try {
      const records = query ? await this.client.search({ ...input, query, limit: 10 }) : await this.client.list(input);
      if (version === this.loadVersion) this.set({ records: records.slice(0, query ? 10 : 256), loading: false, status: query ? 'Search returned up to 10 matches.' : 'Active memories loaded (up to 256).' });
    } catch {
      if (version === this.loadVersion) this.set({ loading: false, error: 'Could not load memories. Previous results may be out of date. Retry reload.' });
    }
  }
  create() {
    if (this.state.busy || this.state.editor || this.state.deleting) return;
    this.set({ editor: { id: this.uuid(), base: null, fields: { text: '', category: 'preference', scopeKind: 'global', projectKey: '' } }, error: '', status: '', conflict: false });
  }
  edit(record: MemoryRecord) {
    if (this.state.busy || this.state.editor || this.state.deleting) return;
    this.set({ editor: { id: record.id, base: record, fields: fieldsOf(record) }, error: '', status: '', conflict: false });
  }
  change(fields: Fields) {
    if (this.state.editor && !this.state.busy && !this.state.pending) this.set({ editor: { ...this.state.editor, fields }, error: '' });
  }
  requestDelete(record: MemoryRecord) {
    if (!this.state.busy && !this.state.editor && !this.state.deleting) this.set({ deleting: record, error: '', status: '', conflict: false });
  }
  cancel() {
    if (!this.state.busy && !this.state.pending) this.set({ editor: null, deleting: null, error: '', conflict: false });
  }
  async save() {
    const editor = this.state.editor;
    if (!editor || this.state.busy || this.state.pending || this.state.conflict) return;
    const error = validateFields(editor.fields);
    if (error) { this.set({ error }); return; }
    const { fields, id, base } = editor;
    const patch = { text: fields.text.trim(), category: fields.category, scope: scopeOf(fields) };
    this.set({ pending: base
      ? { kind: 'update', input: { id, expectedRevision: base.revision, patch } }
      : { kind: 'create', input: { id, ...patch, source: { kind: 'manual', ...(this.selectedConversationId ? { conversationId: this.selectedConversationId } : {}) } } } });
    await this.retry();
  }
  async confirmDelete() {
    if (!this.state.deleting || this.state.busy || this.state.pending || this.state.conflict) return;
    this.set({ pending: { kind: 'remove', input: { id: this.state.deleting.id, expectedRevision: this.state.deleting.revision } } });
    await this.retry();
  }
  private accept(record: MemoryRecord | null, id: string, status: string) {
    ++this.loadVersion;
    const records = this.state.records.filter(item => item.id !== id);
    if (record && filterRecords([record], this.state.filters).length) records.unshift(record);
    this.set({ records, editor: null, deleting: null, pending: null, conflict: false, error: '', status, loading: false });
  }
  async retry() {
    const pending = this.state.pending;
    if (!pending || this.state.busy) return;
    this.set({ busy: true, error: '', status: 'Waiting for confirmation…' });
    try {
      if (pending.kind === 'remove') {
        await this.client.remove(pending.input);
        this.accept(null, pending.input.id, 'Removed from active memory.');
      } else {
        const record = pending.kind === 'create' ? await this.client.create(pending.input) : await this.client.update(pending.input);
        this.accept(record, record.id, 'Memory saved.');
      }
    } catch {
      this.set({ status: '', error: 'Write not confirmed. Your draft and original request are retained. Checking current memory…' });
      await this.reconcilePending(pending);
    } finally { this.set({ busy: false }); }
  }
  async reconcile() {
    if (!this.state.pending || this.state.busy) return;
    this.set({ busy: true });
    try { await this.reconcilePending(this.state.pending); } finally { this.set({ busy: false }); }
  }
  private async reconcilePending(pending: Pending) {
    try {
      const record = await this.client.get(pending.input.id);
      if (pending.kind === 'remove' && !record) {
        this.accept(null, pending.input.id, 'Confirmed absent from active memory.');
        return;
      }
      const desired = pending.kind === 'create' ? pending.input : pending.kind === 'update' ? pending.input.patch : null;
      const matches = record && desired && record.text === desired.text && record.category === desired.category && desired.scope && sameScope(record.scope, desired.scope)
        && (pending.kind !== 'create' || record.source.kind === pending.input.source.kind && record.source.conversationId === pending.input.source.conversationId);
      if (matches) {
        this.accept(record, record.id, 'Current stored memory matches your draft.');
        return;
      }
      const conflict = pending.kind === 'create' ? !!record : !record || record.revision !== pending.input.expectedRevision;
      if (conflict) {
        ++this.loadVersion;
        const records = this.state.records.filter(item => item.id !== pending.input.id);
        if (record) records.unshift(record);
        this.set({ records, loading: false, pending: null, conflict: true, status: '', error: 'Conflict: memory changed or was removed. Your draft is retained. Review the refreshed record; load the latest version or cancel.' });
      } else {
        this.set({ status: '', error: 'Write outcome remains unconfirmed. Original request retained. Check again or retry the same request. Draft is locked until resolved.' });
      }
    } catch {
      this.set({ status: '', error: 'Cannot confirm the write while disconnected. Original request and draft retained. Check again or retry the same request.' });
    }
  }
  loadLatest() {
    if (!this.state.conflict || this.state.busy) return;
    const id = this.state.editor?.id ?? this.state.deleting?.id;
    const latest = this.state.records.find(record => record.id === id);
    if (!latest) { this.set({ error: 'This memory is no longer active. Copy your draft if needed, then cancel.' }); return; }
    this.set({ editor: this.state.editor ? { id: latest.id, base: latest, fields: fieldsOf(latest) } : null,
      deleting: this.state.deleting ? latest : null, conflict: false, error: '', status: 'Latest version loaded. Review before saving or deleting.' });
  }
}
