import type { Health } from '@wivyn/contracts';
import { cn } from '@/lib/utils';
import type { BridgeRead } from '@/lib/use-bridge-read';

export type Engine = 'connecting' | 'offline' | 'no_model' | 'ready';

/** The Engine starts after the window, so early failures read as "connecting" until it has answered once or the start-up grace is over. */
export function engineOf(health: BridgeRead<Health>, startupOver: boolean): Engine {
  if (health.status === 'loading') return 'connecting';
  if (health.status === 'failed') return startupOver ? 'offline' : 'connecting';
  return health.value.agent === 'ready' ? 'ready' : 'no_model';
}

const label: Record<Engine, string> = {
  connecting: '正在连接 Engine',
  offline: 'Engine 已断开',
  no_model: '模型未就绪',
  ready: 'Engine 已连接',
};

const dot: Record<Engine, string> = {
  connecting: 'bg-waiting',
  offline: 'bg-destructive',
  no_model: 'bg-waiting',
  ready: 'bg-success',
};

/** Quiet status line at the foot of the sidebar; only the dot stays when the sidebar is collapsed. */
export function EngineDot({ engine }: { engine: Engine }) {
  return (
    <div role="status" title={label[engine]} className="flex h-8 items-center gap-2 px-2 text-xs text-subtle-foreground">
      <span className="grid size-4 shrink-0 place-items-center" aria-hidden>
        <span className={cn('size-2 rounded-full', dot[engine])} />
      </span>
      <span className="truncate group-data-[collapsible=icon]:hidden">{label[engine]}</span>
    </div>
  );
}

const notice: Partial<Record<Engine, { text: string; tone: string }>> = {
  offline: { text: 'Engine 已断开，界面暂时只读。正在重新连接…', tone: 'bg-destructive-soft text-destructive' },
  no_model: { text: '模型未配置或设置无效，暂时不能发送消息。', tone: 'bg-muted text-waiting' },
};

/** A strip under the top bar, only while something stops the owner from working. */
export function EngineNotice({ engine }: { engine: Engine }) {
  const shown = notice[engine];
  if (!shown) return null;
  return <p role="alert" className={cn('px-4 py-2 text-[13px]', shown.tone)}>{shown.text}</p>;
}
