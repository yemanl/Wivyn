import { z } from 'zod';
import type { Contract } from './wire/contract.js';
import * as modules from './modules/index.js';

// The app's Swift types are generated from the zod schemas through JSON Schema, never written by hand (ADR-0019), so
// the two sides cannot drift. `pnpm swift` writes the file; swift.test.ts fails when the committed copy is stale.
// The generator understands exactly the shapes the protocol uses and throws on anything else, so a new kind of schema
// is noticed here rather than silently mistyped.

export const SWIFT_OUTPUT = 'apps/macos/WivynKit/Sources/WivynKit/Protocol.generated.swift';

type Schema = {
  $ref?: string;
  type?: string | string[];
  const?: unknown;
  enum?: unknown[];
  properties?: Record<string, Schema>;
  required?: string[];
  items?: Schema;
  additionalProperties?: boolean | Schema;
  anyOf?: Schema[];
  oneOf?: Schema[];
  description?: string;
};

const KEYWORDS = new Set([
  'associatedtype',
  'class',
  'deinit',
  'enum',
  'extension',
  'func',
  'import',
  'init',
  'inout',
  'internal',
  'let',
  'operator',
  'private',
  'protocol',
  'public',
  'static',
  'struct',
  'subscript',
  'typealias',
  'var',
  'break',
  'case',
  'continue',
  'default',
  'defer',
  'do',
  'else',
  'fallthrough',
  'for',
  'guard',
  'if',
  'in',
  'repeat',
  'return',
  'switch',
  'where',
  'while',
  'as',
  'catch',
  'false',
  'is',
  'nil',
  'rethrows',
  'super',
  'self',
  'throw',
  'throws',
  'true',
  'try',
]);
const PRIMITIVES = new Set(['String', 'Int', 'Double', 'Bool', 'JSONValue', 'Empty', 'Nothing']);
const RESERVED_TYPES = new Set(['Type', 'Self', 'Protocol', 'Any']);
// References to top-level types are qualified: a nested type or method may share their name (`Modules.Conversations.Snapshot`).
const qualified = (name: string) => `WivynKit.${name}`;

const words = (text: string) =>
  text
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean);
const pascal = (text: string) =>
  words(text)
    .map(word => word[0]!.toUpperCase() + word.slice(1))
    .join('');
const camel = (text: string) => {
  const name = pascal(text);
  return name[0]!.toLowerCase() + name.slice(1);
};
const identifier = (name: string) => (KEYWORDS.has(name) ? `\`${name}\`` : name);
const caseName = (value: string) => identifier(/^[0-9]/.test(value) ? `v${value}` : camel(value));
const typeName = (hint: string) => {
  const name = pascal(hint);
  return RESERVED_TYPES.has(name) ? `${name}Value` : name;
};
const singular = (name: string) =>
  name.endsWith('ies') ? `${name.slice(0, -3)}y` : name.endsWith('s') ? name.slice(0, -1) : name;
const literal = (value: unknown) => JSON.stringify(value);
const indent = (text: string) =>
  text
    .split('\n')
    .map(line => (line ? `  ${line}` : line))
    .join('\n');
const doc = (schema: Schema) =>
  schema.description
    ? schema.description
        .split('\n')
        .map(line => `/// ${line}`)
        .join('\n') + '\n'
    : '';

/** Unwraps `X | null` into X and whether null is allowed. */
function nullable(schema: Schema): [Schema, boolean] {
  if (schema.anyOf?.length === 2) {
    const other = schema.anyOf.find(member => member.type !== 'null');
    if (other && schema.anyOf.some(member => member.type === 'null')) return [other, true];
  }
  if (Array.isArray(schema.type) && schema.type.length === 2 && schema.type.includes('null'))
    return [{ ...schema, type: schema.type.find(type => type !== 'null')! }, true];
  return [schema, false];
}

const isEmpty = (schema: Schema) =>
  Object.keys(schema).every(key => key === 'description' || key === 'default');
const isEmptyObject = (schema: Schema) =>
  schema.type === 'object' &&
  !Object.keys(schema.properties ?? {}).length &&
  typeof schema.additionalProperties !== 'object';

type Field = {
  key: string;
  name: string;
  type: string;
  optional: boolean;
  constant?: unknown;
  schema: Schema;
};

