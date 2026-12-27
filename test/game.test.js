import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseMove } from '../src/bot.js';
import {
  act, botToPlay, createGame, hostOf, join, present, rejoin, seatOf, setClock, setLayout, summaryFor, timeUp, viewFor, winners,
} from '../src/game.js';
import { bestDiscard, FIRST_ROUND, handPoints, LAST_ROUND, newDeck, ownDiscard, TIMER } from '../public/rules.js';

function room(names, options = {}) {
  const state = createGame('TEST');
  Object.assign(state.options, options);
  names.forEach((name) => join(state, { id: name, token: `t-${name}`, name }));
  const ctx = { connected: new Set(names) };
  return { state, ctx, play: (who, action) => act(state, who, action, ctx) };
}

/** Start a two-player game with hands we choose. a deals, so b goes first. */
function rigged(hands, { round = 3, deck = ['S4a', 'S5a', 'S6a', 'S8a'], top = 'C13a', options } = {}) {
  const r = room(['a', 'b'], options);
  r.play('a', { type: 'start' });
  Object.assign(r.state, { round, dealer: 'a', turn: 'b', hands, deck: [...deck], discard: [top] });
  return r;
}

const allCards = (s) => [...s.deck, ...s.discard, ...Object.values(s.hands).flat(),
  ...Object.values(s.laid).flatMap((l) => [...l.melds.flat(), ...l.dead])];

test('joining: names are unique, rooms hold seven, no joining mid-game', () => {
  const { state, play } = room(['1', '2', '3', '4', '5', '6']);
  assert.throws(() => join(state, { id: 'x', token: 't', name: ' 1 ' }), /already called/);
  assert.throws(() => join(state, { id: 'x', token: 't', name: '  ' }), /name/);
  join(state, { id: '7', token: 't', name: '7' });
  assert.throws(() => join(state, { id: '8', token: 't', name: '8' }), /full/);
  play('1', { type: 'start' });
  assert.throws(() => join(state, { id: '8', token: 't', name: '8' }), /already started/);
});

test('needs two players and the host to start', () => {
  const solo = room(['a']);
  assert.throws(() => solo.play('a', { type: 'start' }), /two players/);
  const { play } = room(['a', 'b']);
  assert.throws(() => play('b', { type: 'start' }), /host/);
});

test('first deal: three cards each, player left of the dealer starts', () => {
  const { state, play } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  assert.deepEqual(Object.values(state.hands).map((h) => h.length), [3, 3, 3]);
  assert.equal(state.discard.length, 1);
  assert.equal(state.deck.length, 116 - 10);
  const order = ['a', 'b', 'c'];
  assert.equal(state.turn, order[(order.indexOf(state.dealer) + 1) % 3]);
});

test('a turn is draw then discard, by the right player', () => {
  const { state, play } = rigged({ a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'S10a', 'D12a'] });
  assert.throws(() => play('a', { type: 'draw', from: 'deck' }), /your turn/);
  assert.throws(() => play('b', { type: 'discard', card: 'H6a' }), /Draw/);
  play('b', { type: 'draw', from: 'discard' });
  assert.ok(state.hands.b.includes('C13a'));
  assert.throws(() => play('b', { type: 'draw', from: 'deck' }), /already drawn/);
  assert.throws(() => play('b', { type: 'discard', card: 'H4a' }), /don’t have/);
  play('b', { type: 'discard', card: 'D12a' });
  assert.equal(state.discard.at(-1), 'D12a');
  assert.equal(state.turn, 'a');
});

test('going out needs every card but the discard in a set', () => {
  const { state, play } = rigged({ a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'H7a', 'D12a'] }, { deck: ['H8a'] });
  play('b', { type: 'draw', from: 'deck' });
  const before = structuredClone(state);
  assert.throws(() => play('b', { type: 'discard', card: 'D12a', goOut: true, melds: [] }), /Every card/);
  assert.throws(() => play('b', { type: 'discard', card: 'H8a', goOut: true, melds: [['H6a', 'H7a', 'D12a']] }), /book or a run/);
  assert.throws(() => play('b', { type: 'discard', card: 'D12a', goOut: true, melds: [['H6a', 'H7a', 'H9a']] }), /don’t have/);
  assert.throws(() => play('b', { type: 'discard', card: 'D12a', goOut: true, melds: [['H6a', 'H6a', 'H6a']] }), /don’t have/);
  assert.deepEqual(state, before, 'a refused move changes nothing');
  play('b', { type: 'discard', card: 'D12a', goOut: true, melds: [['H6a', 'H7a', 'H8a']] });
  assert.equal(state.outBy, 'b');
  assert.equal(state.phase, 'playing');
  assert.equal(state.turn, 'a');
});

test('everyone else gets exactly one last turn, then the round is scored', () => {
  const { state, play } = rigged(
    { a: ['H4a', 'S9a', 'X1'], b: ['H6a', 'H7a', 'H8b'] }, { deck: ['D3a', 'D12a'] });
  play('b', { type: 'draw', from: 'deck' });
  play('b', { type: 'discard', card: 'D12a', goOut: true, melds: [['H6a', 'H7a', 'H8b']] });
  play('a', { type: 'draw', from: 'deck' }); // the 3 of diamonds, wild this round
  play('a', { type: 'discard', card: 'S9a' }); // helper lays down 4 + 3 + joker as a book
  assert.equal(state.phase, 'roundEnd');
  assert.deepEqual(state.players.map((p) => p.total), [0, 0]);
  assert.deepEqual(state.players[1].rounds, [{ points: 0, out: true }]);
  play('a', { type: 'nextRound' });
  assert.equal(state.round, 4);
  assert.equal(state.dealer, 'b');
  assert.equal(state.turn, 'a');
  assert.equal(state.hands.a.length, 4);
});

