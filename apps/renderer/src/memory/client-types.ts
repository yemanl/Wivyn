// Temporary structural mirror of Issue #23; consolidate with canonical DTOs in #27.
export type MemoryCategory = 'preference' | 'project_fact' | 'decision' | 'experience';
export type MemoryScope = { kind: 'global' } | { kind: 'project'; projectKey: string };
export type MemorySource = { kind: 'manual'; conversationId?: string };
export type MemoryRecord = {
  id: string;
  category: MemoryCategory;
  scope: MemoryScope;
  text: string;
  source: MemorySource;
  createdAt: string;
  updatedAt: string;
  revision: number;
};
export type MemorySearchInput = { query: string; scope?: MemoryScope; category?: MemoryCategory; limit?: number };
export type MemoryListInput = { scope?: MemoryScope; category?: MemoryCategory };
export interface MemoryReadPort {
  list(input?: MemoryListInput): Promise<MemoryRecord[]>;
  get(id: string): Promise<MemoryRecord | null>;
  search(input: MemorySearchInput): Promise<MemoryRecord[]>;
}
export interface MemoryWritePort extends MemoryReadPort {
  create(input: { id: string; category: MemoryCategory; scope: MemoryScope; text: string; source: MemorySource }): Promise<MemoryRecord>;
  update(input: { id: string; expectedRevision: number; patch: { text?: string; category?: MemoryCategory; scope?: MemoryScope } }): Promise<MemoryRecord>;
  remove(input: { id: string; expectedRevision: number }): Promise<{ deleted: boolean }>;
}
