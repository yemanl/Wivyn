import { SquareTerminalIcon } from 'lucide-react';
import { useWorkspace } from '@/app-shell/workspace';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { ShowAll, useClamp } from '@/trace/clamp';
import type { ToolItem } from '@/trace/describe';
import { commandOf, processOf, TERMINAL_PANEL } from './processes';
import { useFocus } from './use-processes';

const terminal = 'overflow-x-auto px-3 font-mono text-xs leading-5 whitespace-pre-wrap break-all';

/**
 * What a process tool's row opens to: the command, what the call read of its output, and a way to the process in the
 * Terminal panel, where its output keeps growing.
 */
export function ProcessCallBody({ item }: { item: ToolItem }) {
  const { openPanel } = useWorkspace();
  const focus = useFocus(state => state.focus);
  const process = processOf(item);
  const command = commandOf(item);
  const { shown, hidden, expand } = useClamp(item.output ? item.output.split('\n') : [], 'tail');
  return (
    <div className="overflow-hidden rounded-xl border border-line-soft bg-well">
      {command && <pre className={cn(terminal, 'pt-2', !shown.length && 'pb-2')}><span className="text-subtle-foreground select-none">$ </span>{command}</pre>}
      <ShowAll hidden={hidden} onClick={expand} before />
      {shown.length > 0 && <pre className={cn(terminal, 'pb-2 text-muted-foreground', !command && 'pt-2')}>{shown.join('\n')}</pre>}
      {process && (
        <div className="flex border-t border-line-soft px-1.5 py-1">
          <Button variant="ghost" size="xs" className="text-subtle-foreground" onClick={() => { focus(process.id); openPanel(TERMINAL_PANEL); }}>
            <SquareTerminalIcon aria-hidden="true" />在终端中查看
          </Button>
        </div>
      )}
    </div>
  );
}
