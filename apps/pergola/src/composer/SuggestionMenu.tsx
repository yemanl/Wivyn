import { useEffect, useRef } from 'react';
import { cn } from '@/lib/utils';
import type { ComposerSuggestion } from '@/vines/types';
import type { SuggestionGroup } from './use-suggestions';

export const optionId = (menu: string, index: number) => `${menu}-${index}`;

/**
 * The composer's menu over the input: what the Vines offer for the trigger being typed, under each source's heading.
 * The input keeps focus; arrow keys move the active entry, Enter or Tab chooses it, Escape closes the menu.
 */
export function SuggestionMenu({ id, groups, active, onChoose, onActive }: {
  id: string;
  groups: readonly SuggestionGroup[];
  active: number;
  onChoose(item: ComposerSuggestion): void;
  onActive(index: number): void;
}) {
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => { list.current?.querySelector(`#${CSS.escape(optionId(id, active))}`)?.scrollIntoView({ block: 'nearest' }); }, [id, active]);
  let index = 0;
  return (
    <div ref={list} id={id} role="listbox" aria-label="建议" className="absolute inset-x-3 bottom-full z-20 mb-2 max-h-72 overflow-y-auto rounded-2xl border border-border bg-popover p-1.5 text-popover-foreground shadow-card">
      {groups.map(({ label, items }) => (
        <div key={label} role="group" aria-label={label}>
          <p aria-hidden="true" className="px-2.5 pt-1.5 pb-1 text-[11px] font-medium text-subtle-foreground">{label}</p>
          {items.map(item => {
            const at = index++;
            const Icon = item.icon;
            return (
              <div
                key={item.id}
                id={optionId(id, at)}
                role="option"
                aria-selected={at === active}
                // The input keeps focus: a press chooses without blurring it.
                onMouseDown={event => event.preventDefault()}
                onClick={() => onChoose(item)}
                onMouseMove={() => { if (at !== active) onActive(at); }}
                className={cn('flex cursor-default items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-[13px]', at === active && 'bg-accent text-accent-foreground')}
              >
                {Icon && <Icon aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />}
                <span className="min-w-0 truncate">{item.label}</span>
                {item.detail && <span className="ml-auto min-w-0 shrink truncate pl-3 text-xs text-subtle-foreground">{item.detail}</span>}
              </div>
            );
          })}
        </div>
      ))}
    </div>
  );
}
