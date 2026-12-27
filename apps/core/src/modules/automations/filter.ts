import { ModuleError } from '@wivyn/protocol';
import type { EventFilter, EventFilterRule } from './schema.js';
import type { RoutineEvent } from './webhook.js';

const FORBIDDEN_SEGMENTS = new Set(['__proto__', 'constructor', 'prototype']);
const SCALAR_ROOTS = new Set(['type', 'subject', 'source', 'eventId']);
const NESTED_ROOTS = new Set(['metadata', 'payload']);
const SECRET_KEY_RE =
  /(?:^|[-_.])(passwd|pwd|bearer|cred(?:s)?)(?:$|[-_.])|(authorization|cookie|set[-_]?cookie|credential|secret|token|password|api[-_]?key|access[-_]?key|private[-_]?key|auth[-_]?key|signature)/i;

const MAX_PREVIEW_CHARS = 2_000;
const MAX_REASON_VALUE_CHARS = 80;

function normalizeKeyForSecretCheck(key: string): string {
  return key
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1_$2')
    .toLowerCase();
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEY_RE.test(normalizeKeyForSecretCheck(key));
}

export function isSensitiveFieldPath(field: string): boolean {
  return field.split('.').some(segment => isSecretKey(segment));
}

function isPrimitive(value: unknown): value is string | number | boolean {
  return typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean';
}

function formatSnippet(value: unknown, sensitivePath = false): string {
  if (value === undefined) return 'undefined';
  if (value === null) return 'null';
  if (sensitivePath) return '"[REDACTED]"';
  if (typeof value === 'string') {
    const clipped = value.length > MAX_REASON_VALUE_CHARS ? `${value.slice(0, MAX_REASON_VALUE_CHARS)}...` : value;
    return JSON.stringify(clipped);
  }
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  try {
    const redacted = redactValue(value, new Set(), 0);
    const json = JSON.stringify(redacted);
    if (!json) return '[object]';
    return json.length > MAX_REASON_VALUE_CHARS ? `${json.slice(0, MAX_REASON_VALUE_CHARS)}...` : json;
  } catch {
    return '[object]';
  }
}

/** Validates a dot-separated event field path, rejecting prototype keys and unsupported roots. */
export function validateEventFieldPath(field: string): void {
  const trimmed = field.trim();
  if (!trimmed || trimmed !== field) {
    throw new ModuleError('invalid_event_filter');
  }
  const segments = trimmed.split('.');
  if (segments.some(seg => !seg || FORBIDDEN_SEGMENTS.has(seg))) {
    throw new ModuleError('invalid_event_filter');
  }
  const root = segments[0]!;
  if (SCALAR_ROOTS.has(root)) {
    if (segments.length !== 1) throw new ModuleError('invalid_event_filter');
    return;
  }
  if (NESTED_ROOTS.has(root)) {
    if (segments.length < 2) throw new ModuleError('invalid_event_filter');
    return;
  }
  throw new ModuleError('invalid_event_filter');
}

/** Validates an event filter's field paths and operator value shapes at creation/update time. */
export function validateEventFilter(filter: EventFilter): void {
  if (filter.rules.length === 0) {
    throw new ModuleError('invalid_event_filter');
  }
  for (const rule of filter.rules) {
    validateEventFieldPath(rule.field);
    switch (rule.op) {
      case 'exists':
      case 'not_exists':
        break;
      case 'eq':
      case 'neq':
      case 'contains':
      case 'not_contains':
        if (!isPrimitive(rule.value)) throw new ModuleError('invalid_event_filter');
        break;
      case 'in':
      case 'not_in':
        if (!Array.isArray(rule.value) || !rule.value.every(isPrimitive)) {
          throw new ModuleError('invalid_event_filter');
        }
        break;
      case 'starts_with':
      case 'ends_with':
        if (typeof rule.value !== 'string') throw new ModuleError('invalid_event_filter');
        break;
      case 'gt':
      case 'gte':
      case 'lt':
      case 'lte':
        if (typeof rule.value !== 'number' || !Number.isFinite(rule.value)) {
          throw new ModuleError('invalid_event_filter');
        }
        break;
    }
  }
}