test('with the helper off, only the sets you lay down count', () => {
  const { state, play } = rigged(
    { a: ['H4a', 'S9a', 'X1'], b: ['H6a', 'H7a', 'H8b'] },
    { deck: ['D3a', 'D12a'], options: { helper: false } });
  play('b', { type: 'draw', from: 'deck' });
  play('b', { type: 'discard', card: 'D12a', goOut: true, melds: [['H6a', 'H7a', 'H8b']] });
  play('a', { type: 'draw', from: 'deck' });
  play('a', { type: 'discard', card: 'S9a' });
  assert.equal(state.players[0].total, 4 + 20 + 50);
});

test('an empty deck is refilled from the discard pile, keeping its top card', () => {
  const { state, play } = rigged({ a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'S10a', 'D12a'] }, { deck: [] });
  state.discard = ['C5a', 'C6a', 'C7a'];
  play('b', { type: 'draw', from: 'deck' });
  assert.deepEqual(state.discard, ['C7a']);
  assert.equal(state.deck.length, 1);
});

test('views never contain another player’s hand or the deck', () => {
  const { state, play, ctx } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  play(state.turn, { type: 'draw', from: 'deck' });
  const watcher = ['a', 'b', 'c'].find((id) => id !== state.turn);
  const json = JSON.stringify(viewFor(state, watcher, ctx.connected));
  const hidden = [...state.deck, ...Object.entries(state.hands).filter(([id]) => id !== watcher).flatMap(([, h]) => h)];
  for (const card of hidden) assert.ok(!json.includes(`"${card}"`), `${card} leaked`);
  assert.ok(!json.includes('t-a'), 'tokens stay on the server');
});

test('only players who are done can watch, and only whoever is playing', () => {
  const { state, play, ctx } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  Object.assign(state, {
    dealer: 'a', turn: 'b', deck: ['S4a', 'S5a', 'S6a'], discard: ['C13a'],
    hands: { a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'S6b', 'D6a'], c: ['T7a', 'T9a', 'C10a'] },
  });
  const watch = (id) => viewFor(state, id, ctx.connected).watch;
  assert.deepEqual(['a', 'b', 'c'].map(watch), [null, null, null]);

  play('b', { type: 'draw', from: 'discard' });
  play('b', { type: 'discard', card: 'C13a', goOut: true, melds: [['H6a', 'S6b', 'D6a']] });
  assert.deepEqual(watch('b'), { id: 'c', hand: ['T7a', 'T9a', 'C10a'], drawn: null, layout: null });
  assert.equal(watch('a'), null, 'still to play');
  assert.equal(watch('c'), null, 'playing');
  play('c', { type: 'draw', from: 'deck' });
  assert.equal(watch('b').hand.length, 4);
  assert.equal(watch('b').drawn, viewFor(state, 'c', ctx.connected).drawn);
  const json = JSON.stringify(viewFor(state, 'b', ctx.connected));
  for (const card of [...state.hands.a, ...state.deck]) assert.ok(!json.includes(`"${card}"`), `${card} leaked`);

  play('c', { type: 'discard', card: 'C10a', melds: [] });
  assert.deepEqual([watch('b').id, watch('c').id, watch('a')], ['a', 'a', null]);
  play('a', { type: 'draw', from: 'deck' });
  play('a', { type: 'discard', card: 'D11a', melds: [] });
  assert.equal(state.phase, 'roundEnd');
  assert.deepEqual(['a', 'b', 'c'].map(watch), [null, null, null]);
});

test('host passes along while the host is away', () => {
  const { state } = room(['a', 'b', 'c']);
  assert.equal(hostOf(state, new Set(['a', 'b'])), 'a');
  assert.equal(hostOf(state, new Set(['b', 'c'])), 'b');
  delete state.joined; // a room saved before the order was ever shuffled
  assert.equal(hostOf(state, new Set(['b', 'c'])), 'b');
});

test('nobody can take someone else’s seat, whatever state it’s in', () => {
  const { state, play } = room(['a', 'b', 'c']);
  play('a', { type: 'addBot' });
  play('a', { type: 'start' });
  const strangers = ['new', 'b', 't-', '', null, undefined]; // player ids and names are no use either
  const noWayIn = (when) => {
    const before = structuredClone(state);
    for (const token of strangers) {
      assert.equal(seatOf(state, token), null, `${when}: ${token}`);
      assert.throws(() => rejoin(state, token), /don’t have a seat/, `${when}: ${token}`);
    }
    assert.deepEqual(state, before);
  };
  noWayIn('everyone here');
  act(state, 'a', { type: 'remove', playerId: 'b' }, { connected: new Set(['a']) });
  noWayIn('b removed');
  assert.equal(rejoin(state, 't-b').id, 'b', 'their own browser still gets them back');
  assert.equal(state.players[1].token, 't-b');
  play('b', { type: 'leave' });
  noWayIn('b left for good');
  assert.throws(() => rejoin(state, 't-b'), /don’t have a seat/);
});

test('removing a player mid-round keeps play and the deck intact', () => {
  const { state, play } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  const [first, second] = [state.turn, ['a', 'b', 'c'][(['a', 'b', 'c'].indexOf(state.turn) + 1) % 3]];
  play(first, { type: 'leave' });
  assert.equal(state.turn, second);
  assert.equal(state.step, 'draw');
  assert.deepEqual(allCards(state).sort(), newDeck().sort());
  play(second, { type: 'leave' });
  assert.equal(state.phase, 'gameOver');
});

