import { FolderIcon, GitBranchIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { homePath } from '@/lib/path';


/** The conversation's title, where its tools run and, in a git repository, the current branch (WIVYN-41). */
export function ConversationHeader({ title, cwd, branch, chooseProject, clearProject, disabled = false }: { title: string; cwd: string | null; branch: string | null; chooseProject?: (() => void) | undefined; clearProject?: (() => void) | undefined; disabled?: boolean }) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 px-5">
      <h1 className="min-w-0 truncate text-sm font-medium">{title}</h1>
      <Button variant="ghost" size="sm" className="min-w-0 text-xs text-subtle-foreground" title={cwd ?? undefined} disabled={disabled || !chooseProject} onClick={chooseProject} aria-label="选择项目目录">
        <FolderIcon className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate font-mono">{cwd ? homePath(cwd) : '选择项目目录'}</span>
      </Button>
      {branch && <span className="flex min-w-0 items-center gap-1 text-xs text-subtle-foreground"><GitBranchIcon className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate font-mono">{branch}</span></span>}
      {cwd && clearProject && <Button variant="ghost" size="xs" disabled={disabled} onClick={clearProject}>移除项目目录</Button>}
    </header>
  );
}
