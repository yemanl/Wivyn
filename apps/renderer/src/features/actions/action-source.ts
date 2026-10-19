/** A source is captured before authorization can remove its initiating control. */
export type ActionSource = ReturnType<typeof captureActionSource>;
export function usableActionSource(node: HTMLElement | null | undefined): node is HTMLElement {
  return !!node && node !== node.ownerDocument.body && node !== node.ownerDocument.documentElement
    && node.isConnected && node.tabIndex >= 0 && !node.closest('[hidden], [inert]')
    && !node.matches(':disabled, [aria-disabled="true"]') && node.getClientRects().length > 0;
}
export function captureActionSource(origin: HTMLElement | null, resolve: () => HTMLElement | null = () => null, doc: Document = document) {
  let moved = false;
  let preferred: HTMLElement | null = null;
  const listener = (event: FocusEvent) => {
    const node = event.target as HTMLElement | null;
    if (node && node !== doc.body && node !== origin) { moved = true; preferred = node; }
  };
  doc.addEventListener('focusin', listener);
  function finish() { doc.removeEventListener('focusin', listener); return !moved; }
  function restore(fallback: () => HTMLElement | null = () => null) {
    if (doc.activeElement !== doc.body) return false;
    const target = [preferred, origin, resolve(), fallback()].find(usableActionSource);
    if (!target) return false;
    target.focus({ preventScroll: true }); return true;
  }
  return {
    finish, dispose: finish, restore,
    restoreFailure() { finish(); return !moved && restore(); },
  };
}