test('the last waiting player leaving ends the round', () => {
  const { state, play } = rigged({ a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'H7a', 'H8b'] }, { deck: ['D12a'] });
  state.players.push({ id: 'c', token: 't', name: 'c', total: 0, rounds: [], gone: false });
  state.hands.c = ['D4a', 'D9a', 'T11a'];
  play('b', { type: 'draw', from: 'deck' });
  play('b', { type: 'discard', card: 'D12a', goOut: true, melds: [['H6a', 'H7a', 'H8b']] });
  assert.deepEqual(state.lastTurns, ['c', 'a']);
  play('a', { type: 'leave' });
  assert.equal(state.turn, 'c');
  play('b', { type: 'autoPlay', playerId: 'c' });
  assert.equal(state.phase, 'roundEnd');
});

test('ties share the win', () => {
  const { state } = room(['a', 'b', 'c']);
  [10, 5, 5].forEach((t, i) => (state.players[i].total = t));
  assert.deepEqual(winners(state), ['b', 'c']);
});

test('whole games play through with 2 to 7 players and no card goes missing', () => {
  for (let n = 2; n <= 7; n++) {
    const names = 'abcdefg'.slice(0, n).split('');
    const { state, play } = room(names, { helper: n % 2 === 0 });
    play('a', { type: 'start' });
    const deck = newDeck().sort().join();
    const dealers = [];
    let turns = 0;
    while (state.phase !== 'gameOver') {
      assert.ok(++turns < 5000, 'game never ends');
      assert.equal(allCards(state).sort().join(), deck);
      if (state.phase === 'roundEnd') {
        play('a', { type: 'nextRound' });
        continue;
      }
      if (state.players[0].rounds.length === dealers.length) dealers.push(state.dealer);
      const who = state.turn;
      // Take the discard only if it would be kept, or two players can swap one card forever.
      const top = state.discard.at(-1);
      const withTop = bestDiscard([...state.hands[who], top], state.round, { keepWilds: true });
      const useful = withTop.melds.flat().includes(top);
      play(who, { type: 'draw', from: useful ? 'discard' : 'deck' });
      const plan = bestDiscard(state.hands[who], state.round, { keepWilds: !state.outBy });
      play(who, { type: 'discard', card: plan.card, melds: state.outBy || plan.points === 0 ? plan.melds : [], goOut: !state.outBy && plan.points === 0 });
    }
    assert.equal(state.round, 13);
    assert.equal(dealers.length, 11);
    dealers.slice(1).forEach((d, i) => assert.equal(names.indexOf(d), (names.indexOf(dealers[i]) + 1) % n));
    for (const p of state.players) {
      assert.equal(p.rounds.length, 11);
      assert.equal(p.total, p.rounds.reduce((s, r) => s + r.points, 0));
    }
    play('a', { type: 'playAgain' });
    assert.equal(state.phase, 'lobby');
    assert.equal(state.players[0].total, 0);
  }
});

test('the host can fill seats with computer players', () => {
  const { state, play } = room(['Jester', 'b']);
  assert.throws(() => play('b', { type: 'addBot' }), /host/);
  play('b', { type: 'leave' });
  const a = 'Jester';
  for (let i = 0; i < 6; i++) play(a, { type: 'addBot' });
  assert.throws(() => play(a, { type: 'addBot' }), /full/);
  assert.equal(new Set(state.players.map((p) => p.name)).size, 7, 'names never clash');
  assert.equal(new Set(state.players.map((p) => p.id)).size, 7);
  play(a, { type: 'remove', playerId: 'bot2' });
  play(a, { type: 'addBot' });
  assert.equal(new Set(state.players.map((p) => p.id)).size, 7, 'ids are not reused while taken');
  play(a, { type: 'start' });
  assert.throws(() => play(a, { type: 'addBot' }), /already started/);
});

test('a bot is never the host', () => {
  const { state, play } = room(['a']);
  play('a', { type: 'addBot' });
  assert.equal(hostOf(state, new Set()), 'a');
  play('a', { type: 'leave' });
  assert.deepEqual(state.players, [], 'bots don’t keep an empty room');
});

test('the game ends when only bots are left', () => {
  const { state, play } = room(['a']);
  for (let i = 0; i < 3; i++) play('a', { type: 'addBot' });
  play('a', { type: 'start' });
  play('a', { type: 'leave' });
  assert.equal(state.phase, 'gameOver');
  assert.equal(botToPlay(state), null);
});

test('bots play whole games by the rules, from their own view only', () => {
  for (const [bots, helper] of [[1, true], [1, false], [3, false], [6, true]]) {
    const { state, play, ctx } = room(['a'], { helper });
    for (let i = 0; i < bots; i++) play('a', { type: 'addBot' });
    play('a', { type: 'start' });
    const deck = newDeck().sort().join();
    let turns = 0;
    while (state.phase !== 'gameOver') {
      assert.ok(++turns < 5000, 'game never ends');
      if (state.phase === 'roundEnd') {
        play('a', { type: 'nextRound' });
        continue;
      }
      assert.equal(botToPlay(state), state.turn === 'a' ? null : state.turn);
      const { turn } = state;
      play(turn, chooseMove(viewFor(state, turn, ctx.connected)));
      assert.equal(allCards(state).sort().join(), deck);
    }
    assert.equal(state.round, 13);
  }
});

/* ---------- Leaving and coming back ---------- */

const nobody = new Set();
/** The host, or whoever is standing in, removes a player. */
const kick = (state, id, random) => act(state, hostOf(state, nobody), { type: 'remove', playerId: id }, { connected: nobody, random });

