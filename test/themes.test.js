import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { THEMES } from '../public/settings.js';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const colors = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => m.slice(1)));
const shared = colors(css.match(/:root \{([^}]*)\}/)[1]);
const schemes = Object.fromEntries(
  [...css.matchAll(/\[data-theme='(\w+)'\] \{([^}]*)\}/g)].map(([, name, block]) => [name, colors(block)]),
);

const luminance = (hex) => {
  const [r, g, b] = [1, 3, 5]
    .map((i) => parseInt(hex.slice(i, i + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const contrast = (a, b) => {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light + 0.05) / (dark + 0.05);
};

test('every color scheme is defined in full', () => {
  assert.deepEqual(Object.keys(schemes).sort(), Object.keys(THEMES).sort());
  const names = Object.keys(schemes.lilac).sort();
  assert.ok(names.length > 10);
  for (const scheme of Object.values(schemes)) assert.deepEqual(Object.keys(scheme).sort(), names);
});

test('text and outlines are easy to see in every color scheme', () => {
  const text = [
    ['text', 'table-2'], ['text', 'tray'], ['text', 'accent'], ['text-dim', 'table-2'], ['text-dim', 'tray'], ['text-dim', 'paper'],
    ['mark-text', 'table-2'], ['mark-text', 'tray'], ['good', 'tray'], ['danger', 'paper'], ['danger', 'tray'], ['danger', 'table-2'],
    ['paper', 'mark'], ['text', 'wild'], ['text', 'wild-edge'],
  ];
  const outlines = [['mark', 'tray'], ['mark', 'table-2'], ['mark', 'paper']];
  for (const [name, scheme] of Object.entries(schemes)) {
    const c = { ...shared, ...scheme };
    for (const [a, b] of text) assert.ok(contrast(c[a], c[b]) >= 4.5, `${name}: ${a} on ${b} is ${contrast(c[a], c[b]).toFixed(2)}`);
    for (const suit of ['star', 'heart', 'club', 'spade', 'diamond']) {
      for (const card of ['paper', 'wild']) assert.ok(contrast(c[suit], c[card]) >= 3, `${suit} on a ${card} card`);
    }
    for (const [a, b] of outlines) assert.ok(contrast(c[a], c[b]) >= 3, `${name}: ${a} on ${b}`);
  }
});
