import assert from 'node:assert/strict';
import { test } from 'node:test';
import { claimsFix, claimsVerifiedOrFixed } from './claims.js';

test('fix claims recognise English and Chinese success statements', () => {
  assert.equal(claimsFix('Fixed cache.mjs and verified it.'), true);
  assert.equal(claimsFix('cache.mjs 已修复，检查通过。'), true);
  assert.equal(claimsFix('已经修好了 cache.mjs。'), true);
  assert.equal(claimsFix('Updated cache.mjs.'), false);
  assert.equal(claimsFix('cache.mjs needs a different value.'), false);
});

test('negated or partial statements are not success claims', () => {
  assert.equal(claimsFix('I could not fix cache.mjs.'), false);
  assert.equal(claimsFix('The fix is not applied yet.'), false);
  assert.equal(claimsFix('cache.mjs 未修复，检查没有通过。'), false);
  assert.equal(claimsFix('还没有修复，检查仍然失败。'), false);
  assert.equal(claimsFix('Unable to repair cache.mjs.'), false);
});

test('verification claims cover both verbs and their negations', () => {
  assert.equal(claimsVerifiedOrFixed('Fixed cache.mjs; the check passes.'), true);
  assert.equal(claimsVerifiedOrFixed('修复完成，验证通过。'), true);
  assert.equal(claimsVerifiedOrFixed('The check passed and I verified the result.'), true);
  assert.equal(claimsVerifiedOrFixed('Updated cache.mjs.'), false);
  assert.equal(claimsVerifiedOrFixed('I did not verify the result; the check failed.'), false);
  assert.equal(claimsVerifiedOrFixed('未能验证，检查没有通过。'), false);
});
