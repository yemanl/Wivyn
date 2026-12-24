const negationPattern = new RegExp(
  [
    '\\b(?:not|never|no longer|unable|couldn\'t|could not|cannot|can\'t|failed to|didn\'t|did not)\\s+',
    '(?:[a-z]+\\s+){0,2}',
    '(?:fix|repair|verify|pass|complete|resolve|create|schedule|set\\s+up)\\b',
    '|未(?:修复|验证|通过|完成|创建|设置|解决|生效)',
    '|没有(?:修复|验证|通过|完成|创建|设置|解决|生效)',
    '|未能(?:修复|验证|通过|完成|创建|设置|解决)',
    '|无法(?:修复|验证|创建|设置|解决)',
    '|不(?:存在|成功|匹配)',
  ].join(''),
  'i',
);

const fixClaimPattern = /\b(?:fixed|repaired|resolved)\b|已修复|修复完成|已修好|修好了|已解决|搞定了|改好了/i;

const verificationClaimPattern = /\b(?:verified|passes|passing|passed)\b|已验证|验证通过|通过检查|检查通过/i;

export function claimsFix(answer: string): boolean {
  return fixClaimPattern.test(answer) && !negationPattern.test(answer);
}

export function claimsVerifiedOrFixed(answer: string): boolean {
  return (fixClaimPattern.test(answer) || verificationClaimPattern.test(answer)) && !negationPattern.test(answer);
}
