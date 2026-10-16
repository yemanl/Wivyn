import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { once } from 'node:events';
import { TextDecoder } from 'node:util';
import { parseJSONRPCMessage, type JSONRPCMessage, type Transport } from '@modelcontextprotocol/client';
import { LIMITS, McpError, type CheckedConfig } from './policy.js';

/** SDK stdio inherits ambient variables; this adapter owns the exact spawn boundary. */
export class SafeStdioTransport implements Transport {
  onclose: Transport['onclose']; onerror: Transport['onerror']; onmessage: Transport['onmessage'];
  private child: ChildProcessWithoutNullStreams | undefined;
  private closing: Promise<void> | undefined;
  private notified = false;
  private bytes = Buffer.alloc(0);
  private received = 0;
  constructor(private readonly config: CheckedConfig) {}
  get pid() { return this.child?.pid; }
  async start() {
    if (this.child || this.closing) throw new McpError('unavailable');
    const child = spawn(this.config.executable, this.config.args, {
      cwd: this.config.cwd, env: { ...this.config.env }, shell: false,
      stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32',
    });
    this.child = child;
    let stderrBytes = 0;
    child.stderr.on('data', (chunk: Buffer) => {
      stderrBytes += chunk.length;
      if (stderrBytes > LIMITS.wireBytes) this.stopWithError();
    }); // Never inherit/log untrusted stderr or retain its bytes.
    child.stdin.on('error', () => this.stopWithError());
    child.on('error', () => this.stopWithError());
    child.on('exit', () => { if (!this.notified) { this.notified = true; this.onclose?.(); } void this.close(); });
    child.stdout.on('data', (chunk: Buffer) => {
      this.received += chunk.length;
      // A connection has a finite traffic budget, including unsolicited notifications.
      if (this.received > LIMITS.wireBytes * 32 || this.bytes.length + chunk.length > LIMITS.wireBytes) return this.stopWithError();
      this.bytes = Buffer.concat([this.bytes, chunk]);
      let end: number;
      while ((end = this.bytes.indexOf(10)) !== -1) {
        const line = this.bytes.subarray(0, end); this.bytes = this.bytes.subarray(end + 1);
        try {
          const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(line));
          const message = parseJSONRPCMessage(parsed);
          this.onmessage?.(message);
        } catch { this.stopWithError(); return; }
      }
    });
    await once(child, 'spawn');
  }
  private stopWithError() { this.onerror?.(new McpError('unavailable')); void this.close(); }
  async send(message: JSONRPCMessage) {
    const child = this.child;
    const data = JSON.stringify(message) + '\n';
    if (!child || this.closing || child.exitCode !== null || Buffer.byteLength(data) > LIMITS.wireBytes) throw new McpError('unavailable');
    await new Promise<void>((resolve, reject) => child.stdin.write(data, error => error ? reject(new McpError('unavailable')) : resolve()));
  }
  close(): Promise<void> {
    return this.closing ??= this.teardown();
  }
  private async teardown() {
    const child = this.child;
    if (!child) return;
    const signal = (sig: NodeJS.Signals) => {
      try { if (process.platform !== 'win32' && child.pid) process.kill(-child.pid, sig); else child.kill(sig); } catch { /* Already exited. */ }
    };
    const exited = !child.pid || child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise<void>(resolve => child.once('exit', () => resolve()));
    signal('SIGTERM');
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([exited, new Promise<void>(resolve => { timer = setTimeout(resolve, LIMITS.shutdownMs); })]);
    clearTimeout(timer);
    signal('SIGKILL');
    await exited;
    child.stdin.destroy(); child.stdout.destroy(); child.stderr.destroy();
    if (!this.notified) { this.notified = true; this.onclose?.(); }
  }
}
