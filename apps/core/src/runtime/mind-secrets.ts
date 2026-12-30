export type SecretTier = 'tier_a' | 'tier_b';
export type SecretCategory = 'password' | 'token' | 'payment_card' | 'email' | 'phone' | 'street_address';

export type SecretSpan = {
  tier: SecretTier;
  category: SecretCategory;
  start: number;
  end: number;
  ambiguous?: boolean;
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

export function normalizeForSecretScan(text: string): string {
  let out = '';
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    // Fullwidth ASCII maps one-to-one, retaining raw offsets for redaction.
    if (code >= 0xff01 && code <= 0xff5e) {
      out += String.fromCharCode(code - 0xfee0);
    } else if (code === 0x2018 || code === 0x2019) {
      out += "'";
    } else if (code === 0x2010 || code === 0x2011 || code === 0x2012 || code === 0x2212) {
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
// Qualifiers are opaque names. Only a preposition or opening parenthesis starts
// one, so a noun compound such as "password policy" is not an assignment.
const CREDENTIAL_QUALIFIER_SRC =
  String.raw`((?:\s*\(|\s+(?:for|of|to|on|at|in)\s+)[^\r\n]*?)?`;
const MUTATION_SRC = String.raw`(?:set|changed|updated|reset|switched|rotated|assigned)\s+to`;
const CONNECTOR_SRC = String.raw`(?:is|was|are|were|equals?|to|as|${MUTATION_SRC})\b`;
const SEPARATOR_SRC = String.raw`(?:=>|->|=|:|(?<=\s)\p{Pd}(?=\s))`;

// A credential used as the object of an instruction may be followed by a
// separate sentence. Do not interpret punctuation in a credential subject as
// a boundary, or let prose heuristics override explicit assignments.
function separateCredentialClause(prefix: string, qualifier: string | undefined): boolean {
  if (!qualifier || !/\p{L}+\s+(?:an?|the|your|our|my|their)\s+(?:\p{L}+\s+)*$/iu.test(prefix)) return false;
  let depth = 0;
  let quoted = false;
  let outer = '';
  for (const char of qualifier) {
    if (char === '"') quoted = !quoted;
    if (!quoted && char === '(') depth++;
    outer += depth || quoted ? '_' : char;
    if (!quoted && char === ')' && depth) depth--;
  }
  return /(?:[.!?。！？]\s+\p{Lu}|[,;]\s+(?:and|or|but|so|yet)\s+)/u.test(outer);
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
          String.raw`(?:\s*(?:${CONNECTOR_SRC}\s*)?(${SEPARATOR_SRC})\s*|\s+(${CONNECTOR_SRC})\s*(?:${SEPARATOR_SRC}\s*)?)` +
          // Consume predicate modifiers before deciding whether the final value is benign.
          String.raw`(?:(?:\w+ly|now|still|already|also|just|${MUTATION_SRC})\b\s*)*(?:${SEPARATOR_SRC}\s*)?` +
          '(?:(["\x27`])([^\\r\\n]+?)\\4|([^\\s"\x27`,;。；，}\\]]{1,}))',
        'giu',
      ),
    check: (match, text) => {
      if (!hasValidCredentialLabelBoundary(text, match.index ?? 0)) return false;
      const explicitSep = match[2];
      const proseConnector = match[3]?.toLocaleLowerCase('en');
      const quoted = match[5];
      const bare = match[6]?.replace(/[.!?,;:]+$/, '');
      const val = quoted ?? bare ?? '';
      if (!val) return false;
      if (/^[-–—=:>]+$/.test(val)) return false;
      const tail = text.slice(match.index + match[0].length);
      const lower = val.toLocaleLowerCase('en');
      const assignment = match[0].slice(0, -(match[6]?.length ?? 0));
      if (explicitSep || quoted !== undefined || /[:=>]\s*$/.test(assignment) ||
          (/\bto\s+$/i.test(assignment) && proseConnector !== 'to')) return true;
      if (separateCredentialClause(text.slice(0, match.index), match[1]) && /^\p{Ll}+$/u.test(val)) return false;
      if (PASSWORD_PREDICATE_STOPWORDS.has(lower)) {
        // Exempt complete status predicates only. An unfinished predicate
        // followed by another value must fail closed.
        if (/[.!?,;]$/.test(match[0]) || /^\s*(?:$|[.,;!?。；，！？)}\]])/u.test(tail)) return false;
        if (lower === 'saved' && /^\s+elsewhere\s*(?:$|[.,;!?])/i.test(tail)) return false;
        if (/^(?:stored|saved|managed|kept|held)$/i.test(val) && /^\s+(?:in|by|on|at)\s+(?:a|an|the)\s+/i.test(tail)) return false;
        return true;
      }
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
    check: (match, text) => Boolean(match[2] && !isSavedElsewhereTail(text, match.index ?? 0, match[2]) && isHighEntropySecret(match[2])),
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

// Share one suffix grammar across full streets, abbreviated addresses and
// boundary checks. Punctuation belongs to an identifier only between components.
const ADDRESS_UNIT_WORD_DESIGNATOR_SRC =
  String.raw`(?:Apartment|Apt|Suite|Ste|Unit|Flat|Room|Rm|Floor|Fl|Bldg|Building|Tower|Wing|Block|Blk|Lot|Office|Ofc|Level|Lvl|Penthouse|PH|No)\.?`;
const ADDRESS_UNIT_SEP_SRC =
  String.raw`(?:[\s:,\p{Pd}]+|(?<=\.)|(?=#))(?:(?:Number|Num|No)\b\.?[\s:,\p{Pd}]*)?#?\s*(?!(?:Number|Num|No)\b)`;
const ADDRESS_UNIT_ID_SRC =
  String.raw`[\p{L}\p{M}\p{N}]+(?:(?:\s*[/\p{Pd}]\s*|\.)[\p{L}\p{M}\p{N}]+)*`;
const ADDRESS_UNIT_ITEM_SRC =
  String.raw`(?:(?:${ADDRESS_UNIT_WORD_DESIGNATOR_SRC}${ADDRESS_UNIT_SEP_SRC}|#\s*)${ADDRESS_UNIT_ID_SRC}|\d+(?:st|nd|rd|th)\s+(?:Floor|Fl\.?|Level|Lvl\.?))`;
const UNIT_PREFIX = String.raw`[,;\s\p{Pd}(]+`;
const ADDRESS_UNIT_SUFFIX_CHAIN_SRC = String.raw`(?:${UNIT_PREFIX}${ADDRESS_UNIT_ITEM_SRC}(?:\s*\))*)*`;
const UNCLEAR_ADDRESS_TAIL = new RegExp(
  String.raw`^(?:${UNIT_PREFIX}(?:${ADDRESS_UNIT_WORD_DESIGNATOR_SRC}\b|#)|\s*[/#\p{Pd}]|(?:\.\s*)+\p{N}|\s+[^\p{L}\s.,;!?()。；，！？]|[^\s.,;!?()。；，！？])`,
  'iu',
);

// A submitted pre-redacted image has no original spans. Require concrete
// identifier evidence here, never a designator alone in ordinary prose.
const RESIDUAL_ADDRESS_SUFFIX_RE = new RegExp(
  String.raw`\bsaved\s+elsewhere(?:${UNIT_PREFIX}(?:${ADDRESS_UNIT_WORD_DESIGNATOR_SRC}${ADDRESS_UNIT_SEP_SRC}(?=[\p{L}\p{M}]*\p{N}|\p{L}(?!\p{L})|\p{L}+[./\p{Pd}]\p{N})|#\s*)${ADDRESS_UNIT_ID_SRC}|[./\p{Pd}]\p{N})`,
  'iu',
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
    pattern: new RegExp('\\bP\\.?\\s*O\\.?\\s+Box' + ADDRESS_UNIT_SEP_SRC + ADDRESS_UNIT_ID_SRC, 'giu'),
  },
  // Standalone English Apt/Apartment + unit identifier (e.g. "Apt 4B", "Apt. No. 456", "Apt: 456", "Apartment 12/34")
  {
    category: 'street_address',
    pattern: new RegExp(
      String.raw`\b(?:Apartment|Apt\.?)(?=\s*(?:[:#]|(?:Number|Num|No)\b)|${ADDRESS_UNIT_SEP_SRC}[^\s,;]*\d)${ADDRESS_UNIT_SEP_SRC}${ADDRESS_UNIT_ID_SRC}${ADDRESS_UNIT_SUFFIX_CHAIN_SRC}`,
      'giu',
    ),
  },
  // Standalone English Apt/Suite/Unit + ZIP pattern
  {
    category: 'street_address',
    pattern: new RegExp(
      '\\b(?:' + ADDRESS_UNIT_WORD_DESIGNATOR_SRC + ')' +
        ADDRESS_UNIT_SEP_SRC + ADDRESS_UNIT_ID_SRC +
        '(?:,\\s*[A-Za-z\\s]+)?,?\\s+(?:[A-Z]{2}\\s+)?\\d{5}(?:-\\d{4})?\\b',
      'giu',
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
      const end = m.index + m[0].length;
      const ambiguous = spec.category === 'street_address' && UNCLEAR_ADDRESS_TAIL.test(scanText.slice(end));
      spans.push({
        tier: 'tier_b',
        category: spec.category,
        start: m.index ?? 0,
        end,
        ...(ambiguous ? { ambiguous } : {}),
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
    // Preserve UUID boundaries when expanding separators so digit runs cannot become phone numbers.
    const spaced = trimmed.replace(UUID_RE, 'uuid').replace(/[-_]+/g, ' ').replace(/\s+/g, ' ').trim();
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
  if (tierB.some(span => span.ambiguous)) return SAVED_ELSEWHERE;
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

const SECRET_KEY_NAME_RE =
  /(?:^|[-_.])(passwd|pwd|bearer|cred(?:s)?)(?:$|[-_.])|(authorization|cookie|set[-_]?cookie|credential|secret|token|password|api[-_]?key|access[-_]?key|private[-_]?key|auth[-_]?key|signature)/i;

/** Returns true when a header, environment variable, or object key name denotes a secret/credential field. */
export function isSecretKey(key: string): boolean {
  const normalized = key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
  return SECRET_KEY_NAME_RE.test(normalized);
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
