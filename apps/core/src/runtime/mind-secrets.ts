export type SecretTier = 'tier_a' | 'tier_b';
export type SecretCategory = 'password' | 'token' | 'payment_card' | 'email' | 'phone' | 'street_address';

export type SecretSpan = {
  tier: SecretTier;
  category: SecretCategory;
  start: number;
  end: number;
};

export const SAVED_ELSEWHERE = 'saved elsewhere';
export const BLOCKED_SECRET_MESSAGE =
  'Not stored in memory (saved elsewhere). Credentials, tokens, passwords, and payment cards must never be saved in memory.';
export const BLOCKED_PII_MESSAGE =
  'Not stored in memory (saved elsewhere). Addresses, phone numbers, and email addresses are not persisted in memory.';
export const REDACTED_PII_MESSAGE =
  'Stored with sensitive contact details replaced as "saved elsewhere".';

function luhnValid(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = digits.charCodeAt(i) - 48;
    if (n < 0 || n > 9) return false;
    if (alt) {
      n *= 2;
      if (n > 9) n -= 9;
    }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

function isHighEntropySecret(value: string): boolean {
  if (value.length < 16) return false;
  let classes = 0;
  if (/[a-z]/.test(value)) classes++;
  if (/[A-Z]/.test(value)) classes++;
  if (/\d/.test(value)) classes++;
  if (/[_\-+=/.,!@#$%^&*~:]/.test(value)) classes++;
  return classes >= 2;
}

const PASSWORD_PREDICATE_STOPWORDS = new Set([
  'required', 'optional', 'encrypted', 'hashed', 'stored', 'saved', 'managed', 'rotated', 'expired',
  'changed', 'updated', 'reset', 'unknown', 'missing', 'strong', 'weak', 'invalid', 'incorrect', 'wrong',
  'valid', 'correct', 'not', 'never', 'always', 'protected', 'shared', 'private', 'secret', 'configured',
  'enabled', 'disabled', 'set', 'needed', 'kept', 'held', 'in', 'on', 'at', 'by', 'for', 'from', 'very',
  'too', 'also', 'still', 'already', 'now', 'here', 'there', 'empty', 'blank', 'null', 'none', 'forgotten',
  'compromised', 'leaked', 'elsewhere',
]);

const CJK_PASSWORD_PREDICATE_STOPWORDS = new Set([
  '未知', '已重置', '已更新', '已修改', '已加密', '必填', '可选', '另存', '另存他处', '保密', '空的', '无', '没有', '管理器', '策略', '规则', '长度',
  '强度', '保护', '要求', '提示', '输入框', '过期', '已过期', '失效', '已失效', '错误', '正确', '不要', '不能', '必须', '应该', '需要', '已经',
  '保存', '格式', '列表', '生成', '生成器', '机制', '校验', '验证', '登录', '设置', '重设', '找回',
]);

const SPACE_CREDENTIAL_STOPWORDS = new Set([
  ...PASSWORD_PREDICATE_STOPWORDS,
  'manager', 'managers', 'management', 'policy', 'policies', 'rule', 'rules', 'resets', 'rotation', 'rotate',
  'hashing', 'hash', 'hashes', 'field', 'fields', 'prompt', 'prompts', 'vault', 'vaults', 'store', 'storage',
  'change', 'changes', 'requirement', 'requirements', 'protection', 'encryption', 'leak', 'leaks',
  'compromise', 'recovery', 'authentication', 'auth', 'login', 'check', 'checks', 'validation', 'validator',
  'generator', 'sharing', 'reuse', 'complexity', 'length', 'expiry', 'expiration', 'history', 'hint',
  'hints', 'file', 'files', 'list', 'entry', 'entries', 'format', 'formats', 'input', 'inputs', 'code',
  'codes', 'must', 'should', 'will', 'would', 'can', 'could', 'may', 'might', 'shall', 'has', 'have', 'had',
  'does', 'do', 'did', 'be', 'being', 'been', 'are', 'were', 'is', 'was', 'to', 'of', 'with', 'without',
  'as', 'or', 'and', 'but', 'if', 'when', 'where', 'that', 'which', 'who', 'this', 'these', 'those', 'the',
  'a', 'an', 'it', 'its', 'only', 'so', 'than', 'into', 'onto', 'over', 'under', 'before', 'after', 'during',
  'until', 'unless', 'instead', 'rather', 'every', 'each', 'all', 'any', 'some', 'more', 'less', 'again',
  'back', 'off', 'out', 'up', 'down', 'then', 'expires', 'expired', 'required', 'sent', 'via', 'using',
]);

const BEARER_STOPWORDS = new Set([
  'token', 'tokens', 'auth', 'authentication', 'authorization', 'header', 'headers', 'scheme', 'prefix',
  'format', 'credential', 'credentials', 'value', 'values', 'string', 'placeholder', 'example', 'required',
  'missing', 'expired', 'invalid', 'valid', 'only', 'mode', 'type', 'based', 'flow', 'saved', 'elsewhere',
  'secret', 'secrets', 'key', 'keys', 'access', 'refresh', 'client', 'server', 'request', 'requests',
  'response', 'responses', 'bearer', 'basic',
]);

function isSavedElsewhereTail(text: string, matchStart: number, value: string): boolean {
  const lower = value.trim().toLocaleLowerCase('en');
  if (lower === SAVED_ELSEWHERE) return true;
  if (lower === 'saved') {
    const rest = text.slice(matchStart).toLocaleLowerCase('en');
    if (/\bsaved\s+elsewhere\b/.test(rest)) return true;
  }
  return false;
}

function normalizeForSecretScan(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xff10 && code <= 0xff19) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code >= 0xff21 && code <= 0xff3a) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code >= 0xff41 && code <= 0xff5a) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x2018 || code === 0x2019 || code === 0xff07) {
      out += "'";
    } else if (code === 0xff1d) {
      out += '=';
    } else if (code === 0xff1a) {
      out += ':';
    } else if (code === 0x2010 || code === 0x2011 || code === 0x2012 || code === 0x2212 || code === 0xff0d) {
      out += '-';
    } else if (
      code === 0x00a0 ||
      code === 0x1680 ||
      (code >= 0x2000 && code <= 0x200a) ||
      code === 0x202f ||
      code === 0x205f ||
      code === 0x3000 ||
      code === 0xfeff
    ) {
      out += ' ';
    } else {
      out += text[i]!;
    }
  }
  return out;
}

