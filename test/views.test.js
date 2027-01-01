import test from 'node:test';
import assert from 'node:assert/strict';
import { act, createGame, join, setLayout, viewFor } from '../src/game.js';
import { EMOJIS } from '../public/emojis.js';
import { Hand } from '../public/hand.js';
import { settings } from '../public/settings.js';
import { lobbyView, resultsView, startedView, tableView, timeName } from '../public/views.js';

const everyone = new Set(['a', 'b', 'c']);
function game(names) {
  const state = createGame('TEST');
  names.forEach((name, i) => join(state, { id: 'abc'[i], token: `t-${i}`, name }));
  return state;
}
const table = (state, id) => {
  const view = viewFor(state, id, everyone);
  const hand = new Hand();
  hand.sync('', view.hand);
  return tableView(view, hand, { selected: new Set() });
};
const faces = (html) => [...html.matchAll(/data-face="(\w+)"/g)].map((m) => m[1]);

test('turn limits read naturally', () => {
  assert.deepEqual([15, 45, 60, 75, 120, 180].map(timeName), ['15 seconds', '45 seconds', '1 minute', '1 min 15 sec', '2 minutes', '3 minutes']);
});

test('only the host can change the turn limit, and everyone can see it', () => {
  const state = game(['Ann', 'Ben']);
  const lobby = (id) => lobbyView(viewFor(state, id, everyone));
  assert.ok(!lobby('a').includes('type="range"') && !lobby('b').includes('Time for each turn'), 'off');
  act(state, 'a', { type: 'setTimer', seconds: 75 }, { connected: everyone });
  assert.match(lobby('a'), /type="range"[^>]*value="75"/);
  assert.match(lobby('b'), /data-change="timerOn" checked disabled/);
  assert.ok(!lobby('b').includes('type="range"') && lobby('b').includes('1 min 15 sec'));
});

test('someone without a seat is never offered one, and nobody else’s name is shown', () => {
  const shut = startedView({ code: 'TEST', seats: [] });
  assert.ok(!shut.includes('data-do="rejoin"') && shut.includes('Already dealt'));
  const mine = startedView({ code: 'TEST', seats: [{ id: 'b', name: '<i>Ben</i>' }] });
  assert.equal(mine.match(/data-do="rejoin"/g).length, 1);
  assert.ok(mine.includes('Rejoin as &lt;i&gt;Ben&lt;/i&gt;'));
});

test('whoever went out stands out, and it says these are the last turns', () => {
  const state = game(['Ann', 'Ben', 'Cat']);
  act(state, 'a', { type: 'start' }, { connected: everyone });
  Object.assign(state, { turn: 'b', step: 'discard', hands: { a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'S6b', 'D6a', 'C13a'], c: ['T7a', 'T9a', 'C10a'] } });
  assert.ok(!table(state, 'a').includes('Last turns') && !table(state, 'a').includes('player out'));
  act(state, 'b', { type: 'discard', card: 'C13a', goOut: true, melds: [['H6a', 'S6b', 'D6a']] }, { connected: everyone });
  assert.match(table(state, 'a'), /class="player out[^>]*data-id="b"[\s\S]*?Ben[\s\S]*?Out!/);
  assert.ok(table(state, 'a').includes('Last turns') && table(state, 'b').includes('You went out!'));
});

