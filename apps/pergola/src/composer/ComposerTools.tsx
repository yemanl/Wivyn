import type { ComposerValue } from '@wivyn/accord';
import { CheckIcon, ChevronDownIcon, FolderIcon, XIcon } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { InputGroupButton } from '@/components/ui/input-group';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { homePath } from '@/lib/path';
import { cn } from '@/lib/utils';

const leaf = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

export function ProjectChip({ cwd, onPick, onClear, disabled }: { onClear?: () => void; cwd: string | null; onPick?: () => void; disabled?: boolean }) {
  return (
    <div className="flex min-w-0 items-center"><Tooltip>
      <TooltipTrigger asChild>
        <InputGroupButton size="sm" variant="ghost" className="max-w-56 text-muted-foreground" onClick={onPick} disabled={disabled} aria-label={cwd ? `项目目录：${homePath(cwd)}` : '没有项目目录'}>
          <FolderIcon />
          <span className="truncate">{cwd ? leaf(cwd) : '日常'}</span>
        </InputGroupButton>
      </TooltipTrigger>
      <TooltipContent side="top">{cwd ? homePath(cwd) : '在主目录中工作'}</TooltipContent>
    </Tooltip>{cwd && onClear && <InputGroupButton size="icon-xs" variant="ghost" aria-label="移除项目目录" onClick={onClear} disabled={disabled}><XIcon /></InputGroupButton>}</div>
  );
}

export type Model = ComposerValue['models'][number];

export function ModelMenu({ models, current, onChange, disabled }: { models: Model[]; current: string; onChange?: (id: string) => void; disabled?: boolean }) {
  const selected = models.find(model => model.id === current);
  const providers = [...new Set(models.map(model => model.provider))];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <InputGroupButton size="sm" variant="ghost" className="text-muted-foreground" disabled={disabled || models.length === 0} aria-label={`模型：${selected?.label ?? current}`}>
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

export function ContextUsage({ used, limit, context }: { used: number; limit: number; context?: NonNullable<ComposerValue['context']> }) {
  const share = Math.min(1, used / limit);
  const r = 6;
  const circumference = 2 * Math.PI * r;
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
      <TooltipContent side="top" className="space-y-1">
        <p>上下文{context?.estimatedTokens ? '估算' : ''} {used.toLocaleString()} / {limit.toLocaleString()} Token</p>
        {context && <>
          <p>{context.reportedTokens === null ? '服务尚未报告用量' : `服务已报告 ${context.reportedTokens.toLocaleString()} Token`}{context.estimatedTokens > 0 ? `，后续内容估算 ${context.estimatedTokens.toLocaleString()} Token` : ''}</p>
          <p>{context.compacting ? '正在压缩上下文' : context.compaction.enabled ? `距阻塞压缩阈值 ${Math.max(0, context.compaction.blockingAt - used).toLocaleString()} Token` : '自动压缩已关闭'}</p>
          {context.compaction.enabled && context.compaction.backgroundAt !== null && <p>{used >= context.compaction.backgroundAt ? '已达到后台压缩阈值' : `后台压缩阈值 ${context.compaction.backgroundAt.toLocaleString()} Token`}，有可压缩内容时触发</p>}
        </>}
      </TooltipContent>
    </Tooltip>
  );
}