/** Matches an event type against exact strings or prefix wildcards ending in `.*`. */
export function matchEventTypes(eventTypes: readonly string[] | undefined, eventType: string): boolean {
  if (!eventTypes || eventTypes.length === 0) return true;
  for (const pattern of eventTypes) {
    if (pattern.endsWith('.*')) {
      const prefix = pattern.slice(0, -1); // keeps trailing '.'
      if (eventType.startsWith(prefix) && eventType.length > prefix.length) return true;
    } else if (eventType === pattern) {
      return true;
    }
  }
  return false;
}

/** Safely resolves a dot-separated field path on a `RoutineEvent`, rejecting prototype keys. */
export function resolveEventField(event: RoutineEvent, field: string): unknown {
  const segments = field.split('.');
  if (segments.length === 0 || segments.some(seg => !seg || FORBIDDEN_SEGMENTS.has(seg))) {
    return undefined;
  }
  const root = segments[0]!;
  if (root === 'type') return segments.length === 1 ? event.type : undefined;
  if (root === 'subject') return segments.length === 1 ? (event.subject ?? null) : undefined;
  if (root === 'source') return segments.length === 1 ? event.source : undefined;
  if (root === 'eventId') return segments.length === 1 ? event.eventId : undefined;
  if (root === 'metadata') {
    if (segments.length < 2 || !event.metadata) return undefined;
    const key = segments.slice(1).join('.');
    if (FORBIDDEN_SEGMENTS.has(key)) return undefined;
    return Object.hasOwn(event.metadata, key) ? event.metadata[key] : undefined;
  }
  if (root === 'payload') {
    if (segments.length < 2) return undefined;
    let current: unknown = event.payload;
    for (let i = 1; i < segments.length; i++) {
      const seg = segments[i]!;
      if (FORBIDDEN_SEGMENTS.has(seg)) return undefined;
      if (current === null || current === undefined || typeof current !== 'object') return undefined;
      if (Array.isArray(current)) {
        const idx = Number(seg);
        if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) return undefined;
        current = current[idx];
      } else {
        const record = current as Record<string, unknown>;
        if (!Object.hasOwn(record, seg)) return undefined;
        current = record[seg];
      }
    }
    return current;
  }
  return undefined;
}

function compareEqual(actual: unknown, expected: unknown, caseInsensitive?: boolean): boolean {
  if (caseInsensitive && typeof actual === 'string' && typeof expected === 'string') {
    return actual.toLowerCase() === expected.toLowerCase();
  }
  return actual === expected;
}

