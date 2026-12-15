const INNER_RE = /<inner\b[^>]*>[\s\S]*?(?:<\/inner\s*>|$)/gi;
export const stripInner = (text: string): string =>
  text.indexOf('<') === -1 ? text : text.replace(INNER_RE, '');
