// pnpm swift: regenerates the app's protocol types from packages/protocol.
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { SWIFT_OUTPUT, swiftSource } from '../packages/protocol/src/swift.js';

await writeFile(join(import.meta.dirname, '..', SWIFT_OUTPUT), swiftSource());
console.log(`Wrote ${SWIFT_OUTPUT}`);
