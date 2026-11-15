import { DatabaseSync } from 'node:sqlite';
import { TriggerIndex } from '../../../apps/core/src/modules/memory/lexical.js';

// Observation is scoped to one admission, leaving background work outside the samples.
let current: Record<string, number> | null = null;
let historyStart = 0;
const samples: Record<string, number[]> = {};
function add(key: string, ms: number) { if (current) current[key] = (current[key] ?? 0) + ms; }
export function timed<T>(key: string, operation: () => T): T {
 const start = performance.now();
 try { return operation(); } finally { add(key, performance.now() - start); }
}
export async function timedAsync<T>(key: string, operation: () => Promise<T>): Promise<T> {
 const start = performance.now();
 try { return await operation(); } finally { add(key, performance.now() - start); }
}
export function begin() { current = {}; historyStart = 0; }
export function end() {
 if (current) {
  current.diffusionScoring=(current.activation??0)-(current.lexical??0)-(current.triggers??0);
  for (const key of ['windows','history','lexical','triggers','activation','diffusionScoring','mood','injection']) (samples[key] ??= []).push(current[key] ?? 0);
 }
 current = null;
}
export function mood<T>(operation: () => T): T {
 if (current && historyStart) { add('history', performance.now() - historyStart); historyStart = 0; }
 return timed('mood', operation);
}
export function report() {
 const result = Object.fromEntries(Object.entries(samples).map(([key, values]) => [key, {n: values.length, p50: [...values].sort((a,b)=>a-b)[Math.ceil(values.length/2)-1], samples: values}]));
 for (const key of Object.keys(samples)) delete samples[key];
 return result;
}
export function install() {
 const prepare = DatabaseSync.prototype.prepare;
 DatabaseSync.prototype.prepare = function(sql: string) {
  const statement = prepare.call(this, sql);
  const category = /MATCH/.test(sql) ? 'lexical' : /^INSERT INTO injections/.test(sql) ? 'injection' : null;
  if (category) for (const method of ['all','get','run'] as const) {
   const original = statement[method].bind(statement);
   (statement[method] as any) = (...args: any[]) => timed(category, () => (original as any)(...args));
  }
  if (/SELECT node_ids,content FROM injections/.test(sql) && current) historyStart = performance.now();
  if (/SELECT version FROM injection_versions/.test(sql)) {
   const get=statement.get.bind(statement);
   statement.get=(...args:any[])=>{if(current&&!historyStart)historyStart=performance.now();return (get as any)(...args);};
  }
  return statement;
 };
 const match = TriggerIndex.prototype.match;
 TriggerIndex.prototype.match = function(text: string) { return timed('triggers', () => match.call(this, text)); };
}
