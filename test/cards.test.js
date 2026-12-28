import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cardHtml, cardName, chip, suitNames } from '../public/cards.js';
import { newDeck, SUITS } from '../public/rules.js';
import { DRIFTS, sample } from '../public/season.js';
import { DECKS, settings, THEMES } from '../public/settings.js';
import { homeView, sheetView } from '../public/views.js';

const page = readFileSync(new URL('../public/index.html', import.meta.url), 'utf8');
const pictures = new Set([...page.matchAll(/<symbol id="s-([\w-]+)"/g)].map((m) => m[1]));
const used = (html) => [...html.matchAll(/href="#s-([\w-]+)"/g)].map((m) => m[1]);

/** Look at something with each deck in turn. */
function inEachDeck(look) {
  const was = settings.deck;
  const seen = {};
  for (const deck of Object.keys(DECKS)) {
    settings.deck = deck;
    seen[deck] = look(deck);
  }
  settings.deck = was;
  return seen;
}

test('the suits are animals until someone chooses the classic ones', () => {
  assert.equal(settings.deck, 'animals');
  assert.deepEqual(inEachDeck(() => ['D7a', 'H12b', 'C3a', 'S13b', 'T11a', 'X1'].map(cardName)), {
    animals: ['7 of sheep', 'Queen of alpacas', '3 of lizards', 'King of cats', 'Jack of elks', 'Joker'],
    classic: ['7 of diamonds', 'Queen of hearts', '3 of clubs', 'King of spades', 'Jack of stars', 'Joker'],
  });
});

test('each deck draws every card with its own pictures, and they are all on the page', () => {
  const seen = inEachDeck((deck) => {
    assert.deepEqual(Object.keys(suitNames()).sort(), [...SUITS].sort());
    const drawn = new Set(newDeck().flatMap((id) => used(cardHtml(id, 5) + chip(id))));
    for (const picture of drawn) assert.ok(pictures.has(picture) && picture.startsWith(`${deck}-`), picture);
    return drawn.size;
  });
  assert.deepEqual(seen, { animals: 7, classic: 6 }, 'five suits and a Joker, plus a dragon’s head for the corner');
});

test('the back of a card is nine whole diamonds, equally far in from every side', () => {
  const style = readFileSync(new URL('../public/style.css', import.meta.url), 'utf8');
  const [, inset, outline] = style.match(/\.back::before \{[^}]* inset: ([^;]+);[^}]*polygon\(evenodd,([^)]+)\)/);
  assert.match(inset, /^[\d.]+em$/);
  const points = outline.split(',').map((point) => point.trim().split(' ').map((n) => parseFloat(n) * 0.06)); // from 0 to 6
  /** A spot is colored in if a line from there to the edge crosses the outline an odd number of times. */
  const colored = (x, y) => points.filter(([x1, y1], i) => {
    const [x2, y2] = points[(i + 1) % points.length];
    return y1 > y !== y2 > y && x > x1 + ((y - y1) / (y2 - y1)) * (x2 - x1);
  }).length % 2 === 1;
  for (let x = 0.07; x < 6; x += 0.1) { // spots that are never right on an outline
    for (let y = 0.05; y < 6; y += 0.1) {
      assert.equal(colored(x, y), Math.abs((x % 2) - 1) + Math.abs((y % 2) - 1) < 1, `${x}, ${y}`);
    }
  }
});

test('no picture is missing from the welcome page, settings, rules or seasons', () => {
  inEachDeck((deck) => {
    const settingsPage = sheetView({ name: 'settings' }, null);
    const rules = sheetView({ name: 'rules' }, null);
    const html = homeView({ name: '', pickTheme: true }) + settingsPage + rules + Object.keys(THEMES).map(sample).join('');
    assert.ok(used(html).length > 30);
    for (const picture of [...used(html), ...Object.values(DRIFTS).flat()]) assert.ok(pictures.has(picture), picture);
    assert.ok(rules.includes(`five suits (${Object.values(suitNames()).join(', ')})`));
    assert.match(settingsPage, new RegExp(`data-name="deck" data-value="${deck}" aria-pressed="true"`));
  });
});