test('someone who left gets the same cards back while the round is still going', () => {
  const { state, play } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  const [first, second, third] = [0, 1, 2].map((i) => ['a', 'b', 'c'][(['a', 'b', 'c'].indexOf(state.turn) + i) % 3]);
  const before = [...state.hands[first]];
  play(first, { type: 'draw', from: 'deck' });
  const { drawn } = state;
  kick(state, first);
  assert.equal(state.discard.at(-1), drawn, 'what they drew is discarded');
  assert.throws(() => play(first, { type: 'draw', from: 'deck' }), /not in this game/);
  assert.deepEqual([state.turn, state.step], [second, 'draw']);
  rejoin(state, `t-${first}`);
  assert.deepEqual(state.hands[first], before);
  assert.deepEqual([state.turn, state.players.some((p) => p.gone)], [second, false]);
  for (const id of [second, third]) {
    play(id, { type: 'draw', from: 'deck' });
    play(id, { type: 'discard', card: state.drawn });
  }
  assert.equal(state.turn, first, 'and their turn comes round again');
});

test('coming back after someone went out still gives a last turn', () => {
  const { state, play } = rigged({ a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'H7a', 'H8b'] }, { deck: ['D12a', 'S4a', 'S5a'] });
  state.players.push({ id: 'c', token: 't', name: 'c', total: 0, rounds: [], gone: false });
  state.hands.c = ['D4a', 'D9a', 'T11a'];
  kick(state, 'a');
  play('b', { type: 'draw', from: 'deck' });
  play('b', { type: 'discard', card: state.drawn, goOut: true, melds: [['H6a', 'H7a', 'H8b']] });
  assert.deepEqual(state.lastTurns, ['c']);
  rejoin(state, 't-a');
  play('a', { type: 'autoPlay', playerId: 'c' });
  assert.deepEqual([state.phase, state.turn], ['playing', 'a']);
  play('a', { type: 'autoPlay', playerId: 'a' });
  assert.equal(state.phase, 'roundEnd');
});

test('missing a round costs that round’s highest score, and you’re dealt in at the next', () => {
  const { state, play, ctx } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  kick(state, 'b');
  const finishRound = () => {
    for (let i = 0; i < 400 && state.phase === 'playing'; i++) play('a', { type: 'autoPlay', playerId: state.turn });
  };
  finishRound();
  play('a', { type: 'nextRound' });
  rejoin(state, 't-b');
  assert.ok(state.players[1].gone && present(state.players[1]), 'waits for the next deal');
  assert.deepEqual(viewFor(state, 'b', ctx.connected).hand, []);
  assert.equal(viewFor(state, 'b', ctx.connected).watch, null);
  assert.throws(() => play('b', { type: 'draw', from: 'deck' }), /isn’t your turn/);
  finishRound();
  play('a', { type: 'nextRound' });
  const [a, b, c] = state.players;
  assert.equal(b.gone, false);
  assert.equal(state.hands.b.length, state.round);
  for (const i of [0, 1]) {
    assert.equal(b.rounds[i].points, Math.max(a.rounds[i].points, c.rounds[i].points));
    assert.equal(b.rounds[i].missed, true);
  }
  assert.equal(b.total, b.rounds[0].points + b.rounds[1].points);
});

test('a game that runs out of players picks up exactly where it stopped', () => {
  const { state, play, ctx } = room(['a', 'b']);
  play('a', { type: 'start' });
  const { turn } = state;
  play(turn, { type: 'draw', from: 'deck' });
  const before = structuredClone(state);
  kick(state, turn);
  assert.equal(state.phase, 'gameOver');
  assert.equal(viewFor(state, 'a', ctx.connected).stopped, true);
  rejoin(state, `t-${turn}`);
  for (const key of ['phase', 'turn', 'step', 'drawn', 'hands', 'deck', 'discard']) assert.deepEqual(state[key], before[key], key);
  assert.equal(state.stopped, null);

  const solo = room(['me']);
  solo.play('me', { type: 'addBot' });
  solo.play('me', { type: 'start' });
  kick(solo.state, 'me');
  assert.equal(botToPlay(solo.state), null, 'bots wait');
  rejoin(solo.state, 't-me');
  assert.equal(solo.state.phase, 'playing');
});

test('a stopped game deals the round again if someone back has no cards for it', () => {
  const { state, play } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  kick(state, 'c');
  for (let i = 0; i < 400 && state.phase === 'playing'; i++) play('a', { type: 'autoPlay', playerId: state.turn });
  play('a', { type: 'nextRound' });
  kick(state, 'b');
  assert.ok(state.stopped);
  rejoin(state, 't-c');
  assert.deepEqual([state.phase, state.round, state.stopped], ['playing', FIRST_ROUND + 1, null]);
  assert.deepEqual([state.hands.a.length, state.hands.c.length, state.hands.b], [state.round, state.round, undefined]);
});

test('playing again keeps whoever is here, including someone waiting to be dealt in', () => {
  const { state, play } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  kick(state, 'b');
  kick(state, 'c');
  assert.ok(state.stopped);
  const finished = structuredClone(state);
  play('a', { type: 'playAgain' });
  assert.deepEqual([state.phase, state.stopped, state.players.map((p) => p.id)], ['lobby', null, ['a']]);

  Object.assign(finished, { stopped: null, round: LAST_ROUND });
  rejoin(finished, 't-c');
  assert.equal(finished.phase, 'gameOver', 'coming back doesn’t reopen a finished game');
  act(finished, 'a', { type: 'playAgain' }, { connected: new Set(['a', 'c']) });
  assert.deepEqual(finished.players.map((p) => [p.id, p.gone, p.back, p.total]).sort(), [['a', false, false, 0], ['c', false, false, 0]]);
});

/** Who follows whom, starting from a. */
const circle = (ids) => [...ids.slice(ids.indexOf('a')), ...ids.slice(0, ids.indexOf('a'))].join('');
const orderOf = ({ players }) => circle(players.map((p) => p.id));

