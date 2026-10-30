import type { ComposerValue } from '@wivyn/accord';
import { CheckIcon, ChevronDownIcon, FolderIcon, XIcon } from 'lucide-react';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { InputGroupButton } from '@/components/ui/input-group';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { homePath } from '@/lib/path';
import { cn } from '@/lib/utils';

const leaf = (path: string) => path.split('/').filter(Boolean).pop() ?? path;

export function ProjectChip({ cwd, onPick, onClear, disabled }: { onClear?: () => void; cwd: string | null; onPick?: () => void; disabled?: boolean }) {
  return (
    <div className="flex min-w-0 items-center"><Tooltip>
      <TooltipTrigger asChild>
        <InputGroupButton size="sm" variant="ghost" className="h-[30px] max-w-56 rounded-lg bg-tint px-2.5 text-[13px] text-highlight-foreground hover:bg-highlight" onClick={onPick} disabled={disabled} aria-label={cwd ? `项目目录：${homePath(cwd)}` : '没有项目目录'}>
          <FolderIcon className="group-hover/button:animate-icon-lift motion-reduce:animate-none" />
          <span className="truncate">{cwd ? leaf(cwd) : '日常'}</span>
        </InputGroupButton>
      </TooltipTrigger>
      <TooltipContent side="top">{cwd ? homePath(cwd) : '在主目录中工作'}</TooltipContent>
    </Tooltip>{cwd && onClear && <InputGroupButton size="icon-xs" variant="ghost" aria-label="移除项目目录" onClick={onClear} disabled={disabled}><XIcon /></InputGroupButton>}</div>
  );
}

export type Model = ComposerValue['models'][number];

