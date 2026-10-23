/** Receipt-time ordering includes asynchronous authorization and survives caller timeout. */
export function createRunNowArrivalOrder() {
  const tails = new Map<string, Promise<void>>();
  return function enqueue(key: string, run: () => Promise<void>) {
    const operation = (tails.get(key) ?? Promise.resolve()).then(run);
    const tail = operation.catch(() => {}); tails.set(key, tail);
    void tail.then(() => { if (tails.get(key) === tail) tails.delete(key); });
    return operation;
  };
}
