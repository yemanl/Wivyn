/** Wall-clock timestamp helper used as default when a module helper runs outside a `ModuleContext`. */
export const systemNow = (): number => Date.now();
