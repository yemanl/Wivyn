// pnpm nightly:seed exports home assets and a one-way mind snapshot; --blank skips mind export.
import { seedChannelHome } from '../apps/core/src/runtime/seed.ts';

if (process.argv.slice(2).some(arg => arg !== '--blank')) throw new Error('unknown_seed_option');
const result = await seedChannelHome({
  blank: process.argv.includes('--blank'),
  ...(process.env.WIVYN_SEED_SOURCE_DATA_DIRECTORY ? { sourceDataDirectory: process.env.WIVYN_SEED_SOURCE_DATA_DIRECTORY } : {}),
  ...(process.env.WIVYN_SEED_SOURCE_HOME ? { sourceHome: process.env.WIVYN_SEED_SOURCE_HOME } : {}),
  ...(process.env.WIVYN_SEED_TARGET_HOME ? { targetHome: process.env.WIVYN_SEED_TARGET_HOME } : {}),
  ...(process.env.WIVYN_SEED_TARGET_DATA_DIRECTORY ? { targetDataDirectory: process.env.WIVYN_SEED_TARGET_DATA_DIRECTORY } : {}),
});

console.log(`Seeded Nightly home (${result.copiedFiles.length} file(s)): ${result.sourceHome} -> ${result.targetHome}`);
if (result.rewrittenMcpServers.length > 0) {
  console.log(`Rewrote Stable home path references in mcp.json for: ${result.rewrittenMcpServers.join(', ')}`);
}
if (result.externalMcpServers.length > 0) {
  console.log(`Note: external MCP servers (${result.externalMcpServers.join(', ')}) keep their own backend state outside Wivyn.`);
}

console.log(`Mind snapshot: ${result.mindManifest.blank ? "blank" : `log ${result.mindManifest.logSeq}`}; previous Nightly databases: ${result.mindBackup}`);