export function ModelMenu({ models, current, currentProvider, onChange, disabled }: { models: Model[]; current: string; currentProvider?: string | null | undefined; onChange?: (id: string, provider?: string) => void; disabled?: boolean }) {
  const selected = models.find(model => model.id === current && (!currentProvider || model.provider === currentProvider)) ?? models.find(model => model.id === current);
  const providers = [...new Set(models.map(model => model.provider))];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <InputGroupButton size="sm" variant="ghost" className="text-muted-foreground" disabled={disabled || models.length === 0} aria-label={`模型：${selected?.label ?? current}`}>
          <span>{selected?.label ?? current}</span>
          <ChevronDownIcon className="text-subtle-foreground group-hover/button:animate-icon-down motion-reduce:animate-none" />
        </InputGroupButton>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" side="top" className="min-w-56">
        {providers.map((provider, index) => {
          const group = models.filter(model => model.provider === provider);
          const groupLabel = group[0]?.providerName ?? provider;
          return (
            <div key={provider}>
              {index > 0 && <DropdownMenuSeparator />}
              <DropdownMenuLabel className="text-xs text-subtle-foreground">{groupLabel}</DropdownMenuLabel>
              {group.map(model => {
                const isSelected = model.id === current && (!currentProvider || model.provider === currentProvider);
                return (
                  <DropdownMenuItem key={`${model.provider}/${model.id}`} onSelect={() => onChange?.(model.id, model.provider)}>
                    <span className="flex-1">{model.label}</span>
                    {model.contextWindow && <span className="font-mono text-[11px] text-subtle-foreground">{compact(model.contextWindow)}</span>}
                    {isSelected && <CheckIcon className="text-primary" aria-hidden="true" />}
                  </DropdownMenuItem>
                );
              })}
            </div>
          );
        })}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const COLUMNS = 20;
const CELLS = 200;
const compact = (tokens: number) => tokens >= 1_000_000 ? `${+(tokens / 1_000_000).toFixed(1)}M` : tokens >= 1_000 ? `${+(tokens / 1_000).toFixed(1)}K` : `${tokens}`;

/**
 * Context use as a ring and a percentage; a click opens the whole window as a grid of characters, 200 cells, one per
 * slice of the limit: ● reported by the service, ◐ estimated since, · free. A dashed rule marks where blocking
 * compaction starts. Only what Heartwood reports is drawn: there is no per-source breakdown to show.
 */
export function ContextUsage({ used, limit, context }: { used: number; limit: number; context?: NonNullable<ComposerValue['context']> }) {
  const share = Math.min(1, used / limit);
  const r = 6;
  const circumference = 2 * Math.PI * r;
  const tone = share >= 0.9 ? 'text-destructive' : share >= 0.7 ? 'text-waiting' : 'text-muted-foreground [--ring-ink:var(--petal)]';
  const per = limit / CELLS;
  const reported = context?.reportedTokens ?? (context ? 0 : used);
  const cells = Array.from({ length: CELLS }, (_, index): 'reported' | 'estimated' | 'free' => index * per < reported ? 'reported' : index * per < used ? 'estimated' : 'free');
  const blockingRow = context?.compaction.enabled ? Math.min(CELLS / COLUMNS, Math.ceil(context.compaction.blockingAt / per / COLUMNS)) : null;
  const rows = (from: number, to: number) => cells.slice(from * COLUMNS, to * COLUMNS);
  const glyph = { reported: '●', estimated: '◐', free: '·' } as const;
  const ink = { reported: 'text-primary', estimated: 'text-petal', free: 'text-line-2' } as const;
  const grid = (part: typeof cells) => (
    <div aria-hidden="true" className="grid grid-cols-[repeat(20,13px)] auto-rows-[15px] text-[13px] leading-[15px]">
      {part.map((cell, index) => <span key={index} className={cn('text-center', ink[cell])}>{glyph[cell]}</span>)}
    </div>
  );
  type Cell = keyof typeof glyph;
  const legend: { key: Cell; name: string; value: string }[] = [
    { key: 'reported', name: '服务已报告', value: context ? context.reportedTokens === null ? '尚未报告' : compact(context.reportedTokens) : compact(used) },
    ...context && context.estimatedTokens > 0 ? [{ key: 'estimated' as const, name: '之后的估算', value: compact(context.estimatedTokens) }] : [],
    { key: 'free', name: '空余', value: compact(Math.max(0, limit - used)) },
  ];

  return (
    <Popover>
      <PopoverTrigger asChild>
        <InputGroupButton size="sm" variant="ghost" className={cn('gap-1.5 px-1.5 font-mono text-xs tabular-nums', tone)} aria-label={`上下文已用 ${Math.round(share * 100)}%`}>
          <svg viewBox="0 0 16 16" className="size-4 -rotate-90" aria-hidden="true">
            <circle cx="8" cy="8" r={r} fill="none" stroke="var(--line-soft)" strokeWidth="2.5" />
            <circle cx="8" cy="8" r={r} fill="none" stroke="var(--ring-ink,currentColor)" strokeWidth="2.5" strokeLinecap="round"
              strokeDasharray={circumference} strokeDashoffset={circumference * (1 - share)} />
          </svg>
          {Math.round(share * 100)}%
        </InputGroupButton>
      </PopoverTrigger>
      <PopoverContent side="top" align="end" sideOffset={12} aria-label="上下文" className="w-[480px] gap-3.5 px-5 pt-4 pb-3.5">
        <div className="flex items-baseline gap-2">
          <span className="font-serif text-[28px] leading-none font-semibold">{compact(used)}</span>
          <span className="text-[13px] text-muted-foreground">/ {compact(limit)} Token · 已用 {Math.round(share * 100)}%{context?.estimatedTokens ? '（含估算）' : ''}</span>
          <span className="ml-auto font-mono text-[11px] text-subtle-foreground">每格 {compact(Math.round(per))}</span>
        </div>
        <div className="flex gap-5">
          <div className="flex flex-col gap-1.5">
            {blockingRow === null ? grid(cells) : <>
              {grid(rows(0, blockingRow))}
              <div className="flex items-center gap-1.5 font-mono text-[10px] text-destructive"><span className="flex-1 border-t border-dashed border-destructive/40" />{Math.round(context!.compaction.blockingAt / limit * 100)}% 压缩</div>
              {blockingRow < CELLS / COLUMNS && grid(rows(blockingRow, CELLS / COLUMNS))}
            </>}
          </div>
          <dl className="flex min-w-0 flex-1 flex-col gap-0.5">
            {legend.map(item => (
              <div key={item.key} className="flex h-[26px] items-center gap-2 rounded-sm px-1.5 text-[13px]">
                <span aria-hidden="true" className={cn('w-3.5 text-center', ink[item.key])}>{glyph[item.key]}</span>
                <dt className="flex-1">{item.name}</dt>
                <dd className="font-mono text-xs text-muted-foreground">{item.value}</dd>
              </div>
            ))}
          </dl>
        </div>
        {context && (
          <div className="flex flex-col gap-0.5 border-t border-line-soft pt-3 text-[13px] text-muted-foreground">
            <p>{context.compacting ? '正在压缩上下文。' : context.compaction.enabled ? `离压缩还有 ${compact(Math.max(0, context.compaction.blockingAt - used))} Token。` : '自动压缩已关闭。'}</p>
            {context.compaction.enabled && context.compaction.backgroundAt !== null && <p>{used >= context.compaction.backgroundAt ? '已到后台压缩线' : `后台压缩线 ${compact(context.compaction.backgroundAt)}`}，有可压缩的内容时会在后台进行。</p>}
          </div>
        )}
      </PopoverContent>
    </Popover>
  );
}