/** On to the next game, ready for the host to start it. */
function finish({ state, play }) {
  state.phase = 'gameOver';
  play('a', { type: 'playAgain' });
}

test('playing again shuffles the order of play, and the host stays the host', () => {
  for (let n = 3; n <= 7; n++) {
    const names = 'abcdefg'.slice(0, n).split('');
    const r = room(names);
    const { state, ctx, play } = r;
    play('a', { type: 'start' });
    assert.equal(orderOf(state), names.join(''), 'the first game goes in the order they joined');
    const seen = new Set();
    for (let game = 0; game < 60; game++) {
      const before = orderOf(state);
      seen.add(before);
      const turns = names.map(() => {
        const { turn } = state;
        play('a', { type: 'autoPlay', playerId: turn });
        return turn;
      });
      assert.equal(circle(turns), before);
      state.phase = 'roundEnd';
      play('a', { type: 'nextRound' });
      assert.equal(orderOf(state), before, 'it stays the same all through a game');

      finish(r);
      // Every other time, the shuffle itself leaves everyone where they were.
      act(state, 'a', { type: 'start' }, { ...ctx, random: game % 2 ? Math.random : () => 0.999 });
      assert.notEqual(orderOf(state), before);
      assert.deepEqual(state.players.map((p) => p.id).sort(), names);
      assert.deepEqual([hostOf(state, ctx.connected), hostOf(state, new Set(names.slice(1)))], ['a', 'b']);
    }
    assert.ok(seen.size >= Math.min(n * 2 - 4, 6), `only ${seen.size} orders with ${n} players`);
  }
});

test('the order still changes when people come and go between games', () => {
  for (let i = 0; i < 100; i++) {
    const r = room(['a', 'b', 'c', 'd']);
    const { state, play } = r;
    play('a', { type: 'start' });
    finish(r);
    play('b', { type: 'leave' });
    play('a', { type: 'start' });
    assert.equal(orderOf(state), 'adc', 'three are left, so there is only one other way round');

    finish(r);
    join(state, { id: 'x', token: 't-x', name: 'x' });
    const lobby = orderOf(state);
    play('a', { type: 'start' });
    assert.notEqual(orderOf(state), lobby);
    assert.equal([...orderOf(state)].sort().join(''), 'acdx');
    const line = ['a', 'c', 'd', 'x']; // whoever joined last is the last to run the room
    line.forEach((id, j) => assert.equal(hostOf(state, new Set(line.slice(j))), id));
  }
});

test('with two players, whoever went second goes first in the next game', () => {
  const { state, play } = room(['a', 'b']);
  let first = null;
  for (let game = 0; game < 10; game++) {
    play('a', { type: 'start' });
    assert.notEqual(state.turn, first);
    first = state.turn;
    while (state.round < LAST_ROUND) {
      state.phase = 'roundEnd';
      play('a', { type: 'nextRound' });
    }
    state.phase = 'gameOver';
    play('a', { type: 'playAgain' });
  }
});

test('the games list only gives details to people who have played in the game', () => {
  const { state, play } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  kick(state, 'c');
  assert.deepEqual(summaryFor(state, 'a stranger'), { code: 'TEST', phase: 'playing', you: null });
  const mine = summaryFor(state, 't-a');
  assert.deepEqual([mine.you, mine.left, mine.others, mine.round], ['a', false, ['b'], 3]);
  assert.equal(mine.myTurn, state.turn === 'a');
  assert.equal(mine.turn, state.turn);
  assert.equal(summaryFor(state, 't-c').left, true);
});

test('players dropping in and out at random never break a game', () => {
  for (let g = 0; g < 24; g++) {
    let seed = 7 + g;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const names = ['a', 'b', 'c', 'd', 'e'].slice(0, 2 + (g % 4));
    const { state, ctx } = room(names, { helper: g % 2 === 0, timer: g % 3 ? 30 : 0 });
    let [lastTurn, lastCount] = [null, 0];
    act(state, 'a', { type: 'start' }, { ...ctx, random });
    for (let i = 0; i < 6000 && (state.phase !== 'gameOver' || state.stopped); i++) {
      const away = state.players.filter((p) => !present(p) && !p.quit);
      const here = state.players.filter(present);
      if (here.length && random() < 0.03) {
        const { id } = here[Math.floor(random() * here.length)];
        const quits = here.length > 3 && random() < 0.3;
        if (quits) act(state, id, { type: 'leave' }, { ...ctx, random });
        else if (hostOf(state, nobody)) kick(state, id, random);
      } else if (away.length && (state.stopped || random() < 0.06)) {
        const { id } = away[Math.floor(random() * away.length)];
        rejoin(state, `t-${id}`, random);
      } else if (state.phase === 'roundEnd') act(state, hostOf(state, ctx.connected), { type: 'nextRound' }, { ...ctx, random });
      else if (state.phase === 'playing') {
        const cards = [...state.hands[state.turn]].sort(() => random() - 0.5);
        if (random() < 0.3) setLayout(state, state.turn, { groups: [cards.slice(0, 3), cards.slice(3, 7)], loose: cards.slice(7), picked: cards.slice(0, 1) });
        if (random() < 0.15) timeUp(state, random);
        else act(state, state.turn, chooseMove(viewFor(state, state.turn, ctx.connected)), { ...ctx, random });
      }

      assert.deepEqual(allCards(state).sort(), newDeck().sort(), 'every card is somewhere');
      setClock(state, ctx.connected, 1000 * i);
      assert.equal(!!state.clock, state.phase === 'playing' && !!state.options.timer);
      if (state.phase !== 'playing') continue;
      if (state.turn !== lastTurn) assert.ok(state.turnCount > lastCount, 'a new turn gets a new number');
      [lastTurn, lastCount] = [state.turn, state.turnCount];
      const turn = state.players.find((p) => p.id === state.turn);
      assert.ok(turn && !turn.gone && !state.laid[turn.id], 'it is always the turn of someone who can play');
      assert.equal(state.hands[turn.id].length, state.round + (state.step === 'discard' ? 1 : 0));
      for (const p of state.players) if (!p.gone && !state.laid[p.id] && p !== turn) assert.equal(state.hands[p.id].length, state.round);
    }
    assert.equal(state.phase, 'gameOver');
    assert.equal(state.round, LAST_ROUND);
    for (const p of state.players) {
      assert.equal(p.rounds.length, 11);
      if (!p.gone) assert.equal(p.total, p.rounds.reduce((sum, r) => sum + r.points, 0), 'totals add up');
    }
  }
});

