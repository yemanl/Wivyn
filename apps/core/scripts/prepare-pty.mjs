// node-pty 1.1.0 publishes the Darwin spawn helper without its executable bit.
// Replace the local file so chmod never touches a hard-linked pnpm store entry.
import { copyFileSync, chmodSync, renameSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';

if (process.platform === 'darwin') {
  const helper = createRequire(import.meta.url).resolve(`node-pty/prebuilds/darwin-${process.arch}/spawn-helper`);
  if (!(statSync(helper).mode & 0o100)) {
    const local = `${helper}.${process.pid}`;
    copyFileSync(helper, local);
    chmodSync(local, 0o755);
    renameSync(local, helper);
  }
}
