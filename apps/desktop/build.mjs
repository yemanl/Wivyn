import { build } from 'esbuild';
await build({ entryPoints: ['src/main.ts'], outdir: 'dist', bundle: true, platform: 'node', format: 'esm', external: ['electron', '@wivyn/accord'], define: { __WIVYN_TEST__: 'false' }, minifySyntax: true });
await build({ entryPoints: ['src/preload.ts'], outfile: 'dist/preload.cjs', bundle: true, platform: 'node', format: 'cjs', external: ['electron'] });
if (process.argv.includes('--e2e')) await build({ entryPoints: ['src/main.ts'], outfile: 'dist/main-e2e.js', bundle: true, platform: 'node', format: 'esm', external: ['electron', '@wivyn/accord'], define: { __WIVYN_TEST__: 'true' } });

if (process.argv.includes('--e2e')) await build({ entryPoints: ['../heartwood/src/fixtures/desktop-execution.ts'], outfile: '../heartwood/dist/desktop-e2e.js', bundle: true, platform: 'node', format: 'esm', packages: 'external' });
