// pnpm nightly:seed: one-way snapshot of Stable's home assets (~/.wivyn) into Nightly (~/.wivyn-nightly).
import { seedChannelHome } from '../apps/core/src/runtime/seed.ts';

const result = await seedChannelHome({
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
