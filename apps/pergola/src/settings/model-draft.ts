export function createDraftIdentity() {
  let revision = 0;
  let pending = false;
  let disposed = false;
  return {
    invalidate() { revision++; pending = false; },
    begin() { if (pending || disposed) return undefined; pending = true; return revision; },
    current(token: number) { return !disposed && token === revision; },
    finish(token: number) { if (token === revision) pending = false; },
    dispose() { disposed = true; revision++; pending = false; },
  };
}
export function sameModelEndpoint(left: string, right: string) {
  try { return new URL(left).href.replace(/\/+$/, '') === new URL(right).href.replace(/\/+$/, ''); } catch { return false; }
}