class Generator {
  /** The Swift type for a schema; inline objects, unions and enums become nested declarations named after `hint`. */
  type(schema: Schema, hint: string, nested: string[]): string {
    if (schema.$ref)
      return schema.$ref.includes('__shared')
        ? 'JSONValue'
        : qualified(typeName(schema.$ref.split('/').pop()!));
    if (isEmpty(schema)) return 'JSONValue';
    const [inner, isNullable] = nullable(schema);
    if (isNullable) return `${this.type(inner, hint, nested)}?`;
    if (schema.oneOf) return this.nest(hint, nested, name => this.union(name, schema));
    if (schema.anyOf?.every(member => member.const !== undefined))
      return this.nest(hint, nested, name =>
        this.enumeration(
          name,
          schema.anyOf!.map(member => member.const),
          schema,
        ),
      );
    if (schema.enum) return this.nest(hint, nested, name => this.enumeration(name, schema.enum!, schema));
    switch (schema.type) {
      case 'string':
        return 'String';
      case 'integer':
        return 'Int';
      case 'number':
        return 'Double';
      case 'boolean':
        return 'Bool';
      case 'null':
        return 'Nothing';
      case 'array':
        return `[${this.type(schema.items!, singular(hint), nested)}]`;
      case 'object':
        if (isEmptyObject(schema)) return 'Empty';
        if (!schema.properties && typeof schema.additionalProperties === 'object')
          return `[String: ${this.type(schema.additionalProperties, singular(hint), nested)}]`;
        return this.nest(hint, nested, name => this.struct(name, schema));
    }
    throw new Error(`Unsupported schema at ${hint}: ${JSON.stringify(schema).slice(0, 200)}`);
  }

  private nest(hint: string, nested: string[], declare: (name: string) => string) {
    const name = typeName(hint);
    nested.push(declare(name));
    return name;
  }

  /** A top-level schema: a declaration of its own, or an alias when it is a plain value. */
  declaration(name: string, schema: Schema): string {
    const nested: string[] = [];
    // A nullable schema is an optional alias of its value: `ModelStatus = ModelStatusValue?`.
    const [inner, isNullable] = nullable(schema);
    if (isNullable) {
      const innerType = this.type(inner, `${name}Value`, nested);
      return [...nested, `${doc(schema)}public typealias ${name} = ${innerType}?`].join('\n\n');
    }
    const type = this.type(schema, name, nested);
    return nested.length && type === name
      ? nested.join('\n\n')
      : [...nested, `${doc(schema)}public typealias ${name} = ${type}`].join('\n\n');
  }

  fields(schema: Schema, nested: string[]): Field[] {
    const required = new Set(schema.required ?? []);
    return Object.entries(schema.properties ?? {}).map(([key, property]) => {
      const [inner, isNullable] = nullable(property);
      const optional = isNullable || !required.has(key);
      if (inner.const !== undefined && required.has(key) && !isNullable)
        return {
          key,
          name: identifier(key),
          type: '',
          optional: false,
          constant: inner.const,
          schema: property,
        };
      const type = inner.const !== undefined ? this.constType(inner.const) : this.type(inner, key, nested);
      return { key, name: identifier(key), type, optional, schema: property };
    });
  }

  private constType(value: unknown) {
    return typeof value === 'string'
      ? 'String'
      : typeof value === 'boolean'
        ? 'Bool'
        : Number.isInteger(value)
          ? 'Int'
          : 'Double';
  }

