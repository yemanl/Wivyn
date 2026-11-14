export const stripInner = (text: string): string => text.replace(/<inner\b[^>]*>[\s\S]*?(?:<\/inner\s*>|$)/gi, '');
