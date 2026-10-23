import { CheckIcon, ChevronDownIcon, FolderIcon } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { InputGroupButton } from '@/components/ui/input-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { homePath } from '@/lib/path';
import { cn } from '@/lib/utils';

// Drafts for WIVYN-39. The model list and context usage are not in Accord yet; these take plain props.

const leaf = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

/** Where the conversation's tools run. No directory means 日常: the owner's home. */
export function ProjectChip({ cwd, onPick }: { cwd: string | null; onPick?: () => void }) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <InputGroupButton size="sm" variant="ghost" className="max-w-56 text-muted-foreground" onClick={onPick} aria-label={cwd ? `项目目录：${homePath(cwd)}` : '没有项目目录'}>
          <FolderIcon />
          <span className="truncate">{cwd ? leaf(cwd) : '日常'}</span>
        </InputGroupButton>
      </TooltipTrigger>
      <TooltipContent side="top">{cwd ? homePath(cwd) : '在主目录中工作'}</TooltipContent>
    </Tooltip>
  );
}

export type Model = { id: string; label: string; provider: string };

/** The model the next turn uses, chosen per conversation. */
export function ModelMenu({ models, current, onChange }: { models: Model[]; current: string; onChange?: (id: string) => void }) {
  const selected = models.find(model => model.id === current);
  const providers = [...new Set(models.map(model => model.provider))];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <InputGroupButton size="sm" variant="ghost" className="text-muted-foreground" aria-label={`模型：${selected?.label ?? current}`}>
          <span>{selected?.label ?? current}</span>
          <ChevronDownIcon />
        </InputGroupButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="min-w-56">
        {providers.map((provider, index) => (
          <div key={provider}>
            {index > 0 && <DropdownMenuSeparator />}
            <DropdownMenuLabel className="text-xs text-subtle-foreground">{provider}</DropdownMenuLabel>
            {models.filter(model => model.provider === provider).map(model => (
              <DropdownMenuItem key={model.id} onSelect={() => onChange?.(model.id)}>
                <span className="flex-1">{model.label}</span>
                {model.id === current && <CheckIcon className="text-primary" aria-hidden="true" />}
              </DropdownMenuItem>
            ))}
          </div>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const thousands = (n: number) => n >= 1000 ? `${Math.round(n / 1000)}k` : String(n);

/** How full the model's context window is (AI Elements Context): a small ring, the numbers on hover. */
export function ContextUsage({ used, limit }: { used: number; limit: number }) {
  const share = Math.min(1, used / limit);
  const r = 6;
  const circumference = 2 * Math.PI * r;
  // Quiet while there is room, fog when it fills, rose when the next turn may not fit.
  const tone = share >= 0.9 ? 'text-destructive' : share >= 0.7 ? 'text-waiting' : 'text-subtle-foreground';
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <span tabIndex={0} className={cn('inline-flex h-7 items-center gap-1.5 rounded-md px-1.5 text-xs tabular-nums outline-none focus-visible:ring-2 focus-visible:ring-ring', tone)} aria-label={`上下文已用 ${Math.round(share * 100)}%`}>
          <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden="true">
            <circle cx="8" cy="8" r={r} fill="none" stroke="var(--line-2)" strokeWidth="2" />
            <circle cx="8" cy="8" r={r} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"
              strokeDasharray={circumference} strokeDashoffset={circumference * (1 - share)} />
          </svg>
          {Math.round(share * 100)}%
        </span>
      </TooltipTrigger>
      <TooltipContent side="top">上下文 {thousands(used)} / {thousands(limit)} Token</TooltipContent>
    </Tooltip>
  );
}
