import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as delay } from 'node:timers/promises';
import { personaHits } from '../../../apps/core/src/testing/persona.js';

export const probePrompt = 'Reply with OK.';
if (personaHits({ probePrompt }).length) throw Error('probe_persona_check_failed');

type Outage = { at: string; reason: string; step: string; model: string; requestIndex: number };
type Unavailable = Record<string, Outage>;
type Attempt = { parent: Attempt | undefined; calls: any[]; routes: Set<string>; fault?: Outage };

export class UpstreamRecovery {
  readonly voids: (Outage & { instance: string; calls: number[] })[] = [];
  private readonly current = new AsyncLocalStorage<Attempt>();
  private readonly routes = new Map<string, Attempt>();
  private readonly shutdown = new AbortController();
  private waiting: Promise<void> | undefined;
  private stopped = false;

  constructor(private readonly check: () => void, private readonly stop: (reason: string) => void,
    private readonly abort: (route: string) => void, private readonly probe: (model: string) => Promise<boolean>,
    private readonly unavailable: Unavailable, private readonly save: () => Promise<void>,
    private readonly interval = 5 * 60_000, private readonly limit = 12 * 60 * 60_000) {}

  bind(route: string) {
    const attempt = this.current.getStore();
    if (!attempt) return;
    this.routes.set(route, attempt);
    attempt.routes.add(route);
  }

  track(route: string, row: any) {
    for (let attempt = this.routes.get(route); attempt; attempt = attempt.parent) attempt.calls.push(row);
  }
  blocked(route: string) { return Boolean(this.routes.get(route)?.fault); }
  checkRoute(route: string) {
    this.check();
    if (this.blocked(route)) throw Error('upstream_interrupted');
  }

  fail(route: string, reason: string, row: any) {
    const attempt = this.routes.get(route);
    const fault = { at: new Date().toISOString(), reason, step: row.step ?? route, model: row.model, requestIndex: row.index };
    this.unavailable[row.model] ??= fault;
    if (!attempt || attempt.fault) return;
    attempt.fault = fault;
    for (const id of attempt.routes) this.abort(id);
  }

  async ready() {
    this.check();
    if (this.stopped) throw Error('upstream_void_limit');
    while (Object.keys(this.unavailable).length) {
      this.waiting ??= this.recover().finally(() => { this.waiting = undefined; });
      await this.waiting;
      this.check();
      if (this.stopped) throw Error('upstream_void_limit');
    }
  }

  private async recover() {
    while (Object.keys(this.unavailable).length) {
      const deadline = Math.min(...Object.values(this.unavailable).map(fault => Date.parse(fault.at) + this.limit));
      try {
        await delay(Math.max(0, Math.min(this.interval, deadline - Date.now())), undefined, { signal: this.shutdown.signal });
      } catch (error) {
        this.check();
        throw error;
      }
      this.check();
      if (Date.now() >= deadline) {
        this.stop('upstream_unavailable_12h');
        this.check();
      }
      for (const model of Object.keys(this.unavailable)) {
        if (await this.probe(model)) {
          delete this.unavailable[model];
          await this.save();
        }
        this.check();
      }
    }
  }

  async run<T>(label: string, planned: number, operation: () => Promise<T>, discard?: (routes: string[]) => void, judge = false): Promise<T> {
    for (;;) {
      const parent = this.current.getStore();
      if (parent?.fault) throw Error('upstream_interrupted');
      await this.ready();
      if (parent?.fault) throw Error('upstream_interrupted');
      const attempt: Attempt = { parent, calls: [], routes: new Set() };
      let result: T;
      let failed = false;
      let error: unknown;
      try { result = await this.current.run(attempt, operation); }
      catch (caught) { failed = true; error = caught; }
      finally { for (const route of attempt.routes) this.routes.delete(route); }
      if (attempt.fault && !judge) {
        const calls = attempt.calls.map(row => { row.voided = true; return row.index; });
        this.voids.push({ instance: label, ...attempt.fault, calls });
        discard?.([...attempt.routes]);
        if (this.voids.length > planned) this.stopped = true;
      }
      this.check();
      if (this.stopped && attempt.fault) throw Error('upstream_void_limit');
      if (attempt.fault) continue;
      if (failed) throw error;
      return result!;
    }
  }

  close() { this.shutdown.abort(); }
}
