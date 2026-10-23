import { Braces, List } from 'lucide-react';
import { useState } from 'react';
import { Button } from '@/components/ui/button';
import { Inspector } from '@/inspector/Inspector';

type Param = { name: string; type: string; required: boolean; description: string };

const typeOf = (schema: Record<string, unknown>): string => {
  if (Array.isArray(schema.enum)) return schema.enum.map(v => JSON.stringify(v)).join(' | ');
  if (Array.isArray(schema.type)) return schema.type.join(' | ');
  if (schema.type === 'array' && schema.items && typeof schema.items === 'object') return `${typeOf(schema.items as Record<string, unknown>)}[]`;
  return typeof schema.type === 'string' ? schema.type : 'any';
};

/** The top-level parameters of a JSON Schema object, or null when it is not one we can list honestly. */
export function paramsOf(schema: Record<string, unknown>): Param[] | null {
  const properties = schema.properties;
  if (schema.type !== 'object' || !properties || typeof properties !== 'object' || Array.isArray(properties)) return null;
  const required = new Set(Array.isArray(schema.required) ? schema.required.filter(v => typeof v === 'string') : []);
  return Object.entries(properties as Record<string, unknown>).map(([name, value]) => {
    const prop = value && typeof value === 'object' ? value as Record<string, unknown> : {};
    return { name, type: typeOf(prop), required: required.has(name), description: typeof prop.description === 'string' ? prop.description : '' };
  });
}

/** A tool's input schema as a parameter list, with the raw JSON one click away. All of it is untrusted text. */
export function SchemaView({ schema }: { schema: Record<string, unknown> }) {
  const params = paramsOf(schema);
  const [raw, setRaw] = useState(params === null);
  const json = JSON.stringify(schema, null, 2);
  const meta = params ? `${params.length} 个参数 · ${params.filter(p => p.required).length} 个必填` : 'JSON Schema';
  const tools = params && (
    <Button variant="ghost" size="icon-xs" aria-label={raw ? '看参数列表' : '看原始 JSON'} onClick={() => setRaw(!raw)}>
      {raw ? <List /> : <Braces />}
    </Button>
  );
  return (
    <Inspector label="输入 schema" meta={meta} text={json} mono tools={tools}>
      {!raw && params && (
        params.length === 0 ? <p className="px-3 py-2.5 text-xs text-subtle-foreground">不需要参数。</p> : (
          <ul aria-label="参数" className="max-h-80 divide-y overflow-auto select-text">
            {params.map(p => (
              <li key={p.name} className="grid grid-cols-[minmax(0,10rem)_1fr] gap-x-4 px-3 py-2 text-xs">
                <span className="flex min-w-0 items-baseline gap-1.5">
                  <span className="truncate font-mono text-foreground">{p.name}</span>
                  {p.required && <span className="shrink-0 text-destructive" aria-label="必填">*</span>}
                </span>
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="font-mono text-[11px] break-all text-highlight-foreground">{p.type}</span>
                  {p.description && <span className="break-words text-muted-foreground">{p.description}</span>}
                </span>
              </li>
            ))}
          </ul>
        )
      )}
    </Inspector>
  );
}
