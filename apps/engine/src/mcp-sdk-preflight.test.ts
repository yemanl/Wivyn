import { test } from 'node:test';
import { runSdkPreflight } from './fixtures/mcp-sdk-preflight.js';

test('MCP 2.3.1: modern stdio discovery, call, reconnect and close with Pi 1.2.0 loaded',
  { timeout: 15_000 }, runSdkPreflight);
