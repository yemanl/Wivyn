const isCjkCodeUnit = (code: number) =>
  (code >= 0x4e00 && code <= 0x9fff) ||
  (code >= 0x3400 && code <= 0x4dbf) ||
  (code >= 0x3000 && code <= 0x30ff) ||
  (code >= 0xac00 && code <= 0xd7af) ||
  (code >= 0xf900 && code <= 0xfaff) ||
  (code >= 0xff00 && code <= 0xffef);

/**
 * CJK-aware token estimation (~1.5 chars/token for CJK, configurable `otherCharsPerToken`
 * for ASCII/other; defaults to 4).
 */
export function estimateTextTokensWithRatio(text: string, otherCharsPerToken = 4): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff && i + 1 < text.length) {
      const next = text.charCodeAt(i + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        const cp = ((code - 0xd800) << 10) + (next - 0xdc00) + 0x10000;
        i++;
        if (cp >= 0x20000 && cp <= 0x2fa1f) cjk++;
        else other++;
        continue;
      }
    }
    if (isCjkCodeUnit(code)) cjk++;
    else other++;
  }
  return Math.ceil(cjk / 1.5 + other / otherCharsPerToken);
}

/** CJK-aware token estimation (~1.5 chars/token for CJK, ~4 chars/token for ASCII/other). */
export function estimateTextTokens(text: string): number {
  return estimateTextTokensWithRatio(text, 4);
}

/**
 * Pi-aligned context occupancy token estimation (~3.5 chars/token for ASCII/other matching Pi Durable's
 * compaction estimator, and ~1.5 chars/token for CJK so CJK-heavy contexts stay conservatively bounded).
 */
export function estimateOccupancyTextTokens(text: string): number {
  return estimateTextTokensWithRatio(text, 3.5);
}
