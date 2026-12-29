const MAX_VALIDATION_ERRORS = 10;

type JsonSchemaObject = {
  type?: string | readonly string[];
  required?: readonly string[];
  properties?: Readonly<Record<string, unknown>>;
  additionalProperties?: boolean | Record<string, unknown>;
  enum?: readonly unknown[];
  const?: unknown;
  items?: unknown;
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
  anyOf?: readonly unknown[];
  oneOf?: readonly unknown[];
};

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!deepEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainObject(a) && isPlainObject(b)) {
    const aKeys = Object.keys(a);
    const bKeys = Object.keys(b);
    if (aKeys.length !== bKeys.length) return false;
    for (const key of aKeys) {
      if (!Object.hasOwn(b, key) || !deepEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

function matchesType(value: unknown, expected: string): boolean {
  switch (expected) {
    case 'string':
      return typeof value === 'string';
    case 'number':
      return typeof value === 'number' && Number.isFinite(value);
    case 'integer':
      return typeof value === 'number' && Number.isInteger(value);
    case 'boolean':
      return typeof value === 'boolean';
    case 'null':
      return value === null;
    case 'array':
      return Array.isArray(value);
    case 'object':
      return isPlainObject(value);
    default:
      return true;
  }
}

function describeType(value: unknown): string {
  if (value === null) return 'null';
  if (Array.isArray(value)) return 'array';
  return typeof value;
}

function validateNode(
  schema: unknown,
  value: unknown,
  path: string,
  errors: string[],
  depth: number,
): void {
  if (errors.length >= MAX_VALIDATION_ERRORS || depth > 24) return;
  if (schema === true || schema === null || schema === undefined) return;
  if (schema === false) {
    errors.push(`${path}: value is disallowed by schema`);
    return;
  }
  if (!isPlainObject(schema)) return;
  const s = schema as JsonSchemaObject;

  if (s.type !== undefined) {
    const allowed = Array.isArray(s.type) ? s.type : [s.type];
    if (!allowed.some(t => matchesType(value, t))) {
      errors.push(`${path}: expected ${allowed.join(' | ')}, got ${describeType(value)}`);
      return;
    }
  }

  if ('const' in s && !deepEqual(value, s.const)) {
    errors.push(`${path}: must equal ${JSON.stringify(s.const)}`);
  }

  if (Array.isArray(s.enum) && !s.enum.some(candidate => deepEqual(value, candidate))) {
    errors.push(`${path}: must be one of ${s.enum.map(item => JSON.stringify(item)).join(', ')}`);
  }

  if (typeof value === 'string') {
    if (typeof s.minLength === 'number' && value.length < s.minLength) {
      errors.push(`${path}: length ${value.length} is less than minLength ${s.minLength}`);
    }
    if (typeof s.maxLength === 'number' && value.length > s.maxLength) {
      errors.push(`${path}: length ${value.length} exceeds maxLength ${s.maxLength}`);
    }
  }

  if (typeof value === 'number' && Number.isFinite(value)) {
    if (typeof s.minimum === 'number' && value < s.minimum) {
      errors.push(`${path}: ${value} is less than minimum ${s.minimum}`);
    }
    if (typeof s.maximum === 'number' && value > s.maximum) {
      errors.push(`${path}: ${value} exceeds maximum ${s.maximum}`);
    }
    if (typeof s.exclusiveMinimum === 'number' && value <= s.exclusiveMinimum) {
      errors.push(`${path}: ${value} must be greater than ${s.exclusiveMinimum}`);
    }
    if (typeof s.exclusiveMaximum === 'number' && value >= s.exclusiveMaximum) {
      errors.push(`${path}: ${value} must be less than ${s.exclusiveMaximum}`);
    }
  }

  if (Array.isArray(value) && s.items !== undefined) {
    if (Array.isArray(s.items)) {
      for (let i = 0; i < Math.min(value.length, s.items.length); i++) {
        validateNode(s.items[i], value[i], `${path}[${i}]`, errors, depth + 1);
      }
    } else {
      for (let i = 0; i < value.length; i++) {
        validateNode(s.items, value[i], `${path}[${i}]`, errors, depth + 1);
        if (errors.length >= MAX_VALIDATION_ERRORS) break;
      }
    }
  }

  if (isPlainObject(value)) {
    if (Array.isArray(s.required)) {
      for (const reqKey of s.required) {
        if (!Object.hasOwn(value, reqKey) || value[reqKey] === undefined) {
          errors.push(`${path}: missing required property "${reqKey}"`);
          if (errors.length >= MAX_VALIDATION_ERRORS) break;
        }
      }
    }

    const props = isPlainObject(s.properties) ? s.properties : {};
    for (const [key, propVal] of Object.entries(value)) {
      if (errors.length >= MAX_VALIDATION_ERRORS) break;
      if (Object.hasOwn(props, key)) {
        validateNode(props[key], propVal, `${path}.${key}`, errors, depth + 1);
      } else if (s.additionalProperties === false) {
        errors.push(`${path}: unexpected property "${key}"`);
      } else if (isPlainObject(s.additionalProperties)) {
        validateNode(s.additionalProperties, propVal, `${path}.${key}`, errors, depth + 1);
      }
    }
  }

  const matchesBranch = (branch: unknown): boolean => {
    const branchErrors: string[] = [];
    validateNode(branch, value, path, branchErrors, depth + 1);
    return branchErrors.length === 0;
  };

  if (Array.isArray(s.anyOf) && s.anyOf.length > 0) {
    const matched = s.anyOf.some(matchesBranch);
    if (!matched) {
      errors.push(`${path}: value does not match any allowed schema in anyOf`);
    }
  }

  if (Array.isArray(s.oneOf) && s.oneOf.length > 0) {
    const matchCount = s.oneOf.filter(matchesBranch).length;
    if (matchCount !== 1) {
      errors.push(`${path}: value must match exactly one schema in oneOf (matched ${matchCount})`);
    }
  }
}

/** Zero-dependency JSON Schema validator for live MCP tool `inputSchema` argument checking. */
export function validateJsonSchema(schema: unknown, value: unknown, path = '$'): string[] {
  const errors: string[] = [];
  validateNode(schema, value, path, errors, 0);
  return errors.slice(0, MAX_VALIDATION_ERRORS);
}
