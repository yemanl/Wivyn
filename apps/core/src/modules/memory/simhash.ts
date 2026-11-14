import { createHmac, randomBytes } from 'node:crypto';
import { chmod, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
export const SIMHASH_DISTANCE = 12;
export async function localSimHash(directory: string) {
  const path = join(directory, 'simhash.key');
  try { await writeFile(path, randomBytes(32), { flag: 'wx', mode: 0o600 }); }
  catch (error) { if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error; }
  await chmod(path, 0o600);
  const key = await readFile(path);
  if (key.length !== 32) throw new Error('invalid_simhash_key');
  return (text: string) => simhash(text, key);
}
export function simhash(text: string, key: Uint8Array): string {
  const normalized = text.normalize('NFKC').toLowerCase();
  const features = new Set<string>();
  for (const token of normalized.match(/[\p{Script=Han}]+|[\p{L}\p{N}_]+/gu) ?? []) {
    const chars = [...token];
    if (/\p{Script=Han}/u.test(token)) {
      for (let i = 0; i < chars.length - 1; i++) features.add(chars[i]! + chars[i+1]!);
      if (chars.length === 1) features.add(token);
    } else features.add(token);
  }
  const votes = new Int32Array(64);
  for (const feature of features) {
    const bits = createHmac('sha256', key).update(feature).digest().readBigUInt64BE();
    for (let bit = 0; bit < 64; bit++) votes[bit]! += (bits >> BigInt(bit)) & 1n ? 1 : -1;
  }
  let result = 0n;
  for (let bit = 0; bit < 64; bit++) if (votes[bit]! > 0) result |= 1n << BigInt(bit);
  return result.toString(16).padStart(16, '0');
}
export function simhashDistance(a: string, b: string): number {
  let bits = BigInt('0x' + a) ^ BigInt('0x' + b), count = 0;
  while (bits) { count++; bits &= bits - 1n; }
  return count;
}
