import { CircleCheck, CircleAlert, LoaderCircle } from 'lucide-react';
import { useBridgeRead } from '@/lib/use-bridge-read';

const agentLabel = {
  ready: 'Agent ready',
  not_configured: 'No model configured',
  misconfigured: 'Model settings are invalid',
  unavailable: 'Agent unavailable',
} as const;

/** Foundation placeholder: proves the bridge, tokens and providers work. The app shell replaces it. */
export function App() {
  const [health] = useBridgeRead(wivyn => wivyn.getHealth(), { everyMs: 1000 });
  return (
    <main className="grid h-full place-items-center [-webkit-app-region:drag]">
      <div className="flex flex-col items-center gap-3">
        <h1 className="text-xl font-medium tracking-wide text-foreground">Wivyn</h1>
        <p role="status" className="flex items-center gap-2 text-muted-foreground">
          {health.status === 'loading' && <><LoaderCircle className="size-4 animate-spin" aria-hidden /> Connecting</>}
          {health.status === 'ready' && <>
            {health.value.agent === 'ready'
              ? <CircleCheck className="size-4 text-live" aria-hidden />
              : <CircleAlert className="size-4 text-destructive" aria-hidden />}
            {agentLabel[health.value.agent]}
          </>}
          {health.status === 'failed' && <><CircleAlert className="size-4 text-destructive" aria-hidden /> Engine unavailable</>}
        </p>
      </div>
    </main>
  );
}
