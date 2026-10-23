import { test } from 'node:test';
import { smoke } from '../../../scripts/smoke.js';

test('real loopback API handles health, submission and security failures', smoke);
