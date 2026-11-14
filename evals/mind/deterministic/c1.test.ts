import assert from 'node:assert/strict';
import { test } from 'node:test';
import { c1Metrics } from './c1-metrics.js';
import { checkMindPrompts } from '../../../apps/core/src/testing/persona.js';
import { validateOffModules } from '../../../apps/core/src/testing/eval.js';

test('C1 deterministic baseline preserves recall, barriers, bounded emotion and a blank temperament across three thousand-turn seeds',async()=>{
  await checkMindPrompts();
  assert.deepEqual(validateOffModules('memory,emotion,pulse'),['title','memory','emotion','pulse']);
  for(const seed of [153,154,155]){
    const result=await c1Metrics(seed);
    assert.equal(result.cueHits,result.cueQueries);
    assert.equal(result.associationHits,result.associationQueries);
    assert.equal(result.intrusions,0);assert.equal(result.resurrected,0);
    assert.equal(result.soakTurns,1000);assert.equal(result.boundViolations,0);
    assert.deepEqual({...result.temperament},{valence:0,arousal:0,dominance:0});
    assert.ok(Object.values(result.variance).every(value=>Number.isFinite(value)&&value>0));
    assert.ok(Object.values(result.decayedMood).every(value=>Math.abs(value)<1e-10));
  }
});