test('leaving is for good', () => {
  const { state, play, ctx } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  play('b', { type: 'leave' });
  assert.throws(() => rejoin(state, 't-b'), /don’t have a seat/);
  assert.equal(summaryFor(state, 't-b').you, null, 'and off their list');
  assert.deepEqual(state.hands.b, [], 'their cards go back into play');
  assert.deepEqual(allCards(state).sort(), newDeck().sort());
  play('c', { type: 'leave' });
  assert.deepEqual([state.phase, viewFor(state, 'a', ctx.connected).stopped], ['gameOver', false], 'nobody can come back, so it’s over');

  const other = room(['a', 'b', 'c']);
  other.play('a', { type: 'start' });
  kick(other.state, 'c');
  other.play('b', { type: 'leave' });
  assert.ok(other.state.stopped, 'c could still come back');
  other.play('a', { type: 'leave' });
  assert.equal(other.state.stopped, null, 'now there would be too few even with c');
});

test('people waiting for cards count: the game goes on with them instead of stopping', () => {
  const start = () => {
    const r = room(['a', 'b', 'c']);
    r.play('a', { type: 'start' });
    kick(r.state, 'c');
    for (let i = 0; i < 400 && r.state.phase === 'playing'; i++) r.play('a', { type: 'autoPlay', playerId: r.state.turn });
    return r;
  };
  // c is waiting to be dealt in when b leaves in the middle of a round.
  const mid = start();
  mid.play('a', { type: 'nextRound' });
  rejoin(mid.state, 't-c');
  mid.play('b', { type: 'leave' });
  assert.deepEqual([mid.state.phase, mid.state.stopped, mid.state.round], ['playing', null, FIRST_ROUND + 1], 'the round is dealt again');
  assert.deepEqual(['a', 'b', 'c'].map((id) => mid.state.hands[id]?.length), [4, undefined, 4]);
  assert.deepEqual(mid.state.players.map((p) => p.rounds.length), [1, 1, 1]);

  // The same, but a has already gone out: that round is scored, not thrown away.
  const out = start();
  out.play('a', { type: 'nextRound' });
  rejoin(out.state, 't-c');
  Object.assign(out.state, { turn: 'a', deck: ['S13a', 'S12a'], hands: { a: ['H6a', 'S6b', 'D6a', 'C6a'], b: ['T7a', 'T9a', 'C10a', 'S3a'] } });
  out.play('a', { type: 'draw', from: 'deck' });
  out.play('a', { type: 'discard', card: 'S12a', goOut: true, melds: [['H6a', 'S6b', 'D6a', 'C6a']] });
  out.play('b', { type: 'leave' });
  assert.equal(out.state.phase, 'roundEnd');
  assert.deepEqual(out.state.players[0].rounds[1], { points: 0, out: true });
  out.play('a', { type: 'nextRound' });
  assert.deepEqual(['a', 'b', 'c'].map((id) => out.state.hands[id]?.length), [5, undefined, 5]);
});

test('a round that has been scored is never dealt again', () => {
  const { state, play } = room(['a', 'b', 'c', 'd']);
  play('a', { type: 'start' });
  const finish = () => {
    for (let i = 0; i < 400 && state.phase === 'playing'; i++) play(hostOf(state, nobody), { type: 'autoPlay', playerId: state.turn });
  };
  kick(state, 'a');
  kick(state, 'b');
  finish();
  play('c', { type: 'nextRound' });
  rejoin(state, 't-a');
  rejoin(state, 't-b');
  finish(); // a and b wait while c and d play
  assert.equal(state.phase, 'roundEnd');
  kick(state, 'c');
  kick(state, 'd');
  assert.deepEqual([state.phase, state.round, state.stopped], ['roundEnd', FIRST_ROUND + 1, null], 'a and b are still here');
  assert.equal(hostOf(state, new Set(['b'])), 'b', 'and one of them can deal');
  play('a', { type: 'nextRound' });
  assert.deepEqual([state.phase, state.round], ['playing', FIRST_ROUND + 2]);
  assert.deepEqual(state.players.map((p) => p.rounds.length), [2, 2, 2, 2]);
  assert.ok(['a', 'b'].includes(state.dealer));
  assert.deepEqual([state.hands.a.length, state.hands.b.length], [state.round, state.round]);
});

/* ---------- Showing how a hand is arranged ---------- */

