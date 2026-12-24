import test from 'node:test';
import assert from 'node:assert/strict';
import {
  arrange, bestDiscard, cardPoints, handPoints, isBook, isMeld, isRun, newDeck, orderMeld, parse,
} from '../public/rules.js';

test('deck is 116 unique cards with six jokers', () => {
  const deck = newDeck();
  assert.equal(deck.length, 116);
  assert.equal(new Set(deck).size, 116);
  assert.equal(deck.filter((c) => parse(c).joker).length, 6);
  assert.equal(deck.filter((c) => parse(c).suit === 'T').length, 22);
});

test('points: face value, J/Q/K 11-13, round wild 20, joker 50', () => {
  assert.equal(cardPoints('H10a', 5), 10);
  assert.equal(cardPoints('S11a', 5), 11);
  assert.equal(cardPoints('S13a', 5), 13);
  assert.equal(cardPoints('S13a', 13), 20);
  assert.equal(cardPoints('C5b', 5), 20);
  assert.equal(cardPoints('X1', 5), 50);
});

test('books', () => {
  assert.ok(isBook(['H7a', 'H7b', 'S7a'], 3));
  assert.ok(isBook(['H7a', 'X1', 'S3a'], 3), 'wilds fill in');
  assert.ok(isBook(['X1', 'X2', 'S3a'], 3), 'all wild');
  assert.ok(!isBook(['H7a', 'S7a'], 3), 'too short');
  assert.ok(!isBook(['H7a', 'S7a', 'S8a'], 3));
});

test('runs', () => {
  assert.ok(isRun(['H7a', 'H9a', 'H8b'], 3), 'any order');
  assert.ok(isRun(['H7a', 'H9a', 'X1'], 3), 'wild in the gap');
  assert.ok(isRun(['D12a', 'D13a', 'X1'], 3), 'wild below when King is high');
  assert.ok(isRun(['H4a', 'H5a', 'H6a'], 5), 'wild rank in its own place');
  assert.ok(!isRun(['H7a', 'H8a', 'D9a'], 3), 'mixed suits');
  assert.ok(!isRun(['H7a', 'H7b', 'H8a'], 4), 'repeated rank');
  assert.ok(!isRun(['H7a', 'H10a', 'X1'], 3), 'gap too wide');
  assert.ok(!isRun(['H12a', 'H13a', 'H3a'], 5), 'no wrapping past King');
});

test('orderMeld puts wilds where they belong', () => {
  assert.deepEqual(orderMeld(['H9a', 'X1', 'H7a'], 3), ['H7a', 'X1', 'H9a']);
  assert.deepEqual(orderMeld(['H13a', 'X1', 'H12a'], 3), ['X1', 'H12a', 'H13a']);
  assert.deepEqual(orderMeld(['H4a', 'X1', 'H5a', 'H7a'], 5), ['H4a', 'H5a', 'X1', 'H7a']);
});

test('arrange picks the split that leaves the fewest points', () => {
  // The 7s book and the heart run compete for the 7 of hearts.
  const hand = ['H7a', 'S7a', 'D7a', 'H8a', 'H9a'];
  const best = arrange(hand, 5);
  assert.equal(best.points, 14);
  assert.deepEqual(best.melds, [['H7a', 'H8a', 'H9a']]);
  assert.equal(arrange(['H4a', 'S9a', 'X1'], 3).points, 63);
});

// Checks the fast solver against a plain exhaustive one on random hands.
test('arrange matches brute force', () => {
  const brute = (ids, round) => {
    if (!ids.length) return 0;
    const [first, ...rest] = ids;
    let least = cardPoints(first, round) + brute(rest, round);
    for (let mask = 1; mask < 1 << rest.length; mask++) {
      const meld = [first, ...rest.filter((_, i) => mask & (1 << i))];
      if (isMeld(meld, round)) {
        least = Math.min(least, brute(rest.filter((_, i) => !(mask & (1 << i))), round));
      }
    }
    return least;
  };
  for (let i = 0; i < 250; i++) {
    const deck = newDeck().sort(() => Math.random() - 0.5);
    const round = 3 + (i % 6);
    // Use a narrow slice of the deck so sets actually turn up.
    const hand = deck.filter((c) => parse(c).joker || parse(c).rank < 9).slice(0, round);
    const result = arrange(hand, round);
    assert.equal(result.points, brute(hand, round), hand.join(' '));
    assert.equal(handPoints(result.dead, round), result.points);
    assert.ok(result.melds.every((m) => isMeld(m, round)));
    assert.deepEqual([...result.melds.flat(), ...result.dead].sort(), [...hand].sort());
  }
});

test('bestDiscard goes out when it can, and otherwise holds on to wilds', () => {
  assert.equal(bestDiscard(['H7a', 'H8a', 'H9a', 'X1'], 3).points, 0);
  assert.equal(bestDiscard(['H7a', 'S9a', 'D11a', 'X1'], 4).card, 'X1');
  assert.equal(bestDiscard(['H7a', 'S9a', 'D11a', 'X1'], 4, { keepWilds: true }).card, 'D11a');
});

test('a full 14-card hand solves quickly', () => {
  const worst = ['X1', 'X2', 'X3', 'X4', 'X5', 'X6', 'H13a', 'S13a', 'H4a', 'S6a', 'D8a', 'C10a', 'T12a', 'H9a'];
  const start = performance.now();
  bestDiscard(worst, 13);
  assert.ok(performance.now() - start < 500);
});
