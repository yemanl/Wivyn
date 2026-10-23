import { CircleCheck, CircleAlert, LoaderCircle } from 'lucide-react';
import { useBridgeRead } from '@/lib/use-bridge-read';

const agentLabel = {
  ready: 'Agent 已就绪',
  not_configured: '未配置模型',
  misconfigured: '模型设置无效',
  unavailable: 'Agent 不可用',
} as const;

/** Foundation placeholder: proves the bridge, tokens and providers work. The app shell replaces it. */
export function App() {
  const [health] = useBridgeRead(wivyn => wivyn.getHealth(), { everyMs: 1000 });
  return (
    <main className="grid h-full place-items-center [-webkit-app-region:drag]">
      <div className="flex flex-col items-center gap-3">
        <h1 className="text-xl font-medium tracking-wide text-foreground">Wivyn</h1>
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          {health.status === 'loading' && <><LoaderCircle className="size-4 animate-spin" aria-hidden /> 正在连接</>}
          {health.status === 'ready' && <>
            {health.value.agent === 'ready'
              ? <CircleCheck className="size-4 text-live" aria-hidden />
              : <CircleAlert className="size-4 text-destructive" aria-hidden />}
            {agentLabel[health.value.agent]}
          </>}
          {health.status === 'failed' && <><CircleAlert className="size-4 text-destructive" aria-hidden /> Engine 不可用</>}
        </p>
      </div>
    </main>
  );
}