function evaluateRule(event: RoutineEvent, rule: EventFilterRule): { matched: boolean; detail: string } {
  const actual = resolveEventField(event, rule.field);
  const ci = Boolean(rule.caseInsensitive);
  let matched = false;

  switch (rule.op) {
    case 'eq':
      matched = isPrimitive(actual) && compareEqual(actual, rule.value, ci);
      break;
    case 'neq':
      matched = !isPrimitive(actual) || !compareEqual(actual, rule.value, ci);
      break;
    case 'in':
      matched =
        Array.isArray(rule.value) &&
        isPrimitive(actual) &&
        rule.value.some(candidate => compareEqual(actual, candidate, ci));
      break;
    case 'not_in':
      matched =
        Array.isArray(rule.value) &&
        (!isPrimitive(actual) || !rule.value.some(candidate => compareEqual(actual, candidate, ci)));
      break;
    case 'contains':
      if (typeof actual === 'string' && typeof rule.value === 'string') {
        matched = ci
          ? actual.toLowerCase().includes(rule.value.toLowerCase())
          : actual.includes(rule.value);
      } else if (Array.isArray(actual)) {
        matched = actual.some(item => isPrimitive(item) && compareEqual(item, rule.value, ci));
      }
      break;
    case 'not_contains':
      if (typeof actual === 'string' && typeof rule.value === 'string') {
        matched = ci
          ? !actual.toLowerCase().includes(rule.value.toLowerCase())
          : !actual.includes(rule.value);
      } else if (Array.isArray(actual)) {
        matched = !actual.some(item => isPrimitive(item) && compareEqual(item, rule.value, ci));
      } else if (actual === undefined || actual === null) {
        matched = true;
      }
      break;
    case 'starts_with':
      if (typeof actual === 'string' && typeof rule.value === 'string') {
        matched = ci
          ? actual.toLowerCase().startsWith(rule.value.toLowerCase())
          : actual.startsWith(rule.value);
      }
      break;
    case 'ends_with':
      if (typeof actual === 'string' && typeof rule.value === 'string') {
        matched = ci
          ? actual.toLowerCase().endsWith(rule.value.toLowerCase())
          : actual.endsWith(rule.value);
      }
      break;
    case 'exists':
      matched = actual !== undefined && actual !== null;
      break;
    case 'not_exists':
      matched = actual === undefined || actual === null;
      break;
    case 'gt':
      matched =
        typeof actual === 'number' &&
        Number.isFinite(actual) &&
        typeof rule.value === 'number' &&
        Number.isFinite(rule.value) &&
        actual > rule.value;
      break;
    case 'gte':
      matched =
        typeof actual === 'number' &&
        Number.isFinite(actual) &&
        typeof rule.value === 'number' &&
        Number.isFinite(rule.value) &&
        actual >= rule.value;
      break;
    case 'lt':
      matched =
        typeof actual === 'number' &&
        Number.isFinite(actual) &&
        typeof rule.value === 'number' &&
        Number.isFinite(rule.value) &&
        actual < rule.value;
      break;
    case 'lte':
      matched =
        typeof actual === 'number' &&
        Number.isFinite(actual) &&
        typeof rule.value === 'number' &&
        Number.isFinite(rule.value) &&
        actual <= rule.value;
      break;
  }

  const sensitivePath = isSensitiveFieldPath(rule.field);
  const detail =
    rule.op === 'exists' || rule.op === 'not_exists'
      ? `${rule.field} ${rule.op} (got ${formatSnippet(actual, sensitivePath)})`
      : `${rule.field} ${rule.op} ${formatSnippet(rule.value, sensitivePath)} (got ${formatSnippet(actual, sensitivePath)})`;

  return { matched, detail };
}

/** Pure deterministic evaluation of an `EventFilter` against a normalized `RoutineEvent`. */
export function evaluateEventFilter(
  event: RoutineEvent,
  filter: EventFilter | undefined,
): { matched: boolean; reason: string } {
  if (!filter || filter.rules.length === 0) {
    return { matched: true, reason: 'matched' };
  }
  const mode = filter.mode ?? 'all';
  if (mode === 'all') {
    for (const rule of filter.rules) {
      const outcome = evaluateRule(event, rule);
      if (!outcome.matched) {
        return { matched: false, reason: `filter_mismatch: ${outcome.detail}` };
      }
    }
    return { matched: true, reason: 'matched' };
  }

  const failures: string[] = [];
  for (const rule of filter.rules) {
    const outcome = evaluateRule(event, rule);
    if (outcome.matched) {
      return { matched: true, reason: 'matched' };
    }
    failures.push(outcome.detail);
  }
  return { matched: false, reason: `filter_mismatch: any(${failures.join('; ')})` };
}

function redactValue(value: unknown, seen: Set<unknown>, depth: number): unknown {
  if (depth > 8) return '[truncated]';
  if (value === null || value === undefined || typeof value !== 'object') return value;
  if (seen.has(value)) return '[circular]';
  seen.add(value);
  if (Array.isArray(value)) {
    return value.slice(0, 50).map(item => redactValue(item, seen, depth + 1));
  }
  const out: Record<string, unknown> = {};
  for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
    if (FORBIDDEN_SEGMENTS.has(key)) continue;
    out[key] = isSecretKey(key) ? '[REDACTED]' : redactValue(val, seen, depth + 1);
  }
  return out;
}

/** Produces a bounded, secret-redacted JSON preview of an event payload for audit logging. */
export function formatPayloadPreview(
  payload: Record<string, unknown>,
  maxChars = MAX_PREVIEW_CHARS,
): string | null {
  const keys = Object.keys(payload);
  if (keys.length === 0) return null;
  try {
    const redacted = redactValue(payload, new Set(), 0);
    const json = JSON.stringify(redacted);
    if (!json) return null;
    if (json.length <= maxChars) return json;
    return `${json.slice(0, Math.max(0, maxChars - 3))}...`;
  } catch {
    return null;
  }
}
