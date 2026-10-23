import type { MemoryCategory, MemoryRecord, MemoryScope } from '@wivyn/contracts';

export const categories: { value: MemoryCategory; label: string }[] = [
  { value: 'preference', label: '关于你' },
  { value: 'project_fact', label: '项目' },
  { value: 'decision', label: '决定' },
  { value: 'experience', label: '经历' },
];
export const categoryLabel = Object.fromEntries(categories.map(c => [c.value, c.label])) as Record<MemoryCategory, string>;

export const scopeText = (scope: MemoryScope) => (scope.kind === 'global' ? '所有对话' : `项目「${scope.projectKey}」`);

/** Authority, not origin, decides who maintains a memory: editing a learned one makes it the owner's. */
export const isOwners = (record: MemoryRecord) => record.authority !== 'automatic';

export const authorityText = (record: MemoryRecord) =>
  record.authority === 'automatic' ? 'Wivyn 学到的' : record.source.kind === 'auto' ? 'Wivyn 学到、你改过' : '你写的';

/** First line of the text, for the row title. */
export const firstLine = (text: string) => text.split('\n', 1)[0]!;

// Bounds count Unicode code points, as the contract does.
export const TEXT_MAX = 1_200;
export const PROJECT_MAX = 80;
export const QUERY_MAX = 200;
export const length = (value: string) => Array.from(value.trim()).length;