export function canonicalizeForSecretScan(text: string): string {
  return normalizeForSecretScan(text.normalize('NFKC'))
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function hasValidCredentialLabelBoundary(text: string, labelStart: number): boolean {
  if (labelStart <= 0) return true;
  const prev = text[labelStart - 1]!;
  if (!/[A-Za-z0-9]/.test(prev)) return true;
  const first = text[labelStart] ?? '';
  // Allow only true camelCase boundaries (lowercase letter -> UPPERCASE label start, e.g. dbPassword, wifiPin).
  // Rejects lowercase substrings (`spin`) and digit-prefixed product names (`1Password`).
  return /[a-z]/.test(prev) && /[A-Z]/.test(first);
}

const PASSWORD_LABEL_SRC = 'password|passwd|pwd|passphrase';
// General qualifier phrase between a credential label and its assignment separator.
// Permits ordinary name/organization punctuation (e.g. Yahoo!, Acme, Inc., ACME (prod, east), U.S. Bank,
// AT&T, ACME/Prod, Wi-Fi, O'Reilly & Assoc., Ltd., https://example.com) while rejecting sentence/clause
// boundaries via isValidCredentialQualifier().
const CREDENTIAL_QUALIFIER_ATOM_SRC =
  '(?:\\([^()\\r\\n=]{1,80}\\)|"[^"\\r\\n=]{1,80}"|(?:[^\\s()";。；？?\\r\\n=:]|:(?=\\S))+)';
const CREDENTIAL_QUALIFIER_SRC =
  `((?:\\s*\\([^()\\r\\n=]{1,80}\\))?(?:\\s+(?:for|of|to|on|at|in)\\s+${CREDENTIAL_QUALIFIER_ATOM_SRC}(?:(?:\\s+(?=[^\\s(])|\\s*(?=\\())${CREDENTIAL_QUALIFIER_ATOM_SRC}){0,19}?)?)`;

const QUALIFIER_SENTENCE_STARTERS = new Set([
  'the', 'a', 'an', 'this', 'that', 'these', 'those', 'it', 'we', 'they', 'he', 'she', 'i', 'you',
  'there', 'here', 'my', 'our', 'your', 'his', 'her', 'their', 'all', 'every', 'each', 'some', 'no',
  'if', 'when', 'while', 'because', 'although', 'though', 'however', 'then', 'please', 'never',
  'always', 'do', "don't", 'does', 'did', 'also', 'but', 'so', 'yet', 'otherwise', 'therefore',
]);

const QUALIFIER_CLAUSE_CONJUNCTIONS = new Set([
  'but', 'so', 'yet', 'while', 'because', 'although', 'though', 'since', 'unless', 'until',
  'if', 'when', 'where', 'which', 'that', 'then', 'otherwise', 'however', 'therefore',
]);

function isValidCredentialQualifier(qualifier: string | undefined): boolean {
  if (!qualifier) return true;
  // Strip optional leading parenthesized qualifier and prepositional introducer.
  const stripped = qualifier
    .replace(/^\s*\([^()\r\n=]{1,80}\)/, '')
    .replace(/^\s+(?:for|of|to|on|at|in)\s+/i, '')
    .trim();
  if (!stripped) return true;
  // Treat balanced parenthesized groups and double-quoted names as atomic name tokens.
  const masked = stripped
    .replace(/\([^()\r\n=]{1,80}\)/g, ' __GROUP__ ')
    .replace(/"[^"\r\n=]{1,80}"/g, ' __GROUP__ ');
  const tokens = masked.split(/\s+/).filter(Boolean);
  for (let i = 0; i < tokens.length - 1; i++) {
    const cur = tokens[i]!;
    const next = tokens[i + 1]!;
    const nextLower = next.replace(/^['"(\[]+|['".,!?:;)\]]+$/g, '').toLocaleLowerCase('en');
    if (cur.endsWith('.')) {
      // Allow abbreviation immediately followed by a parenthesized qualifier (e.g. Acme, Inc. (prod)).
      if (next === '__GROUP__') continue;
      // Sentence break if period precedes a sentence-starting determiner/pronoun/conjunction.
      if (QUALIFIER_SENTENCE_STARTERS.has(nextLower)) return false;
      // Allow dotted initials (e.g. U.S., U.K., A.B.C.) before non-starter name words (e.g. U.S. Bank).
      if (/^(?:[\p{L}]\.){2,}$/u.test(cur)) continue;
      // Sentence break if lowercase word ends with period (e.g. "reasons. The", "logins. Atlas").
      if (/^[\p{Ll}]+\.$/u.test(cur)) return false;
      // Only permit short capitalized abbreviations/titles before another name word (e.g. St., Dr., Inc., Co., Ltd., Corp., Dept., Assoc.).
      if (!/^[\p{Lu}][\p{Ll}\p{Lu}'-]{0,5}\.$/u.test(cur)) return false;
    } else if (cur.endsWith('!')) {
      if (next === '__GROUP__') continue;
      // Lowercase exclamation (e.g. "reason! The") or followed by sentence starter is a sentence break.
      if (/^[\p{Ll}]+!$/u.test(cur) || QUALIFIER_SENTENCE_STARTERS.has(nextLower)) return false;
    } else if (cur.endsWith(',')) {
      if (QUALIFIER_CLAUSE_CONJUNCTIONS.has(nextLower)) return false;
      if (nextLower === 'and' || nextLower === 'or') {
        const afterNext = tokens[i + 2];
        const afterNextLower = afterNext
          ? afterNext.replace(/^['"(\[]+|['".,!?:;)\]]+$/g, '').toLocaleLowerCase('en')
          : '';
        if (QUALIFIER_SENTENCE_STARTERS.has(afterNextLower)) return false;
      }
    }
  }
  return true;
}

const CREDENTIAL_CODE_LABEL_SRC = [
  'recovery\\s+codes?',
  'backup\\s+codes?',
  'verification\\s+codes?',
  'auth(?:entication)?\\s+codes?',
  'security\\s+codes?',
  'confirmation\\s+codes?',
  'reset\\s+codes?',
  'invite\\s+codes?',
  'one[\\s-]time\\s+(?:codes?|password)',
  'otp',
  '2fa(?:\\s+codes?)?',
  'mfa(?:\\s+codes?)?',
  'pin(?:\\s+code)?',
  'passcode',
].join('|');

const TIER_A_PATTERNS: readonly {
  category: SecretCategory;
  pattern: RegExp;
  check?: (match: RegExpExecArray, text: string) => boolean;
}[] = [
  // URL credentials: scheme://user:pass@host
  {
    category: 'password',
    pattern: /\b[a-z][a-z0-9+.-]*:\/\/[^/\s:@]+:[^/\s@]+@[^\s]+/gi,
  },
  // Universal English password/passphrase/code assignments:
  // Supports compound/env/camelCase labels (DB_PASSWORD=..., dbPassword: ..., Wi-Fi password is: ...),
  // optional intervening prepositional qualifier phrases (e.g. "password for the router is hunter2"),
  // optional verb/preposition connectors (is, was, to, as, set to, changed to, equals),
  // and explicit separators (=, :, ->, =>, or spaced dash - / – / —).
  {
    category: 'password',
    pattern:
      new RegExp(
        `(?:(?<![A-Za-z0-9])|(?<=[a-z]))(?:${PASSWORD_LABEL_SRC}|${CREDENTIAL_CODE_LABEL_SRC})\\b["'\x60]?` +
          CREDENTIAL_QUALIFIER_SRC +
          `(?:\\s*(?:(?:is|was|are|were|equals?|set\\s+to|changed\\s+to|updated\\s+to|reset\\s+to)\\s*)?(=|:|->|=>|(?<=\\s)[-–—](?=\\s))\\s*|` +
          `\\s+(is|was|are|were|equals?|to|as|set\\s+to|changed\\s+to|updated\\s+to|reset\\s+to)\\s*(?:=|:|->|=>|[-–—])?\\s*)` +
          '(?:(["\x27`])([^\\r\\n]+?)\\4|([^\\s"\x27`,;。；，}\\]]{1,}))',
        'giu',
      ),
    check: (match, text) => {
      if (!hasValidCredentialLabelBoundary(text, match.index ?? 0)) return false;
      if (!isValidCredentialQualifier(match[1])) return false;
      const explicitSep = match[2];
      const proseConnector = match[3]?.toLocaleLowerCase('en');
      const quoted = match[5];
      const bare = match[6]?.replace(/[.!?,;:]+$/, '');
      const val = quoted ?? bare ?? '';
      if (!val) return false;
      if (/^[-–—=:>]+$/.test(val)) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (quoted !== undefined) return true;
      // Explicit key=value / key: value / key -> value assignments are never exempted by prose stopwords.
      if (explicitSep) return true;
      const lower = val.toLocaleLowerCase('en');
      if (PASSWORD_PREDICATE_STOPWORDS.has(lower)) return false;
      if (proseConnector === 'to') {
        const before = text.slice(Math.max(0, (match.index ?? 0) - 40), match.index ?? 0);
        const hasMutationVerb = /\b(?:change|changed|changing|set|setting|update|updated|updating|reset|resetting|switch|switched|rotate|rotated|assign|assigned|make)\b/i.test(before);
        if (!hasMutationVerb && !/[\d@#$%^&*!_+=\-]/.test(val) && SPACE_CREDENTIAL_STOPWORDS.has(lower)) return false;
        const INFINITIVE_VERBS = new Set([
          'log', 'login', 'sign', 'signin', 'access', 'unlock', 'open', 'enter', 'continue', 'proceed',
          'authenticate', 'verify', 'confirm', 'protect', 'secure', 'prevent', 'avoid', 'keep', 'save',
          'store', 'view', 'read', 'edit', 'delete', 'run', 'use', 'connect', 'join', 'get', 'start',
          'stop', 'download', 'install', 'deploy', 'commit', 'push', 'send', 'recover', 'restore',
          'work', 'ensure', 'allow', 'enable', 'disable', 'check', 'test', 'match', 'meet', 'satisfy',
          'comply', 'expire', 'rotate', 'change', 'default', 'something', 'anything',
        ]);
        if (!hasMutationVerb && INFINITIVE_VERBS.has(lower)) return false;
      } else if (proseConnector === 'as') {
        if (SPACE_CREDENTIAL_STOPWORDS.has(lower)) return false;
      }
      return true;
    },
  },
  // Space-separated English password / passphrase / recovery / verification / OTP / PIN credential values
  // Generic label + optional separator + value (e.g. "password hunter2", "recovery code 123456", "PIN 1234", "OTP 889900")
  {
    category: 'password',
    pattern:
      new RegExp(
        `(?<![A-Za-z])(?:(${PASSWORD_LABEL_SRC})|(${CREDENTIAL_CODE_LABEL_SRC}))\\b(?:#\\s*)?\\s+` +
          '(?:(["\x27`])([^\\r\\n]+?)\\3|([^\\s"\x27`,;。；，}\\]]{2,}))',
        'gi',
      ),
    check: (match, text) => {
      const isCodeLabel = Boolean(match[2]);
      const quoted = match[4];
      const bare = match[5]?.replace(/[.!?,;:]+$/, '');
      const val = quoted ?? bare ?? '';
      if (!val) return false;
      if (/^[-–—=:>]+$/.test(val)) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (quoted !== undefined) return true;
      const lower = val.toLocaleLowerCase('en');
      if (SPACE_CREDENTIAL_STOPWORDS.has(lower)) return false;
      if (isCodeLabel) {
        // Codes: digits, alphanumeric codes, or non-stopword tokens >= 4 chars
        if (/\d/.test(val)) return val.length >= 3;
        return val.length >= 4 && /^[A-Za-z0-9_-]+$/.test(val);
      }
      // Passwords/passphrases: any non-stopword token of length >= 3 (e.g. "hunter2", "swordfish", "P@ss!")
      return val.length >= 3;
    },
  },
  // Chinese password/passcode/verification/recovery code with explicit OR optional separator (e.g. "验证码 123456", "密码: abc", "把密码改为 hunter2")
  {
    category: 'password',
    pattern:
      new RegExp(
        '(?:密码|口令|通行码|验证码|动态码|校验码|安全码|恢复码|备用码|一次性密码)(?:\\s*[(（][^()（）\\r\\n=]{1,80}[)）])?' +
          '(?:\\s*(?:(?:是|为|改为|改成|设为|设置为|重置为|更新为)\\s*(?:=|:|：|->|=>|[-–—])?|(?:=|:|：|->|=>|[-–—]))\\s*' +
          '(?:(["\x27「『])([^\\r\\n]+?)["\x27」』]|([^\\s"\x27」』，。；,;]{1,}))|' +
          '\\s+(?:(["\x27「『])([^\\r\\n]+?)["\x27」』]|([^\\s"\x27」』，。；,;]{1,}))|' +
          '([A-Za-z0-9_@#$%^&*!+-]{4,}))',
        'gu',
      ),
    check: (match, text) => {
      const quoted = match[2] ?? match[5];
      const bare = (match[3] ?? match[6] ?? match[7])?.replace(/[.。!！?？]+$/u, '');
      const val = quoted ?? bare ?? '';
      if (!val) return false;
      if (/^[-–—=:>]+$/.test(val)) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (quoted !== undefined) return true;
      if (CJK_PASSWORD_PREDICATE_STOPWORDS.has(val)) return false;
      if (SPACE_CREDENTIAL_STOPWORDS.has(val.toLocaleLowerCase('en'))) return false;
      // When no explicit separator was used, require either ASCII/digit/symbol content or explicit space + >=2 non-stopword chars
      const hasExplicitSep = match[2] !== undefined || match[3] !== undefined;
      if (!hasExplicitSep && !/[A-Za-z0-9]/.test(val) && val.length < 3) return false;
      return true;
    },
  },
  // Known API token prefixes
  {
    category: 'token',
    pattern: new RegExp(
      '\\b(?:' +
        'sk-(?:proj-|ant-|live-|test-)?[A-Za-z0-9_-]{16,}|' +
        'gh[pousr]_[A-Za-z0-9_]{16,}|' +
        'github_pat_[A-Za-z0-9_]{20,}|' +
        'AKIA[0-9A-Z]{16}|' +
        'AIza[0-9A-Za-z_-]{20,}|' +
        'xox[baprs]-[0-9A-Za-z-]{10,}|' +
        'glpat-[A-Za-z0-9_-]{16,}|' +
        'npm_[A-Za-z0-9]{20,}|' +
        'pypi-[A-Za-z0-9_-]{20,}' +
        ')\\b',
      'g',
    ),
  },
  // Bearer token: any non-stopword opaque credential >= 6 chars (e.g. "Bearer abcdefghijkl", "Bearer abcDEF12345")
  {
    category: 'token',
    pattern: /\bBearer\s+([A-Za-z0-9._~+/=-]{6,})(?![A-Za-z0-9._~+/=-])/gi,
    check: (match, text) => {
      const val = match[1] ?? '';
      if (!val) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (BEARER_STOPWORDS.has(val.toLocaleLowerCase('en'))) return false;
      return true;
    },
  },
  // HTTP Authorization Token scheme (e.g. "Authorization: Token abcdefghijkl")
  {
    category: 'token',
    pattern: /\bAuthorization\s*:\s*Token\s+([A-Za-z0-9._~+/=-]{6,})(?![A-Za-z0-9._~+/=-])/gi,
    check: (match, text) => {
      const val = match[1] ?? '';
      if (!val) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (BEARER_STOPWORDS.has(val.toLocaleLowerCase('en'))) return false;
      return true;
    },
  },
  // HTTP Basic base64 credential (e.g. "Basic dXNlcjpwYXNz")
  {
    category: 'token',
    pattern: /\bBasic\s+([A-Za-z0-9+/]{8,}={0,2})(?![A-Za-z0-9+/=])/g,
    check: (match, text) => {
      const val = match[1] ?? '';
      if (!val) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (BEARER_STOPWORDS.has(val.toLocaleLowerCase('en'))) return false;
      const hasUpper = /[A-Z]/.test(val);
      const hasLower = /[a-z]/.test(val);
      const hasDigitOrSym = /[\d+/=]/.test(val);
      return (hasUpper && hasLower) || hasDigitOrSym;
    },
  },
  // JWT
  {
    category: 'token',
    pattern: /\beyJ[A-Za-z0-9_-]{6,}\.eyJ[A-Za-z0-9_-]{6,}\.[A-Za-z0-9_-]{6,}\b/g,
  },
  // PEM private key header
  {
    category: 'token',
    pattern: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]{0,4000}?(?:-----END [A-Z0-9 ]*PRIVATE KEY-----|$)/g,
  },
  // Explicit key=value / JSON assignments for token/api_key/secret labels (never exempted by prose stopwords)
  {
    category: 'token',
    pattern: new RegExp(
      '(?:(?<![A-Za-z0-9])|(?<=[a-z]))' +
        '(api[_ -]?key|access[_ -]?key|auth[_ -]?key|signing[_ -]?key|' +
        'encryption[_ -]?key|master[_ -]?key|session[_ -]?key|access[_ -]?token|' +
        'refresh[_ -]?token|auth[_ -]?token|client[_ -]?secret|secret[_ -]?key|' +
        'private[_ -]?key|token|secret)\\b(["\'`])?' +
        CREDENTIAL_QUALIFIER_SRC +
        '\\s*(?:(?:is|was)\\s*)?(=|:|->|=>)\\s*' +
        '(?:(["\'`])([^\\r\\n]+?)\\5|([^\\s"\'`,;。；，}\\]]{1,}))',
      'giu',
    ),
    check: (match, text) => {
      if (!hasValidCredentialLabelBoundary(text, match.index ?? 0)) return false;
      if (!isValidCredentialQualifier(match[3])) return false;
      const label = (match[1] ?? '').toLocaleLowerCase('en');
      const keyQuote = match[2];
      const sep = match[4] ?? '';
      const quoted = match[6];
      const bare = match[7]?.replace(/[.!?,;:]+$/, '');
      const val = quoted ?? bare ?? '';
      if (!val) return false;
      if (/^[-–—=:>]+$/.test(val)) return false;
      if (isSavedElsewhereTail(text, match.index ?? 0, val)) return false;
      if (sep !== ':' || keyQuote !== undefined) return true;
      if (label !== 'secret' || quoted !== undefined) return true;
      return val.length >= 4 && !SPACE_CREDENTIAL_STOPWORDS.has(val.toLocaleLowerCase('en'));
    },
  },
  // Generic secret/api_key/token + optional separator + high-entropy string (supports env prefixes like MY_API_KEY=...)
  {
    category: 'token',
    pattern: new RegExp(
      '(?:(?<![A-Za-z])(?:api[_ -]?key|access[_ -]?key|auth[_ -]?key|signing[_ -]?key|' +
        'encryption[_ -]?key|master[_ -]?key|session[_ -]?key|access[_ -]?token|' +
        'refresh[_ -]?token|auth[_ -]?token|client[_ -]?secret|secret[_ -]?key|' +
        'private[_ -]?key|secret|token)\\b|' +
        '(?:密钥|私钥|访问令牌))["\'`]?' + CREDENTIAL_QUALIFIER_SRC + '\\s*(?:(?:is|was|to|是|为|改为|设为)\\s*(?:=|:|：|->|=>|[-–—])?\\s*|(?:=|:|：|->|=>|(?<=\\s)[-–—](?=\\s))\\s*|\\s+)["\'`]?([A-Za-z0-9._~+/=-]{16,})["\'`]?',
      'giu',
    ),
    check: (match, text) => Boolean(isValidCredentialQualifier(match[1]) && match[2] && !isSavedElsewhereTail(text, match.index ?? 0, match[2]) && isHighEntropySecret(match[2])),
  },
  // CVV / CVC values
  {
    category: 'payment_card',
    pattern: /\b(?:cvv|cvc|card\s+security\s+code)\b["'`]?\s*(?:is|=|:|：)?\s*["'`]?\d{3,4}["'`]?\b/gi,
  },
];

const STREET_PROSE_CLAUSE_WORDS = new Set([
  'we', 'they', 'he', 'she', 'it', 'you', 'is', 'are', 'was', 'were', 'be', 'been',
  'has', 'have', 'had', 'will', 'would', 'should', 'could', 'must', 'can', 'may', 'might',
  'that', 'which', 'who', 'because', 'while', 'when', 'if', 'but', 'not', 'very', 'also',
  'then', 'with', 'from', 'into', 'about', 'after', 'before', 'during', 'since', 'until',
]);

const NON_ADDRESS_SUITE_PREFIXES = new Set([
  'test', 'tests', 'testing', 'benchmark', 'eval', 'evals', 'regression', 'integration',
  'smoke', 'e2e', 'office', 'google', 'adobe', 'protocol', 'cipher', 'crypto', 'auth',
  'tool', 'tools', 'spec', 'compliance', 'validation', 'verification', 'product', 'software',
  'business', 'storage', 'compute', 'processing', 'memory', 'work', 'base', 'si', 'metric',
  'currency', 'time', 'power', 'energy', 'cost', 'price', 'per', 'code', 'api', 'build',
]);

function hasValidStreetNameWords(wordsRaw: string): boolean {
  const words = wordsRaw.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return false;
  if (words.length >= 4) {
    for (const w of words) {
      if (STREET_PROSE_CLAUSE_WORDS.has(w.replace(/['.-]+$/g, '').toLocaleLowerCase('en'))) {
        return false;
      }
    }
  }
  return true;
}

// General granular address unit suffix grammar:
// Designator (Suite/Apt/Unit/Flat/Room/Floor/Bldg/Tower/Wing/Block/Lot/Office/Level/Penthouse/No./#)
// + optional separator (:/-/,/whitespace) + optional number word (No./No/Num./Number/#) + optional separator
// + compound unit identifier possibly containing /, -, digits, and letters (e.g. 456, 4B, 12/34, 12/34-B, A-204).
const ADDRESS_UNIT_WORD_DESIGNATOR_SRC =
  'Apt\\.?|Apartment|Suite|Ste\\.?|Unit|Flat|Room|Rm\\.?|Floor|Fl\\.?|Bldg\\.?|Building|Tower|Wing|Block|Blk\\.?|Lot|Office|Ofc\\.?|Level|Lvl\\.?|Penthouse|PH|No\\.?';
const ADDRESS_UNIT_SEP_SRC =
  '(?:(?:\\s*[:\\-–—,]\\s*|\\s+|(?<=\\.))(?:' +
  '(?:No\\.?|Num\\.?|Number)(?:\\s*[:\\-–—,#]\\s*|\\s+|(?<=\\.))|' +
  '#\\s*)?|\\s*#\\s*)';
const ADDRESS_UNIT_ID_SRC =
  '(?:[0-9]+[A-Za-z]{0,3}|[A-Za-z]{1,3}[-/]?[0-9]+[A-Za-z]{0,3}|[A-Za-z](?![A-Za-z0-9]))' +
  '(?:\\s*/\\s*[A-Za-z0-9]+|-[A-Za-z0-9]+)*';
const ADDRESS_UNIT_ITEM_SRC =
  '(?:(?:' + ADDRESS_UNIT_WORD_DESIGNATOR_SRC + ')' + ADDRESS_UNIT_SEP_SRC + ADDRESS_UNIT_ID_SRC +
  '|#\\s*' + ADDRESS_UNIT_ID_SRC +
  '|[0-9]+(?:st|nd|rd|th)\\s+(?:Floor|Fl\\.?|Level|Lvl\\.?))';
const ADDRESS_UNIT_SUFFIX_CHAIN_SRC =
  '(?:(?:[,;\\s]+|\\s*[-–—]\\s*)' + ADDRESS_UNIT_ITEM_SRC + '){0,5}';

const RESIDUAL_ADDRESS_SUFFIX_RE = new RegExp(
  '\\bsaved\\s+elsewhere(?:' +
    '\\s*[/#]\\s*[^\\s.,;!?]|' +
    '-[A-Za-z0-9]|' +
    '(?:[,;\\s]+|\\s*[-–—]\\s*)(?:\\b(?:' + ADDRESS_UNIT_WORD_DESIGNATOR_SRC + ')(?:\\b|(?<=\\.))\\s*[^\\s.,;!?]|#\\s*[^\\s.,;!?])' +
  ')',
  'i',
);

export function hasResidualAddressSuffix(text: string): boolean {
  return RESIDUAL_ADDRESS_SUFFIX_RE.test(text);
}

const TIER_B_PATTERNS: readonly {
  category: SecretCategory;
  pattern: RegExp;
  check?: (match: RegExpExecArray, text: string) => boolean;
}[] = [
  // Email addresses
  {
    category: 'email',
    pattern: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g,
  },
  // International phone numbers (+cc ...)
  {
    category: 'phone',
    pattern: /(?<![\w/])\+[1-9]\d{0,2}[\s.-]?(?:\(\d{1,4}\)[\s.-]?)?(?:\d[\s.-]?){6,13}\d(?!\w)/g,
    check: match => {
      const digits = match[0].replace(/\D/g, '');
      return digits.length >= 8 && digits.length <= 15;
    },
  },
  // Chinese 11-digit mobile numbers
  {
    category: 'phone',
    pattern: /(?<![A-Za-z0-9])1[3-9]\d[\s-]?\d{4}[\s-]?\d{4}(?![A-Za-z0-9])/g,
    check: (match, text) => {
      const before = text.slice(Math.max(0, match.index - 4), match.index);
      if (/[./]$/.test(before)) return false;
      return true;
    },
  },
  // North American formatted phone numbers (xxx) xxx-xxxx or xxx-xxx-xxxx (allowing sentence-ending period)
  {
    category: 'phone',
    pattern: /(?<![A-Za-z0-9.])(?:\(\d{3}\)\s*|\d{3}[-.])\d{3}[-.]\d{4}(?!(?:[A-Za-z0-9]|\.\d))/g,
    check: (match, text) => {
      const before = text.slice(Math.max(0, match.index - 4), match.index);
      if (/[vV/.]$/.test(before)) return false;
      return true;
    },
  },
  // Phone with explicit keyword cue (explicit or space separator)
  {
    category: 'phone',
    pattern:
      /(?:\b(?:phone|tel|telephone|mobile|cell)\b|(?:电话|手机|手机号|联系电话))["'`]?\s*(?:number|num|no\.?|号码)?["'`]?\s*(?:(?:is|was|是|为|=|:|：)\s*|\s+)["'`]?(\+?[\d\s().-]{7,18}\d)["'`]?/giu,
    check: match => {
      const digits = (match[1] ?? '').replace(/\D/g, '');
      return digits.length >= 7 && digits.length <= 15;
    },
  },
  // English street addresses: house number (including alphanumeric/hyphenated/slashed like 221B, 220-A, 12/B, 42-15, No. 12) + street name (up to 7 words, Unicode) + thoroughfare suffix
  {
    category: 'street_address',
    pattern: new RegExp(
      '(?:\\bNo\\.?\\s*)?(?:\\b|#)[0-9]{1,6}(?:[A-Za-z]|[-/][A-Za-z0-9]{1,5})?\\s+(?:[NSEW]\\.?\\s+)?((?:[\\p{L}0-9][\\p{L}\\p{M}0-9\'.-]*\\s+){1,7})' +
        '(?:Street|Avenue|Road|Boulevard|Lane|Drive|Way|Court|Place|Parkway|Circle|Terrace|Square|Trail|Crescent|Close|Mews|Grove|Alley|Plaza|Highway|Row|Gardens|Walk|Heights|Loop|Pass|Pike|Commons|' +
        'St|Ave|Rd|Blvd|Ln|Dr|Ct|Pl|Pkwy|Cir|Ter|Sq|Trl|Cres|Hwy)(?:\\.(?!\\w)|\\b)(?:\\s+(?:NE|NW|SE|SW|N|S|E|W)\\b)?' +
        ADDRESS_UNIT_SUFFIX_CHAIN_SRC +
        '(?:[,\\s]+[A-Za-z][A-Za-z\\s.-]{1,30},?\\s+[A-Z]{2}\\s+\\d{5}(?:-\\d{4})?)?',
      'giu',
    ),
    check: match => hasValidStreetNameWords(match[1] ?? ''),
  },
  // House number + street name + Apt/Suite/Ste/Unit/Flat without thoroughfare suffix (e.g. "123 Main Apt 4", "123 Main, Suite No. 5")
  {
    category: 'street_address',
    pattern: new RegExp(
      '(?:\\bNo\\.?\\s*)?(?:\\b|#)[0-9]{1,6}(?:[A-Za-z]|[-/][A-Za-z0-9]{1,5})?\\s+(?:[NSEW]\\.?\\s+)?((?:[\\p{L}0-9][\\p{L}\\p{M}0-9\'.-]*\\s+){0,6}[\\p{L}0-9][\\p{L}\\p{M}0-9\'.-]*)(?:,\\s*|\\s+)' +
        '(Apt\\.?|Apartment|Suite|Ste\\.?|Unit|Flat|Room|Rm\\.?)' +
        ADDRESS_UNIT_SEP_SRC +
        ADDRESS_UNIT_ID_SRC + '(?!\\.[0-9])' +
        ADDRESS_UNIT_SUFFIX_CHAIN_SRC +
        '(?:[,\\s]+[A-Za-z][A-Za-z\\s.-]{1,30},?\\s+[A-Z]{2}\\s+\\d{5}(?:-\\d{4})?)?',
      'giu',
    ),
    check: match => {
      const wordsRaw = match[1] ?? '';
      if (!hasValidStreetNameWords(wordsRaw)) return false;
      const words = wordsRaw.trim().split(/\s+/).filter(Boolean);
      const lastWord = (words.at(-1) ?? '').replace(/['.,-]+$/g, '').toLocaleLowerCase('en');
      const kind = (match[2] ?? '').replace(/\.$/, '').toLocaleLowerCase('en');
      if ((kind === 'suite' || kind === 'unit' || kind === 'room' || kind === 'rm') && NON_ADDRESS_SUITE_PREFIXES.has(lastWord)) {
        return false;
      }
      return true;
    },
  },
  // PO Box addresses
  {
    category: 'street_address',
    pattern: new RegExp('\\bP\\.?\\s*O\\.?\\s+Box' + ADDRESS_UNIT_SEP_SRC + ADDRESS_UNIT_ID_SRC, 'gi'),
  },
  // Standalone English Apt/Apartment + unit identifier (e.g. "Apt 4B", "Apt. No. 456", "Apt: 456", "Apartment 12/34")
  {
    category: 'street_address',
    pattern: new RegExp(
      '\\b(?:Apartment|Apt\\.?)' +
        '(?:' +
        '(?:\\s*[:\\-–—,]\\s*|\\s+|(?<=\\.))(?:(?:No\\.?|Num\\.?|Number)(?:\\s*[:\\-–—,#]\\s*|\\s+|(?<=\\.))|#\\s*)' + ADDRESS_UNIT_ID_SRC + '|' +
        '\\s*(?:[:#]|-(?=\\s*[0-9]))\\s*' + ADDRESS_UNIT_ID_SRC + '|' +
        '\\s+(?:[0-9]+[A-Za-z]{0,3}|[A-Za-z]{1,3}[-/]?[0-9]+[A-Za-z]{0,3})(?:\\s*/\\s*[A-Za-z0-9]+|-[A-Za-z0-9]+)*' +
        ')(?!\\.[0-9])',
      'gi',
    ),
  },
  // Standalone English Apt/Suite/Unit + ZIP pattern
  {
    category: 'street_address',
    pattern: new RegExp(
      '\\b(?:' + ADDRESS_UNIT_WORD_DESIGNATOR_SRC + ')' +
        ADDRESS_UNIT_SEP_SRC + ADDRESS_UNIT_ID_SRC +
        '(?:,\\s*[A-Za-z\\s]+)?,?\\s+(?:[A-Z]{2}\\s+)?\\d{5}(?:-\\d{4})?\\b',
      'gi',
    ),
  },
  // Explicit ZIP / postal code assignments (e.g., "ZIP code: 90210", {"zip":"90210"}, "postal code SW1A 1AA")
  {
    category: 'street_address',
    pattern:
      /\b(?:zip(?:[\s_-]?code)?|postal[\s_-]?code|postcode)\b["'`]?\s*(?:(?:is|was|=|:|：)\s*|\s+)["'`]?(\d{5}(?:-\d{4})?|[A-Z]{1,2}\d[A-Z\d]?\s*\d[A-Z]{2}|[A-Z]\d[A-Z]\s*\d[A-Z]\d)["'`]?\b/gi,
  },
  // Explicit Chinese postal code assignments
  {
    category: 'street_address',
    pattern: /(?:邮编|邮政编码)["'`]?\s*(?:是|为|=|:|：)?\s*["'`]?(\d{6})(?!\d)["'`]?/gu,
  },
  // Chinese granular street / building / unit / room addresses (handles stacked admin prefixes & optional whitespace around numbers/suffixes)
  {
    category: 'street_address',
    pattern:
      /(?:[\u4e00-\u9fff]{1,10}(?:省|市|自治区|特别行政区|区|县|旗|镇|乡|街道)\s*){0,4}[\u4e00-\u9fff]{1,14}(?:路|街|大道|巷|弄|胡同)\s*(?:甲|乙|丙|丁|附)?\s*\d+(?:[-/]\d+|[A-Za-z])?\s*(?:号|弄)(?:[\s\u4e00-\u9fff0-9A-Za-z\-栋幢座单元楼层室号院期区]{0,30})?/gu,
  },
  {
    category: 'street_address',
    pattern:
      /(?:[\u4e00-\u9fff]{1,10}(?:省|市|自治区|特别行政区|区|县|旗|镇|乡|街道)\s*){1,4}[\u4e00-\u9fff]{1,12}(?:小区|新村|家园|雅苑|公馆|花园|大厦|公寓|名苑|御苑|华府|学府|广场|苑|里)(?:\s*[0-9A-Za-z]+(?:期|区|栋|幢|号楼|座|单元|层|楼|室|号))*/gu,
  },
  {
    category: 'street_address',
    pattern:
      /[\u4e00-\u9fff]{2,10}(?:小区|新村|家园|雅苑|公馆)(?:\s*[0-9A-Za-z]+(?:期|区|栋|幢|号楼|座|单元|层|楼|室|号))*/gu,
  },
  {
    category: 'street_address',
    pattern:
      /[\u4e00-\u9fff]{1,12}(?:小区|花园|大厦|公寓|广场|苑|里)\s*\d+\s*(?:栋|幢|号楼|座|单元)(?:\s*\d+\s*(?:单元|层|楼|室|号))*/gu,
  },
  {
    category: 'street_address',
    pattern: /(?<!\d)\d{1,3}\s*(?:栋|幢|号楼)\s*\d{1,2}\s*(?:单元)?\s*\d{2,4}\s*(?:室|号)/gu,
  },
  {
    category: 'street_address',
    pattern: /(?<![\d.])(?:\d{1,3}\s*(?:栋|幢|号楼|单元|楼|层)\s*)?\d{1,5}\s*(?:室|号房)/gu,
  },
  {
    category: 'street_address',
    pattern: /(?<![\d.])\d{1,3}\s*(?:栋|幢|号楼)\s*\d{1,2}\s*单元(?:\s*\d{1,5}\s*(?:室|号))?/gu,
  },
];

/**
 * Scan maximal digit runs separated by single spaces/hyphens and test valid card-length
 * group-aligned sub-ranges (13..19 digits) so trailing numeric fields like CVV/expiry
 * (e.g. `Card 4111111111111111 123`) never mask a valid Luhn card prefix.
 */
function detectPaymentCards(text: string): SecretSpan[] {
  const spans: SecretSpan[] = [];
  const runPattern = /(?<!\d)\d+(?:[ \t\u00a0\u1680\u2000-\u200a\u202f\u205f\u3000\-\u2010-\u2015\u2212\uff0d]+\d+)*(?!\d)/g;
  for (const runMatch of text.matchAll(runPattern)) {
    const runStart = runMatch.index ?? 0;
    const runText = runMatch[0];
    const groups: { digits: string; start: number; end: number }[] = [];
    for (const g of runText.matchAll(/\d+/g)) {
      const start = runStart + (g.index ?? 0);
      groups.push({ digits: g[0], start, end: start + g[0].length });
    }
    let i = 0;
    while (i < groups.length) {
      let bestEnd = -1;
      let combined = '';
      for (let j = i; j < groups.length; j++) {
        combined += groups[j]!.digits;
        if (combined.length > 19) break;
        if (combined.length >= 13) {
          if (!/^(\d)\1+$/.test(combined) && luhnValid(combined)) {
            bestEnd = j;
          }
        }
      }
      if (bestEnd >= i) {
        const spanStart = groups[i]!.start;
        const spanEnd = groups[bestEnd]!.end;
        const charBefore = spanStart > 0 ? text[spanStart - 1]! : '';
        const charAfter = spanEnd < text.length ? text[spanEnd]! : '';
        if (!/[A-Za-z0-9]/.test(charBefore) && !/[A-Za-z0-9]/.test(charAfter)) {
          spans.push({
            tier: 'tier_a',
            category: 'payment_card',
            start: spanStart,
            end: spanEnd,
          });
        }
        i = bestEnd + 1;
      } else {
        i++;
      }
    }
  }
  return spans;
}

/** Find all Tier A and Tier B secret/PII spans in `text`. Never exposes matched text in categories. */
const UUID_RE = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

export function detectSecrets(text: string): SecretSpan[] {
  if (!text) return [];
  const scanText = normalizeForSecretScan(text);
  const uuidRanges: { start: number; end: number }[] = [];
  for (const m of scanText.matchAll(UUID_RE)) {
    const start = m.index ?? 0;
    uuidRanges.push({ start, end: start + m[0].length });
  }
  const insideUuid = (start: number, end: number) =>
    uuidRanges.some(u => start >= u.start && end <= u.end);
  const spans: SecretSpan[] = detectPaymentCards(scanText).filter(s => !insideUuid(s.start, s.end));
  for (const spec of TIER_A_PATTERNS) {
    spec.pattern.lastIndex = 0;
    for (const m of scanText.matchAll(spec.pattern)) {
      if (spec.check && !spec.check(m as RegExpExecArray, scanText)) continue;
      spans.push({
        tier: 'tier_a',
        category: spec.category,
        start: m.index ?? 0,
        end: (m.index ?? 0) + m[0].length,
      });
    }
  }
  for (const spec of TIER_B_PATTERNS) {
    spec.pattern.lastIndex = 0;
    for (const m of scanText.matchAll(spec.pattern)) {
      if (spec.check && !spec.check(m as RegExpExecArray, scanText)) continue;
      spans.push({
        tier: 'tier_b',
        category: spec.category,
        start: m.index ?? 0,
        end: (m.index ?? 0) + m[0].length,
      });
    }
  }
  return uuidRanges.length
    ? spans.filter(s => !(s.category === 'phone' && insideUuid(s.start, s.end)))
    : spans;
}

const RECORD_PATH_FIXED_PREFIXES = new Set([
  'world',
  'workstream',
  'user_profile',
  'behavior',
  'person',
  'place',
  'organization',
]);

/**
 * Detect secrets or granular PII (such as street addresses) encoded directly or via slug separators
 * in canonical record paths/identifiers (e.g. `workstream/221b-baker-street`, `world/place/123-main-street`).
 */
export function detectRecordPathSecrets(path: string): SecretSpan[] {
  if (!path) return [];
  const spans = [...detectSecrets(path)];
  const canonical = canonicalizeForSecretScan(path);
  if (canonical !== path) {
    spans.push(...detectSecrets(canonical));
  }
  for (const segment of path.split('/')) {
    const trimmed = segment.trim();
    if (!trimmed || RECORD_PATH_FIXED_PREFIXES.has(trimmed.toLocaleLowerCase('en'))) continue;
    const spaced = trimmed.replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (spaced && spaced !== trimmed) {
      spans.push(...detectSecretsWithCanonical(spaced).allSpans);
    }
  }
  return spans;
}

/**
 * Inspect both raw text and its canonical whitespace/NFKC-normalized form.
 * Returns raw spans when present, plus any additional spans exposed only after canonicalization.
 */
export function detectSecretsWithCanonical(text: string): {
  rawSpans: SecretSpan[];
  canonicalText: string;
  canonicalSpans: SecretSpan[];
  allSpans: SecretSpan[];
} {
  if (!text) return { rawSpans: [], canonicalText: '', canonicalSpans: [], allSpans: [] };
  const rawSpans = detectSecrets(text);
  const canonicalText = canonicalizeForSecretScan(text);
  const canonicalSpans = canonicalText !== text ? detectSecrets(canonicalText) : rawSpans;
  const allSpans = canonicalText !== text ? [...rawSpans, ...canonicalSpans] : rawSpans;
  return { rawSpans, canonicalText, canonicalSpans, allSpans };
}

function mergeSpans(spans: readonly SecretSpan[]): { start: number; end: number }[] {
  if (!spans.length) return [];
  const sorted = [...spans].sort((a, b) => a.start - b.start || b.end - a.end);
  const merged: { start: number; end: number }[] = [];
  for (const s of sorted) {
    const prev = merged.at(-1);
    if (prev && s.start <= prev.end) {
      if (s.end > prev.end) prev.end = s.end;
    } else {
      merged.push({ start: s.start, end: s.end });
    }
  }
  return merged;
}

export function redactTierBSpans(text: string, spans: readonly SecretSpan[]): string {
  const tierB = spans.filter(s => s.tier === 'tier_b');
  if (!tierB.length) return text;
  const ranges = mergeSpans(tierB);
  let out = '';
  let cursor = 0;
  for (const range of ranges) {
    out += text.slice(cursor, range.start) + SAVED_ELSEWHERE;
    cursor = range.end;
  }
  out += text.slice(cursor);
  return out.replace(/\s+/g, ' ').trim();
}

// Raw and NFKC offsets can differ. Recompute offsets after each redaction.
export function redactWithCanonical(raw: string, scan = detectSecretsWithCanonical(raw)): string {
  const first = redactTierBSpans(raw, scan.rawSpans);
  const next = detectSecretsWithCanonical(first);
  const result = next.canonicalSpans.length
    ? redactTierBSpans(next.canonicalText, next.canonicalSpans)
    : first;
  return detectSecretsWithCanonical(result).allSpans.length ? SAVED_ELSEWHERE : result;
}

export {
  countSubstantiveRemainingTokens,
  guardMemoryTextFields,
  hasRowSecrets,
  redactAllSecretSpans,
  safeRejectionDiagnostic,
  sanitizeRowSecrets,
  scanRawTextForSecrets,
  scanTypedForgetReason,
  scanTypedWriteSecrets,
  type TypedSecretScanResult,
} from './mind-secrets-guards.js';