test('watching shows a hand the way its player has it, and a computer’s in its best sets', () => {
  const state = game(['Ann', 'Ben', 'Cat']);
  act(state, 'a', { type: 'start' }, { connected: everyone });
  Object.assign(state, { round: 6, turn: 'b', step: 'discard', drawn: 'C13a', deck: ['S4a'], discard: ['S5b'] });
  state.hands = { a: ['H4a'], b: ['H7a', 'S7b', 'D7a', 'C9a', 'C10a', 'C11a', 'C13a'], c: ['T7a', 'T9a', 'C10b', 'T8a', 'D12a', 'D4a'] };
  act(state, 'b', { type: 'discard', card: 'C13a', goOut: true, melds: [['H7a', 'S7b', 'D7a'], ['C9a', 'C10a', 'C11a']] }, { connected: everyone });
  const watched = () => table(state, 'b').split('aria-label="Cat’s hand"')[1];
  assert.deepEqual(faces(watched()), ['D4a', 'T7a', 'T8a', 'T9a', 'C10b', 'D12a'], 'nothing heard yet: by number, without pointing out the run');
  assert.ok(!watched().includes('class="group'));

  setLayout(state, 'c', { groups: [['T7a', 'T9a'], ['T8a', 'D12a']], loose: ['D4a', 'C10b'], picked: ['D4a'] });
  assert.deepEqual(faces(watched()), ['T7a', 'T9a', 'T8a', 'D12a', 'D4a', 'C10b']);
  assert.equal(watched().match(/Not a set yet/g).length, 2);
  assert.match(watched(), /class="card[^"]* on"[^>]*data-face="D4a"/);
  setLayout(state, 'c', { groups: [['T7a', 'T8a', 'T9a']], loose: [] });
  assert.match(watched(), /class="group good"[\s\S]*>Run</);

  Object.assign(state, { layouts: {} });
  state.players[2].bot = true;
  assert.match(watched(), /class="group good"[\s\S]*>Run</);
});

test('every emoji is a single picture with words for anyone who can’t see it, in full rows of four', () => {
  for (const [emoji, says] of Object.entries(EMOJIS)) {
    assert.match(emoji, /^\p{Emoji_Presentation}$/u, 'one that is never drawn as plain text');
    assert.ok(says);
  }
  assert.equal(Object.keys(EMOJIS).length % 4, 0);
});

test('on every screen of a game you can send an emoji, and everyone has one place for theirs', () => {
  const state = game(['Ann', 'Ben', 'Cat']);
  const screens = { lobby: lobbyView(viewFor(state, 'a', everyone)) };
  act(state, 'a', { type: 'start' }, { connected: everyone });
  Object.assign(state, { turn: 'b', step: 'discard', hands: { a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'S6b', 'D6a', 'C13a'], c: ['T7a', 'T9a', 'C10a'] } });
  screens.table = table(state, 'a');
  act(state, 'b', { type: 'discard', card: 'C13a', goOut: true, melds: [['H6a', 'S6b', 'D6a']] }, { connected: everyone });
  screens.watching = table(state, 'b');
  settings.watch = false;
  screens.waiting = table(state, 'b');
  settings.watch = true;
  for (const [id, card] of [['c', 'C10a'], ['a', 'D11a']]) {
    act(state, id, { type: 'draw', from: 'deck' }, { connected: everyone });
    act(state, id, { type: 'discard', card, melds: [] }, { connected: everyone });
  }
  assert.equal(state.phase, 'roundEnd');
  screens.results = resultsView(viewFor(state, 'a', everyone));
  const open = resultsView(viewFor(state, 'a', everyone), true);
  assert.deepEqual([...open.matchAll(/data-do="emoji" data-value="([^"]+)"/g)].map((m) => m[1]), Object.keys(EMOJIS));
  settings.emojis = false;
  assert.ok(!table(state, 'a').includes('data-do="emojis"') && !resultsView(viewFor(state, 'a', everyone), true).includes('emoji'));
  settings.emojis = true;

  act(state, 'a', { type: 'remove', playerId: 'c' }, { connected: everyone });
  act(state, 'a', { type: 'nextRound' }, { connected: everyone });
  state.players[2].back = true; // and waiting for the next deal
  screens.back = table(state, 'c');
  for (const [name, html] of Object.entries(screens)) {
    assert.equal(html.match(/data-do="emojis"/g)?.length, 1, name);
    assert.deepEqual([...html.matchAll(/data-who="(\w+)"/g)].map((m) => m[1]).sort(), ['a', 'b', 'c'], name);
    assert.ok(!html.includes('data-do="emoji"'), `${name}: closed to begin with`);
  }
});
