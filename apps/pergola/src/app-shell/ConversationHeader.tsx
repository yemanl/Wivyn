import { FolderIcon, GitBranchIcon } from 'lucide-react';
import { homePath } from '@/lib/path';


/** The conversation's title, where its tools run and, in a git repository, the current branch (WIVYN-41). */
export function ConversationHeader({ title, cwd, branch }: { title: string; cwd: string | null; branch: string | null }) {
  return (
    <header className="flex h-11 shrink-0 items-center gap-3 px-5">
      <h1 className="min-w-0 truncate text-sm font-medium">{title}</h1>
      {cwd && (
        <span className="flex min-w-0 items-center gap-3 text-xs text-subtle-foreground">
          <span className="flex min-w-0 items-center gap-1" title={cwd}><FolderIcon className="size-3.5 shrink-0" aria-hidden="true" /><span className="truncate font-mono">{homePath(cwd)}</span></span>
          {branch && <span className="flex shrink-0 items-center gap-1"><GitBranchIcon className="size-3.5" aria-hidden="true" /><span className="font-mono">{branch}</span></span>}
        </span>
      )}
    </header>
  );
}
