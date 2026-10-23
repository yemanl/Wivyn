import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { cn } from '@/lib/utils';

type Props = { icon: LucideIcon; iconTone?: string | undefined; title: string; line: ReactNode; control?: ReactNode; children?: ReactNode };

/** A setting that has nothing to open: WorkRow's two lines and a control, with optional content always shown below. */
export function SettingRow({ icon: Icon, iconTone, title, line, control, children }: Props) {
  return (
    <li className="rounded-lg">
      <div className="flex items-center gap-3 px-3 py-2.5">
        <Icon className={cn('size-4 shrink-0 text-subtle-foreground', iconTone)} aria-hidden="true" />
        <div className="min-w-0 flex-1">
          <span className="block truncate text-sm text-foreground">{title}</span>
          <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-subtle-foreground">{line}</span>
        </div>
        {control && <div className="flex shrink-0 items-center gap-2">{control}</div>}
      </div>
      {children && <div className="px-3 pb-3 pl-10">{children}</div>}
    </li>
  );
}