test('watchers see how the player has arranged their cards, and nobody else does', () => {
  const { state, play, ctx } = room(['a', 'b', 'c']);
  play('a', { type: 'start' });
  Object.assign(state, {
    dealer: 'a', turn: 'b', deck: ['S4a', 'S5a', 'S6a'], discard: ['C13a'],
    hands: { a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'S6b', 'D6a'], c: ['T7a', 'T9a', 'C10a'] },
  });
  const seen = (id) => viewFor(state, id, ctx.connected).watch?.layout;
  assert.equal(setLayout(state, 'c', { groups: [['T9a', 'T7a']], loose: ['C10a'], picked: ['C10a'] }), true);
  assert.equal(setLayout(state, 'c', { groups: [['T9a', 'T7a']], loose: ['C10a'], picked: ['C10a'] }), false, 'no change');
  assert.ok(!['a', 'b', 'c'].some((id) => JSON.stringify(viewFor(state, id, ctx.connected)).includes('picked')), 'nobody is done yet');

  play('b', { type: 'draw', from: 'discard' });
  play('b', { type: 'discard', card: 'C13a', goOut: true, melds: [['H6a', 'S6b', 'D6a']] });
  assert.deepEqual(seen('b'), { groups: [['T9a', 'T7a']], loose: ['C10a'], picked: ['C10a'] });
  setLayout(state, 'a', { groups: [['H4a', 'S9a']], loose: [], picked: [] });
  assert.deepEqual(seen('b').groups, [['T9a', 'T7a']], 'only the player whose turn it is');
  for (const id of ['a', 'c']) assert.equal(viewFor(state, id, ctx.connected).watch, null, `${id} is still playing`);
  assert.ok(!JSON.stringify(viewFor(state, 'a', ctx.connected)).includes('T7a'));

  play('c', { type: 'draw', from: 'deck' });
  play('c', { type: 'discard', card: state.drawn, melds: [] });
  assert.deepEqual([seen('b').groups, seen('b').loose], [[['H4a', 'S9a']], ['D11a']], 'cards they left out are filled in');
  assert.equal(setLayout(state, 'c', { groups: [], loose: [], picked: [] }), false, 'nothing to arrange once you’ve laid down');
  play('a', { type: 'autoPlay', playerId: 'a' });
  play('a', { type: 'nextRound' });
  assert.deepEqual(state.layouts, {}, 'a new deal starts afresh');
});

test('a layout can only hold the player’s own cards, once each', () => {
  const { state } = rigged({ a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'S10a', 'D12a'] });
  const before = structuredClone(state.hands);
  setLayout(state, 'b', { groups: [['H6a', 'H6a', 'H4a'], ['nope', 7, null], 'S10a', []], loose: ['H6a', 'S10a', 'S4a'], picked: ['D12a', 'D11a', {}] });
  assert.deepEqual(state.layouts.b, { groups: [['H6a']], loose: ['S10a', 'D12a'], picked: ['D12a'] });
  for (const junk of [{}, { groups: 5, loose: 'H6a', picked: {} }, { groups: null }]) {
    setLayout(state, 'b', junk);
    assert.deepEqual(state.layouts.b, { groups: [], loose: ['H6a', 'S10a', 'D12a'], picked: [] });
  }
  assert.equal(setLayout(state, 'nobody', { groups: [] }), false);
  assert.deepEqual(state.hands, before);
});

test('running out of time with an out-of-date layout never lays down a card that has gone', () => {
  const { state } = rigged({ a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'H7a', 'H8a'] }, { options: { helper: false }, deck: ['C5a', 'C9a', 'S12a', 'S13a'] });
  setLayout(state, 'b', { groups: [['H6a', 'H7a', 'H8a']], loose: [], picked: [] });
  state.hands.b = ['H6a', 'H7a', 'D12a']; // the eight has been discarded since
  timeUp(state);
  assert.deepEqual([state.outBy, state.turn, [...state.hands.b].sort()], [null, 'a', ['H6a', 'H7a', 'S13a'].filter((c) => c !== state.discard.at(-1)).concat(state.discard.at(-1) === 'S13a' ? ['D12a'] : []).sort()]);
});

/* ---------- Turn timer ---------- */

test('the host sets the turn timer before the game, within limits', () => {
  const { state, play } = room(['a', 'b']);
  assert.equal(state.options.timer, 0, 'off unless asked for');
  assert.throws(() => play('b', { type: 'setTimer', seconds: 60 }), /host/);
  for (const seconds of [TIMER.min - 1, TIMER.max + 1, -60, 30.5, '60', null, undefined, NaN, Infinity]) {
    assert.throws(() => play('a', { type: 'setTimer', seconds }), /can’t be set/, String(seconds));
  }
  for (const seconds of [TIMER.min, TIMER.usual, TIMER.max, 0]) {
    play('a', { type: 'setTimer', seconds });
    assert.equal(state.options.timer, seconds);
  }
  assert.equal((TIMER.max - TIMER.min) % TIMER.step, 0);
  assert.equal((TIMER.usual - TIMER.min) % TIMER.step, 0);
  play('a', { type: 'start' });
  assert.throws(() => play('a', { type: 'setTimer', seconds: 60 }), /before the game starts/);
});

test('every person’s turn gets one full clock, and bots get none', () => {
  const { state, play, ctx } = room(['a', 'b'], { timer: 30 });
  play('a', { type: 'addBot' });
  assert.equal(setClock(state, ctx.connected, 0), false, 'not in the lobby');
  play('a', { type: 'start' });
  Object.assign(state, {
    dealer: 'bot1', turn: 'a', deck: ['S8a', 'T10b', 'S6a'], discard: ['C13a'],
    hands: { a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'S10a', 'D12a'], bot1: ['T7a', 'C9a', 'H13a'] },
  });
  const clock = (now) => viewFor(state, 'a', ctx.connected, now).clock;
  assert.equal(setClock(state, ctx.connected, 5000), true);
  const { ends } = state.clock;
  assert.ok(ends > 5000 + 33_000, 'extra time while the cards are dealt');
  assert.deepEqual(clock(5000), { left: 34_000, total: 30_000 });

  play('a', { type: 'draw', from: 'deck' });
  assert.equal(setClock(state, ctx.connected, 12_000), false, 'drawing doesn’t restart it');
  assert.equal(state.clock.ends, ends);
  assert.ok(clock(ends - 1).left === 0 && clock(ends + 9000).left === 0, 'reads zero before the turn is taken away');
  assert.ok(clock(ends - 11_000).left === 10_000);

  play('a', { type: 'discard', card: state.drawn });
  setClock(state, ctx.connected, 20_000);
  assert.deepEqual([state.turn, clock(20_000).left], ['b', 30_000], 'the next player gets a full clock');
  play('b', { type: 'draw', from: 'deck' });
  play('b', { type: 'discard', card: state.drawn });
  assert.equal(state.turn, 'bot1');
  assert.equal(setClock(state, ctx.connected, 25_000), true);
  assert.equal(clock(25_000), null);
});

