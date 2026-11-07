import type { AgentReadiness } from '@wivyn/accord';
import type { BridgeRead } from '@/lib/use-bridge-read';

export type Engine = 'connecting' | 'offline' | 'no_model' | 'ready';

/** The Engine starts after the window, so early failures read as "connecting" until it has answered once or the start-up grace is over. */
export function engineOf(readiness: BridgeRead<AgentReadiness>, startupOver: boolean): Engine {
  if (readiness.status === 'loading') return 'connecting';
  if (readiness.status === 'failed') return startupOver ? 'offline' : 'connecting';
  return readiness.value === 'ready' ? 'ready' : 'no_model';
}

/**
 * The Engine should go unnoticed: nothing shows while it works. Only a lost connection, which
 * makes the window read-only, earns a quiet line in the title strip. A missing model is the
 * composer's business, where it actually stops the owner.
 */
export function EngineIndicator({ engine }: { engine: Engine }) {
  if (engine !== 'offline') return null;
  return (
    <p role="status" className="flex items-center gap-1.5 text-xs text-subtle-foreground">
      <span aria-hidden className="size-1.5 rounded-full bg-destructive" />
      Heartwood 已断开，正在重连
    </p>
  );
}
