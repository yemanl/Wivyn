import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { ENGINE_URL, HealthSchema } from '@wivyn/contracts';
import type { ConnectionState } from '@wivyn/contracts';
import './style.css';

function App() {
  const [connection, setConnection] = useState<ConnectionState>({ kind: 'checking' });
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const response = await fetch(`${ENGINE_URL}/health`, {
          signal: AbortSignal.any([controller.signal, AbortSignal.timeout(2_000)]), cache: 'no-store',
        });
        if (!response.ok) throw new Error(`Engine returned HTTP ${response.status}.`);
        const health = HealthSchema.parse(await response.json());
        if (!controller.signal.aborted) setConnection({ kind: 'connected', health });
      } catch {
        if (!controller.signal.aborted) setConnection({ kind: 'disconnected', reason: 'The local engine is not responding. Start it with pnpm dev, then retry.' });
      }
      if (!controller.signal.aborted) timer = setTimeout(() => { void check(); }, 3_000);
    }
    void check();
    return () => { controller.abort(); clearTimeout(timer); };
  }, [retry]);

  return <main>
    <header><p className="wordmark">Wivyn</p><p className="tagline">Grows with you.</p></header>
    <section aria-labelledby="heading">
      <p className="eyebrow">Local workspace</p>
      <h1 id="heading">A place to begin.</h1>
      <p className="intro">Your agent starts here. This first build connects to your local engine.</p>
      <div className={`connection ${connection.kind}`}>
        <div role="status" aria-live="polite" aria-atomic="true">
          <h2>{connection.kind === 'checking' ? 'Checking engine' : connection.kind === 'connected' ? 'Engine connected' : 'Engine disconnected'}</h2>
          <p>{connection.kind === 'connected' ? `Engine available. Agent ${connection.health.agent.replaceAll('_', ' ')}.` : connection.kind === 'disconnected' ? connection.reason : 'Checking the local connection…'}</p>
        </div>
        <button type="button" onClick={() => { setConnection({ kind: 'checking' }); setRetry(value => value + 1); }}>Check connection</button>
      </div>
      <aside><h2>Chat is coming next</h2><p>The diagnostic HTTP API supports durable conversations. The chat interface comes next.</p></aside>
    </section>
    <footer>Runs on this device. Model access requires engine configuration.</footer>
  </main>;
}

const root = document.getElementById('root');
if (root === null) throw new Error('Missing application root.');
createRoot(root).render(<App />);
