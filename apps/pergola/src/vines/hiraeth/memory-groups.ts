import type { MemoryFile } from '@wivyn/accord';

/** The kinds of memory in the order the page lists them, with their headings. */
const KINDS: readonly { kind: MemoryFile['kind']; title: string }[] = [
  { kind: 'user', title: '关于你' },
  { kind: 'memory', title: '长期记忆' },
  { kind: 'project', title: '项目' },
  { kind: 'note', title: '每日笔记' },
  { kind: 'vesper', title: 'Vesper' },
];

export type MemoryGroup = { readonly title: string; readonly files: readonly MemoryFile[] };

/** The files by kind, in the page's order; Heartwood already sorts notes newest first. Empty kinds are left out. */
export function memoryGroups(files: readonly MemoryFile[]): MemoryGroup[] {
  return KINDS.map(({ kind, title }) => ({ title, files: files.filter(file => file.kind === kind) })).filter(group => group.files.length > 0);
}

/** A file's name in the list: a project by its directory's last part, the rest by their own name. */
export function memoryLabel(file: MemoryFile): string {
  if (file.kind === 'project' && file.project) return file.project.split(/[\\/]/).filter(Boolean).at(-1) ?? file.name;
  return file.name;
}

/** What the file holds, for the heading above it. */
export function memoryPurpose(file: MemoryFile): string {
  switch (file.kind) {
    case 'user': return '你是谁、你的偏好和习惯。每个对话都会看到。';
    case 'memory': return '长期成立的事实和经验。每个对话都会看到。';
    case 'project': return `${file.project ?? file.name} 的约定、命令和坑。这个项目的对话会看到。`;
    case 'note': return '当天的笔记。不进提示词，可以搜索；Vesper 每天把反复出现的内容整理进上面的文件。';
    case 'vesper': return 'Vesper 改了什么记忆、为什么。';
  }
}