  struct(name: string, schema: Schema): string {
    const nested: string[] = [];
    const fields = this.fields(schema, nested);
    const stored = fields.filter(field => field.constant === undefined);
    const required = new Set(schema.required ?? []);
    const keys = fields.map(field => `case ${field.name}`).join('; ');
    const lines = [
      ...stored.map(
        field => `${doc(field.schema)}public var ${field.name}: ${field.type}${field.optional ? '?' : ''}`,
      ),
      '',
      `public init(${stored.map(field => `${field.name}: ${field.type}${field.optional ? '? = nil' : ''}`).join(', ')}) {`,
      ...stored.map(field => `  self.${field.name} = ${field.name}`),
      '}',
      '',
      `enum CodingKeys: String, CodingKey { ${keys} }`,
      '',
      'public init(from decoder: any Decoder) throws {',
      ...(stored.length ? ['  let container = try decoder.container(keyedBy: CodingKeys.self)'] : []),
      ...stored.map(
        field =>
          `  ${field.name} = try container.decode${field.optional ? 'IfPresent' : ''}(${field.type}.self, forKey: .${field.name})`,
      ),
      '}',
      '',
      'public func encode(to encoder: any Encoder) throws {',
      '  var container = encoder.container(keyedBy: CodingKeys.self)',
      // A required key that may be null is written as null; an optional one is left out when absent.
      ...fields.map(field =>
        field.constant !== undefined
          ? `  try container.encode(${literal(field.constant)}, forKey: .${field.name})`
          : `  try container.encode${field.optional && !required.has(field.key) ? 'IfPresent' : ''}(${field.name}, forKey: .${field.name})`,
      ),
      '}',
      ...nested.flatMap(declaration => ['', declaration]),
    ];
    return `${doc(schema)}public struct ${name}: Codable, Hashable, Sendable {\n${indent(lines.join('\n'))}\n}`;
  }

  enumeration(name: string, values: unknown[], schema: Schema): string {
    const raw = values.every(value => typeof value === 'string')
      ? 'String'
      : values.every(Number.isInteger)
        ? 'Int'
        : undefined;
    if (!raw) throw new Error(`Unsupported enum ${name}: ${literal(values)}`);
    const cases = values.map(value => `case ${caseName(String(value))} = ${literal(value)}`);
    return `${doc(schema)}public enum ${name}: ${raw}, Codable, Hashable, Sendable, CaseIterable {\n${indent(cases.join('\n'))}\n}`;
  }

  /** A union tagged by one property whose constant differs in every member. */
  union(name: string, schema: Schema): string {
    const members = schema.oneOf!;
    const keys = Object.keys(members[0]!.properties ?? {}).filter(key => {
      const values = members.map(member => member.properties?.[key]?.const);
      return values.every(value => typeof value === 'string') && new Set(values).size === members.length;
    });
    if (keys.length !== 1) throw new Error(`Union ${name} has no single string tag`);
    const tag = keys[0]!;
    const variants = members.map(member => {
      const value = member.properties![tag]!.const as string;
      const scratch: string[] = [];
      return {
        value,
        caseName: caseName(value),
        type: typeName(value),
        member,
        fields: this.fields(member, scratch).filter(
          field => field.key !== tag && field.constant === undefined,
        ),
      };
    });
    // Fields every member stores with the same type are readable on the union itself. A nested type is per member, so
    // only primitives and top-level types qualify.
    const shareable = (type: string) => {
      const base = type.replace(/^\[(String: )?|\]$/g, '');
      return PRIMITIVES.has(base) || base.startsWith('WivynKit.');
    };
    const shared = variants[0]!.fields.filter(
      field =>
        shareable(field.type) &&
        variants.every(variant =>
          variant.fields.some(
            other =>
              other.key === field.key && other.type === field.type && other.optional === field.optional,
          ),
        ),
    );
    const lines = [
      ...variants.map(variant => `case ${variant.caseName}(${variant.type})`),
      '',
      `private enum TagKey: String, CodingKey { case ${identifier(tag)} = ${literal(tag)} }`,
      '',
      'public init(from decoder: any Decoder) throws {',
      '  let container = try decoder.container(keyedBy: TagKey.self)',
      `  switch try container.decode(String.self, forKey: .${identifier(tag)}) {`,
      ...variants.map(
        variant =>
          `  case ${literal(variant.value)}: self = .${variant.caseName}(try ${variant.type}(from: decoder))`,
      ),
      `  case let other: throw DecodingError.dataCorruptedError(forKey: .${identifier(tag)}, in: container, debugDescription: "Unknown ${tag} \\(other)")`,
      '  }',
      '}',
      '',
      'public func encode(to encoder: any Encoder) throws {',
      '  switch self {',
      ...variants.map(variant => `  case .${variant.caseName}(let value): try value.encode(to: encoder)`),
      '  }',
      '}',
      ...shared.flatMap(field => [
        '',
        `public var ${field.name}: ${field.type}${field.optional ? '?' : ''} {`,
        '  switch self {',
        ...variants.map(variant => `  case .${variant.caseName}(let value): value.${field.name}`),
        '  }',
        '}',
      ]),
      ...variants.flatMap(variant => [
        '',
        this.struct(variant.type, {
          ...variant.member,
          properties: { ...variant.member.properties, [tag]: { const: variant.value } },
        }),
      ]),
    ];
    return `${doc(schema)}public enum ${name}: Codable, Hashable, Sendable {\n${indent(lines.join('\n'))}\n}`;
  }
}

