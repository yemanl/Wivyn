import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

/**
 * The panel keeps one alert per visible surface. Each region renders the shared error
 * itself, so the panel-level alert must not duplicate it while that region is shown.
 * This is a wiring assertion over the production component because the Routines region
 * is where a stale navigation/refresh refusal is announced.
 */
const source = readFileSync(new URL('../../ProactivePanel.tsx', import.meta.url), 'utf8');
test('the Routines region receives the shared error and the panel does not duplicate it', () => {
  const center = source.slice(source.indexOf('<RoutineCenter'), source.indexOf('/>', source.indexOf('<RoutineCenter')));
  assert.match(center, /\berror=\{error\}/u, 'RoutineCenter must receive the shared error');
  const panelAlert = source.match(/\{error && [^}]*<p role="alert">\{error\}<\/p>\}/u);
  assert.ok(panelAlert, 'the panel keeps an alert for surfaces that do not render their own');
  assert.match(panelAlert![0], /tab !== 'routines'/u, 'the Routines tab must not render the panel alert as well');
});
test('the Routines region renders its own alert for that error', () => {
  const center = readFileSync(new URL('./RoutineCenter.tsx', import.meta.url), 'utf8');
  assert.match(center, /\{error && <p role="alert">\{error\}<\/p>\}/u);
});
