/** A path as the owner reads it: their home folder shortened to `~`. */
export const homePath = (path: string) => path.replace(/^\/Users\/[^/]+/, '~');
