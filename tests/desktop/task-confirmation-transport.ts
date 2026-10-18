export interface TaskAdmissionSeam { installed: boolean; dropped: number; restore(): void }

/** Spec-local Main callback; it must serialize without closing over runner imports. */
export function withholdTaskAdmissionsInMain(_electron: unknown, maximum: number) {
  if (!Number.isSafeInteger(maximum) || maximum < 1 || maximum > 64) throw new Error('Invalid test admission bound');
  // Both pinned Node runtimes support this builtin lookup in ESM and inspector callbacks.
  const { EventEmitter } = process.getBuiltinModule('events');
  const emit = EventEmitter.prototype.emit;
  let restorePost: (() => void) | undefined;
  const state: TaskAdmissionSeam = { installed: false, dropped: 0, restore() {
    if (EventEmitter.prototype.emit === intercept) EventEmitter.prototype.emit = emit;
    restorePost?.();
  } };
  (globalThis as typeof globalThis & { __confirmationSeam?: TaskAdmissionSeam }).__confirmationSeam = state;
  function intercept(this: InstanceType<typeof EventEmitter> & { postMessage?: (request: unknown) => void }, name: string | symbol, ...args: unknown[]) {
    const reply = args[0] as { schemaVersion?: unknown; kind?: unknown } | undefined;
    if (name === 'message' && reply?.schemaVersion === 1 && reply.kind === 'health' && typeof this.postMessage === 'function') {
      EventEmitter.prototype.emit = emit;
      const worker = this; const post = worker.postMessage!;
      function withhold(request: unknown) {
        const input = request as { schemaVersion?: unknown; operation?: unknown } | undefined;
        if (input?.schemaVersion === 7 && input.operation === 'task_admit' && state.dropped < maximum) {
          state.dropped++; if (state.dropped === maximum) state.restore(); return;
        }
        return post.call(worker, request);
      }
      restorePost = () => { if (worker.postMessage === withhold) worker.postMessage = post; };
      worker.postMessage = withhold; state.installed = true;
    }
    return Reflect.apply(emit, this, [name, ...args]);
  }
  EventEmitter.prototype.emit = intercept;
}