function contracts(): Contract[] {
  return (Object.values(modules) as unknown[]).filter(
    (value): value is Contract =>
      !!value && typeof value === 'object' && 'methods' in value && 'events' in value && 'name' in value,
  );
}

/** The whole generated Swift file. */
export function swiftSource(): string {
  const registry = z.registry<{ id: string }>();
  for (const [name, value] of Object.entries(modules))
    if (name.endsWith('Schema') && value instanceof z.ZodType && !registry.has(value))
      registry.add(value, { id: name.slice(0, -'Schema'.length) });
  // Method and event schemas that are not exported get a name inside their module's namespace.
  const local = new Map<z.ZodType, string>();
  for (const contract of contracts()) {
    for (const [method, spec] of Object.entries(contract.methods))
      for (const side of ['input', 'output'] as const) {
        const schema = spec[side];
        if (!registry.has(schema)) {
          const id = `__${contract.name}.${method}.${side}`;
          registry.add(schema, { id });
          local.set(schema, id);
        }
      }
    for (const [event, schema] of Object.entries(contract.events))
      if (!registry.has(schema)) {
        const id = `__${contract.name}.${event}.event`;
        registry.add(schema, { id });
        local.set(schema, id);
      }
  }
  const defs = (
    z.toJSONSchema(registry, {
      uri: id => `#/$defs/${id}`,
      unrepresentable: 'any',
      io: 'output',
      cycles: 'ref',
      reused: 'inline',
    }) as unknown as { schemas: Record<string, Schema> }
  ).schemas;
  const topLevel = Object.keys(defs)
    .filter(id => !id.startsWith('__'))
    .sort();
  const generator = new Generator();

  const refOrLocal = (schema: z.ZodType, side: 'Input' | 'Output' | 'Payload', nested: string[]) => {
    const id = local.get(schema);
    const json = defs[id ?? registry.get(schema)!.id]!;
    if (!id) return `public typealias ${side} = ${qualified(typeName(registry.get(schema)!.id))}`;
    const inner: string[] = [];
    const type = generator.type(json, side, inner);
    nested.push(...inner);
    return type === side ? '' : `public typealias ${side} = ${type}`;
  };

  const modulesSource = contracts().map(contract => {
    const members: string[] = [];
    const names = new Set<string>();
    const member = (name: string) => {
      if (names.has(name)) throw new Error(`${contract.name}.${name} is declared twice`);
      names.add(name);
      return name;
    };
    for (const [method, spec] of Object.entries(contract.methods)) {
      const nested: string[] = [];
      const header = [
        `public static let module = ${literal(contract.name)}`,
        `public static let method = ${literal(method)}`,
        refOrLocal(spec.input, 'Input', nested),
        refOrLocal(spec.output, 'Output', nested),
      ].filter(Boolean);
      const lines = [...header, ...nested.flatMap(declaration => ['', declaration])];
      members.push(`public enum ${member(typeName(method))}: Method {\n${indent(lines.join('\n'))}\n}`);
    }
    for (const [event, schema] of Object.entries(contract.events)) {
      const nested: string[] = [];
      const header = [
        `public static let module = ${literal(contract.name)}`,
        `public static let event = ${literal(event)}`,
        refOrLocal(schema, 'Payload', nested),
      ].filter(Boolean);
      const lines = [...header, ...nested.flatMap(declaration => ['', declaration])];
      members.push(
        `public enum ${member(`${typeName(event)}Event`)}: Event {\n${indent(lines.join('\n'))}\n}`,
      );
    }
    return `public enum ${typeName(contract.name)} {\n${indent(members.join('\n\n'))}\n}`;
  });

  return [
    '// Generated by `pnpm swift` from packages/protocol. Do not edit.',
    '',
    'import Foundation',
    '',
    ...topLevel.flatMap(id => [generator.declaration(typeName(id), defs[id]!), '']),
    // Under one namespace, because a module and a schema may share a name (the `todo` module and its `Todo`).
    `public enum Modules {\n${indent(modulesSource.join('\n\n'))}\n}`,
    '',
  ].join('\n');
}
