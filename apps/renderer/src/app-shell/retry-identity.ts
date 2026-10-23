/**
 * Wraps a create call so a retry after an unknown outcome reuses the same id. The Engine
 * treats a repeated id as the same request, so a lost reply never makes a second item.
 * A new id is drawn only after a confirmed success.
 */
export function withRetryIdentity<T>(create: (id: string) => Promise<T>, newId: () => string = () => crypto.randomUUID()) {
  let pending: string | null = null;
  return async () => {
    pending ??= newId();
    const result = await create(pending);
    pending = null;
    return result;
  };
}
