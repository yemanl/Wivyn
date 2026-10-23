import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL(`../apps/renderer/src/${path}`, import.meta.url), 'utf8');
const stylesheets = ['shell.css', 'conversation.css', 'feature-surfaces.css', 'features/tasks/task-surfaces.css', 'components/work-row.css', 'components/presentation.css', 'components/pin-sorting.css'];

test('renderer stylesheet consumers keep shadcn muted surfaces separate from text and share one palette', () => {
  const theme = read('theme.css');
  assert.match(theme, /color-scheme:\s*dark\s*;/);
  for (const file of stylesheets) {
    const css = read(file);
    assert.doesNotMatch(css, /prefers-color-scheme/);
    assert.doesNotMatch(css, /#[0-9a-f]{3,8}\b/i, `${file} has a second palette`);
    assert.doesNotMatch(css, /(?:^|[;{])\s*color:\s*var\(--muted\)/m, `${file} uses a surface as text`);
    assert.doesNotMatch(css, /(?:border-left|border-inline-start):/, `${file} retains an edge stripe`);
  }
});

test('canonical primary, destructive and Find foreground pairs have readable contrast', () => {
  const css = read('theme.css');
  const values = new Map([...css.matchAll(/(--[\w-]+):\s*([^;]+);/g)].map(match => [match[1], match[2].trim()]));
  function color(name) {
    const value = values.get(name);
    assert.ok(value, `missing ${name}`);
    const alias = /^var\((--[\w-]+)\)$/.exec(value);
    if (alias) return color(alias[1]);
    assert.match(value, /^#[\da-f]{6}$/i);
    return value;
  }
  function luminance(hex) {
    const channels = [1, 3, 5].map(offset => {
      const channel = parseInt(hex.slice(offset, offset + 2), 16) / 255;
      return channel <= .04045 ? channel / 12.92 : ((channel + .055) / 1.055) ** 2.4;
    });
    return channels[0] * .2126 + channels[1] * .7152 + channels[2] * .0722;
  }
  for (const [background, foreground] of [
    ['--background', '--foreground'], ['--card', '--card-foreground'],
    ['--muted', '--muted-foreground'], ['--primary', '--primary-foreground'],
    ['--primary-hover', '--primary-foreground'], ['--primary-pressed', '--primary-foreground'],
    ['--destructive', '--destructive-foreground'],
    ['--find', '--find-foreground'], ['--find-active', '--find-active-foreground'],
  ]) {
    const a = luminance(color(background)), b = luminance(color(foreground));
    assert.ok((Math.max(a, b) + .05) / (Math.min(a, b) + .05) >= 4.5, `${background}/${foreground} contrast`);
  }
  assert.notEqual(color('--find'), color('--find-active'));
});
