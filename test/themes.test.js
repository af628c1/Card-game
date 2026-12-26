import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DRIFTS } from '../public/season.js';
import { DECKS, THEMES } from '../public/settings.js';

const css = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const colors = (block) => Object.fromEntries([...block.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => m.slice(1)));
const shared = colors(css.match(/:root \{([^}]*)\}/)[1]);
const schemes = Object.fromEntries(
  [...css.matchAll(/\[data-theme='(\w+)'\] \{([^}]*)\}/g)].map(([, name, block]) => [name, colors(block)]),
);

const decks = Object.fromEntries([...css.matchAll(/^\[data-deck='(\w+)'\] \{([^}]*)\}/gm)].map(([, name, block]) => [name, colors(block)]));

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
  const bits = ['bit-1', 'bit-2', 'bit-3']; // for the ones with something drifting by
  for (const [name, scheme] of Object.entries(schemes)) {
    assert.deepEqual(Object.keys(scheme).sort(), name in DRIFTS ? [...names, ...bits].sort() : names, name);
  }
  assert.deepEqual(Object.keys(DRIFTS).filter((name) => !(name in THEMES)), []);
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
    for (const [a, b] of outlines) assert.ok(contrast(c[a], c[b]) >= 3, `${name}: ${a} on ${b}`);
    // Whatever drifts by goes behind the words on the table. Some of it has colors of its own, like a popsicle.
    const own = (DRIFTS[name] ?? []).flatMap((picture) =>
      page.match(new RegExp(`<symbol id="s-${picture}".*?</symbol>`, 's'))[0].match(/#[0-9a-f]{6}/g) ?? []);
    for (const color of [c['bit-1'], c['bit-2'], c['bit-3'], ...own].filter(Boolean)) {
      assert.ok(contrast(c.text, color) >= 4.5, `${name}: text over ${color}`);
      assert.ok(contrast(c['text-dim'], color) >= 3, `${name}: dim text over ${color}`);
    }
  }
});

test('every suit is easy to see on plain and wild cards, in both decks', () => {
  assert.deepEqual(Object.keys(decks).sort(), Object.keys(DECKS).sort());
  for (const [name, deck] of Object.entries(decks)) {
    const c = { ...shared, ...deck };
    for (const suit of ['star', 'heart', 'club', 'spade', 'diamond']) {
      for (const card of ['paper', 'wild']) assert.ok(contrast(c[suit], c[card]) >= 3, `${name}: ${suit} on a ${card} card`);
    }
  }
});