test('the clock stops while nobody is there, and starts afresh when someone is', () => {
  const { state, play } = room(['a', 'b'], { timer: 15 });
  play('a', { type: 'start' });
  setClock(state, new Set(['a']), 0);
  const first = state.clock.ends;
  assert.equal(setClock(state, new Set(['b']), 9000), false, 'one person is enough, whoever’s turn it is');
  assert.equal(setClock(state, new Set(), 10_000), true);
  assert.equal(state.clock, null);
  assert.equal(setClock(state, new Set(['b']), 500_000), true);
  assert.equal(state.clock.ends - 500_000, first, 'a full clock again');

  kick(state, 'b');
  assert.ok(state.stopped);
  setClock(state, new Set(['a']), 600_000);
  assert.equal(state.clock, null, 'none while the game is paused');
  rejoin(state, 't-b');
  setClock(state, new Set(['a', 'b']), 700_000);
  assert.ok(state.clock.ends >= 700_000 + 15_000, 'and a full one when it goes on');
});

test('without a timer nothing is ever timed, including in games saved before there was one', () => {
  const { state, play, ctx } = room(['a', 'b']);
  play('a', { type: 'start' });
  for (const key of ['turnCount', 'clock', 'layouts']) delete state[key];
  state.options = { helper: true };
  const old = JSON.parse(JSON.stringify(state));
  for (let i = 0; i < 3000 && old.phase !== 'gameOver'; i++) {
    assert.equal(setClock(old, ctx.connected, i * 1e9), false);
    assert.equal(viewFor(old, 'a', ctx.connected).clock, null);
    if (old.phase === 'roundEnd') act(old, 'a', { type: 'nextRound' }, ctx);
    else {
      setLayout(old, old.turn, { groups: [], loose: [], picked: [] });
      act(old, old.turn, chooseMove(viewFor(old, old.turn, ctx.connected)), ctx);
    }
  }
  assert.deepEqual([old.phase, old.round], ['gameOver', LAST_ROUND]);
});

test('out of time with the helper: the best play is made for you', () => {
  const { state } = rigged({ a: ['H4a', 'S9a', 'D11a'], b: ['H6a', 'H7a', 'D12a'] }, { deck: ['H8a'] });
  timeUp(state);
  assert.deepEqual([state.outBy, state.discard.at(-1), state.turn], ['b', 'D12a', 'a'], 'draws and goes out');
  assert.deepEqual(state.log.find((e) => e.what === 'auto'), { n: state.log.find((e) => e.what === 'auto').n, what: 'auto', who: 'b', late: true });
  timeUp(state);
  assert.equal(state.phase, 'roundEnd');
});

test('out of time without the helper: only the sets you made yourself count', () => {
  const hands = () => ({ a: ['H4a', 'S4b', 'X1'], b: ['H6a', 'H7a', 'D12a'] });
  const unaware = rigged(hands(), { deck: ['S5a', 'H8a'], options: { helper: false } });
  timeUp(unaware.state);
  assert.equal(unaware.state.outBy, null, 'a run nobody noticed isn’t pointed out');
  assert.equal(unaware.state.discard.at(-1), 'D12a', 'the highest card goes');

  const ready = rigged(hands(), { deck: ['S5a', 'H8a'], options: { helper: false } });
  ready.play('b', { type: 'draw', from: 'deck' });
  setLayout(ready.state, 'b', { groups: [['H6a', 'H7a', 'H8a']], loose: ['D12a'], picked: [] });
  timeUp(ready.state);
  assert.deepEqual([ready.state.outBy, ready.state.discard.at(-1)], ['b', 'D12a'], 'one they made is used');
  // Last turn: a holds a book of 4s with a joker, but never grouped it.
  timeUp(ready.state);
  assert.equal(ready.state.phase, 'roundEnd');
  assert.equal(ready.state.discard.at(-1), 'X1', 'nothing to save it for');
  assert.equal(ready.state.players[0].total, 4 + 4 + 5);
});

test('playing from your own sets never breaks a hand, and matches the best when the sets are the best', () => {
  let seed = 11;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let i = 0; i < 400; i++) {
    const round = FIRST_ROUND + (i % 9);
    const hand = newDeck().sort(() => random() - 0.5).slice(0, round + 1);
    for (const keepWilds of [true, false]) {
      const best = bestDiscard(hand, round, { keepWilds });
      const own = ownDiscard(hand, best.melds, round, { keepWilds });
      assert.equal(own.points, best.points);
      const loose = ownDiscard(hand, [hand.slice(0, 2), hand.slice(2, 5)], round, { keepWilds });
      for (const { card, melds, dead, points } of [own, loose]) {
        assert.deepEqual([card, ...melds.flat(), ...dead].sort(), [...hand].sort());
        assert.equal(points, handPoints(dead, round));
      }
      assert.ok(loose.points >= best.points);
    }
  }
});
