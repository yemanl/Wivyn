#!/usr/bin/env node
import { fileURLToPath } from 'node:url';
import { runCli } from './cli/commands.js';

const cliScriptPath = fileURLToPath(import.meta.url);
const code = await runCli(process.argv.slice(2), { cliScriptPath });
process.exitCode = code;
