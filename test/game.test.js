import test from 'node:test';
import assert from 'node:assert/strict';
import { chooseMove } from '../src/bot.js';
import { act, botToPlay, claim, claimable, createGame, hostOf, join, present, summaryFor, viewFor, winners } from '../src/game.js';
import { bestDiscard, FIRST_ROUND, LAST_ROUND, newDeck } from '../public/rules.js';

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
  assert.deepEqual(watch('b'), { id: 'c', hand: ['T7a', 'T9a', 'C10a'], drawn: null });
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
});

test('an absent player’s seat can be reclaimed, a connected one can’t', () => {
  const { state, play } = room(['a', 'b']);
  play('a', { type: 'start' });
  assert.throws(() => claim(state, 'b', 'new', new Set(['a', 'b'])), /already connected/);
  claim(state, 'b', 'new', new Set(['a']));
  assert.equal(state.players[1].token, 'new');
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

test('a bot is never the host, and its seat can’t be claimed', () => {
  const { state, play } = room(['a']);
  play('a', { type: 'addBot' });
  assert.equal(hostOf(state, new Set()), 'a');
  assert.throws(() => claim(state, 'bot1', 'new', new Set()), /gone/);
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
const kick = (state, id) => act(state, hostOf(state, nobody), { type: 'remove', playerId: id }, { connected: nobody });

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
  claim(state, first, 'new-phone', nobody);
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
  claim(state, 'a', 't-a', nobody);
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
  claim(state, 'b', 't-b', nobody);
  assert.ok(state.players[1].gone && present(state.players[1]), 'waits for the next deal');
  assert.deepEqual(viewFor(state, 'b', ctx.connected).hand, []);
  assert.equal(viewFor(state, 'b', ctx.connected).watch, null);
  assert.throws(() => play('b', { type: 'draw', from: 'deck' }), /not in this game/);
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
  claim(state, turn, `t-${turn}`, nobody);
  for (const key of ['phase', 'turn', 'step', 'drawn', 'hands', 'deck', 'discard']) assert.deepEqual(state[key], before[key], key);
  assert.equal(state.stopped, null);

  const solo = room(['me']);
  solo.play('me', { type: 'addBot' });
  solo.play('me', { type: 'start' });
  kick(solo.state, 'me');
  assert.equal(botToPlay(solo.state), null, 'bots wait');
  claim(solo.state, 'me', 't-me', nobody);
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
  claim(state, 'c', 't-c', nobody);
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
  claim(finished, 'c', 't-c', nobody);
  assert.equal(finished.phase, 'gameOver', 'coming back doesn’t reopen a finished game');
  act(finished, 'a', { type: 'playAgain' }, { connected: new Set(['a', 'c']) });
  assert.deepEqual(finished.players.map((p) => [p.id, p.gone, p.back, p.total]), [['a', false, false, 0], ['c', false, false, 0]]);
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
  let seed = 7;
  const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
  for (let g = 0; g < 12; g++) {
    const names = ['a', 'b', 'c', 'd', 'e'].slice(0, 2 + (g % 4));
    const { state, ctx } = room(names, { helper: g % 2 === 0 });
    act(state, 'a', { type: 'start' }, { ...ctx, random });
    for (let i = 0; i < 6000 && (state.phase !== 'gameOver' || state.stopped); i++) {
      const away = state.players.filter((p) => !present(p) && !p.quit);
      const here = state.players.filter(present);
      if (here.length && random() < 0.03) {
        const { id } = here[Math.floor(random() * here.length)];
        const quits = here.length > 3 && random() < 0.3;
        if (quits) act(state, id, { type: 'leave' }, { ...ctx, random });
        else if (hostOf(state, nobody)) kick(state, id);
      }
      else if (away.length && (state.stopped || random() < 0.06)) {
        const { id } = away[Math.floor(random() * away.length)];
        claim(state, id, `t-${id}`, nobody, random);
      } else if (state.phase === 'roundEnd') act(state, hostOf(state, ctx.connected), { type: 'nextRound' }, { ...ctx, random });
      else if (state.phase === 'playing') act(state, state.turn, chooseMove(viewFor(state, state.turn, ctx.connected)), { ...ctx, random });

      assert.deepEqual(allCards(state).sort(), newDeck().sort(), 'every card is somewhere');
      if (state.phase !== 'playing') continue;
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
  assert.throws(() => claim(state, 'b', 't-b', nobody), /gone/);
  assert.equal(claimable(state.players[1], nobody), false);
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
