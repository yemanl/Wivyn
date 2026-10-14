import { createRoot } from 'react-dom/client';
import type { DesktopBridge } from '@wivyn/contracts';
import { useConversation } from './useConversation';
import { Transcript } from './Transcript';
import './style.css';
declare global { interface Window { wivyn: DesktopBridge } }

function App() {
  const { health, snapshot, connected, draft, setDraft, unknown, sending, error, submit } = useConversation();
  const ready = connected && health?.agent === 'ready';
  const status = !connected ? snapshot ? 'Engine disconnected' : 'Connecting to Engine' : health?.agent === 'ready' ? 'Engine ready' : health?.agent === 'not_configured' ? 'Model not configured' : 'Model unavailable';
  const detail = !connected ? snapshot ? 'History and your draft remain here. Reopen Wivyn to reconnect.' : 'Opening your local conversation.' : !ready ? 'History is readable. Configure a model and reopen Wivyn to send.' : sending ? 'Confirming admission…' : unknown ? 'Admission unknown — original request retained.' : 'Saved history stays on this device.';
  return <main className="workspace">
    <header className="context-bar">
      <h1>Wivyn</h1>
      <div className="context-title"><span>Conversation</span><span className="context-subtitle">Local history</span></div>
      {snapshot && <details className="conversation-info"><summary aria-label="Conversation information">Info</summary>
        <div className="info-panel"><strong>One saved conversation</strong><p>Conversation ID</p><span aria-label="Conversation ID">{snapshot.conversationId}</span><p>Messages and completed replies are restored when you reopen Wivyn.</p></div>
      </details>}
    </header>
    <Transcript snapshot={snapshot} awaitingAdmission={unknown} />
    <footer className="writing-dock">
      <div className="composer-column">
        <div className="connection" role="status" aria-live="polite"><span className={`status-dot ${ready ? 'ready' : ''}`} aria-hidden="true" /><strong>{status}</strong><span className="status-detail">{detail}</span></div>
        <form className="composer" onSubmit={event => { event.preventDefault(); void submit(); }}>
          <label htmlFor="message">Message</label>
          <textarea id="message" aria-describedby="composer-help" placeholder={unknown ? undefined : 'Write a message…'} value={draft} readOnly={unknown} maxLength={4000} autoFocus onChange={event => setDraft(event.target.value)} onKeyDown={event => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing && event.nativeEvent.keyCode !== 229) { event.preventDefault(); void submit(); }
          }} />
          <div className="composer-actions"><span id="composer-help">{unknown ? 'Original message retained for safe retry' : 'Enter to send · Shift+Enter for a new line'}</span>
            <button type="submit" disabled={!ready || sending || !draft.trim()}>{unknown ? 'Retry admission' : 'Send'}<span aria-hidden="true">{unknown ? '↻' : '↑'}</span></button>
          </div>
        </form>
        {error && <p className="error" role="alert">{error}</p>}
      </div>
    </footer>
  </main>;
}
createRoot(document.getElementById('root')!).render(<App />);
