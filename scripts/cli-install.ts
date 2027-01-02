import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { installCliWrapper } from '../apps/core/src/cli/install.js';
import { resolveCliPaths } from '../apps/core/src/cli/paths.js';
import { createTerminalUi, detectColorLevel } from '../apps/core/src/cli/ui.js';

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const cliScriptPath = resolve(repoRoot, 'apps/core/dist/cli.js');
const paths = resolveCliPaths(process.env);
const colorLevel = detectColorLevel({ isTTY: Boolean(process.stdout.isTTY), env: process.env });
const ui = createTerminalUi(colorLevel);

const result = await installCliWrapper({
  nodePath: process.execPath,
  cliScriptPath,
  installDir: paths.installDir,
  pathEnv: process.env.PATH,
});

const lines = [
  `${ui.dot('running')} ${ui.ok('Installed global CLI', true)}  ${ui.wisteria(result.binPath)}`,
  ...ui.keyValues(
    [
      ['Node', result.nodePath],
      ['Entrypoint', result.cliScriptPath],
    ],
    '  ',
  ),
];

if (!result.inPath) {
  lines.push(
    '',
    ui.hint('Add to PATH:', `export PATH="${paths.installDir}:$PATH"`),
  );
} else {
  lines.push('', ui.hint('Verify:', 'wivyn status'));
}

process.stdout.write(`${lines.join('\n')}\n`);
