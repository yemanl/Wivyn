import assert from 'node:assert/strict';
import test from 'node:test';
import { defaultAppearance, normalize, rootStyle, useAppearance } from './appearance-store';

test('changes are clamped to what the page can show, and reset returns the default look', () => {
  const { set, reset } = useAppearance.getState();
  set({ glow: 140, paper: -5, light: 'moon' });
  assert.equal(useAppearance.getState().glow, 100);
  assert.equal(useAppearance.getState().paper, 0);
  assert.equal(useAppearance.getState().light, 'moon');
  reset();
  const { light, glow, drift, pool, paper } = useAppearance.getState();
  assert.deepEqual({ light, glow, drift, pool, paper }, defaultAppearance);
});

test('a damaged saved look keeps only the fields that make sense', () => {
  assert.deepEqual(normalize({ light: 'neon' as never, glow: Number.NaN, paper: 40.4, drift: 'yes' as never }), { paper: 40 });
});

test('the look reaches CSS as a palette name and two strengths', () => {
  assert.deepEqual(rootStyle({ ...defaultAppearance, glow: 35, paper: 90 }), { light: 'wisteria', vars: { '--vine-glow': '0.35', '--paper-veil': '90%' } });
});
