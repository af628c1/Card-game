// The game itself: plain functions over one JSON-serialisable state object.
// Nothing here knows about networking. The server calls these and saves the state.

import {
  FIRST_ROUND, LAST_ROUND, MAX_PLAYERS, MIN_PLAYERS, TIMER,
  arrange, bestDiscard, handPoints, isMeld, newDeck, orderMeld, ownDiscard,
} from '../public/rules.js';

/** A move that isn't allowed. The message is shown to the player. */
export class GameError extends Error {}

// One per seat, so there are enough even when people have picked some of the same names.
const BOT_NAMES = ['Duchess', 'Jester', 'Baron', 'Minstrel', 'Countess', 'Squire', 'Falconer'];

const GRACE = 1000; // ms after a clock reads 0:00 before the turn is taken away, for slow connections
const DEALING = 4000; // ms more for the first turn, while the cards are still being dealt

const check = (ok, message) => {
  if (!ok) throw new GameError(message);
};

export function createGame(code) {
  return {
    code,
    phase: 'lobby', // lobby | playing | roundEnd | gameOver
    options: { helper: true, timer: 0 }, // timer: seconds for each turn, or 0 for no limit
    game: 0,
    players: [], // in the order they play
    joined: [], // ids in the order they joined, as of the last time the players were shuffled
    round: 0,
    dealer: null,
    turn: null,
    step: null, // draw | discard
    turnCount: 0, // turns begun in this room, to tell one from the next
    clock: null, // { turn, ends }: when the turn with that number runs out of time
    outBy: null,
    lastTurns: [], // who still gets a final turn after someone goes out
    deck: [],
    discard: [],
    hands: {},
    drawn: null,
    layouts: {}, // player id -> { groups, loose, picked }: how they have their cards arranged
    laid: {}, // player id -> { melds, dead, points }
    log: [],
    logSeq: 0,
    stopped: null, // { phase, turn, step } to pick up from, if too few players were left to go on
  };
}

const find = (state, id) => state.players.find((p) => p.id === id);
const active = (state) => state.players.filter((p) => !p.gone);
/** In the game, or back and waiting for the next deal. */
export const present = (p) => !p.gone || !!p.back;
const people = (state) => active(state).filter((p) => !p.bot);

/** Players in the order they joined. Anyone who came after the last shuffle is still at the end. */
function byJoining({ players, joined = [] }) {
  const early = joined.map((id) => players.find((p) => p.id === id)).filter(Boolean);
  return [...early, ...players.filter((p) => !early.includes(p))];
}

/** The first person to join runs the room, or the next one along while they're away. */
export function hostOf(state, connected) {
  const line = byJoining(state).filter((p) => !p.bot);
  const players = [...line.filter((p) => !p.gone), ...line.filter((p) => p.back)];
  return (players.find((p) => connected.has(p.id)) ?? players[0])?.id ?? null;
}

function cleanName(state, name, exceptId) {
  const clean = String(name ?? '').replace(/\s+/g, ' ').trim().slice(0, 14);
  check(clean, 'Enter your name first.');
  const taken = active(state).some((p) => p.id !== exceptId && p.name.toLowerCase() === clean.toLowerCase());
  check(!taken, `Someone here is already called ${clean}. Try another name.`);
  return clean;
}

export function join(state, { id, token, name }) {
  check(state.phase === 'lobby', 'That game has already started.');
  check(state.players.length < MAX_PLAYERS, `This room is full (${MAX_PLAYERS} players).`);
  state.players.push({ id, token, name: cleanName(state, name), total: 0, rounds: [], gone: false });
}

function addBot(state) {
  const taken = active(state).map((p) => p.name.toLowerCase());
  const name = BOT_NAMES.find((n) => !taken.includes(n.toLowerCase()));
  let n = 1;
  while (find(state, `bot${n}`)) n++;
  join(state, { id: `bot${n}`, token: null, name });
  state.players.at(-1).bot = true;
}

/** The computer player whose turn it is, if any. */
export function botToPlay(state) {
  const player = state?.phase === 'playing' ? find(state, state.turn) : null;
  return player?.bot ? player.id : null;
}

/**
 * The seat that belongs to a browser, even if the host removed them from it, but not if
 * they left for good. Its secret token is the only way into a seat: a room code or a
 * player's name must never be enough, or people could play as each other.
 */
export function seatOf(state, token) {
  const seats = state.players.filter((p) => !p.bot && !p.quit && p.token === token);
  return seats.find(present) ?? seats[0] ?? null;
}

/** Someone the host removed gets back into their own seat. */
export function rejoin(state, token, random = Math.random) {
  const player = seatOf(state, token);
  check(player, 'You don’t have a seat in this game.');
  if (!present(player)) comeBack(state, player, random);
  return player;
}

/** Pick up the same hand if that round is still going, or else wait for the next deal. */
function comeBack(state, player, random) {
  const { id } = player;
  const { phase } = state.stopped ?? state;
  if (phase === 'roundEnd' || (phase === 'playing' && (state.hands[id]?.length || state.laid[id]))) {
    sitDown(state, player);
    if (phase === 'playing' && state.outBy && !state.laid[id] && !state.lastTurns.includes(id)) state.lastTurns.push(id);
  } else {
    player.back = true;
  }
  log(state, 'back', id);
  carryOn(state, random);
}

/** A round someone missed counts as that round's highest score, so leaving never pays. */
function sitDown(state, player) {
  player.gone = false;
  player.back = false;
  player.rounds = player.rounds.map((cell, i) => {
    if (cell) return cell;
    const points = Math.max(0, ...state.players.map((p) => p.rounds[i]?.points ?? 0));
    player.total += points;
    return { points, out: false, missed: true };
  });
}

const canPlay = (players) => players.length >= MIN_PLAYERS && players.some((p) => !p.bot);

/** After someone leaves or comes back: play on if there are enough players here, or stop until there are. */
function carryOn(state, random) {
  if (!canPlay(state.players.filter(present))) return stop(state);
  if (state.stopped) Object.assign(state, state.stopped, { stopped: null });
  if (state.phase !== 'playing') return;
  state.lastTurns = state.lastTurns.filter((id) => !find(state, id).gone);
  // Too few have cards, but others are waiting for some: deal this round again. Once
  // someone has gone out it is as good as over, so it is finished and scored instead.
  if (!state.outBy && !canPlay(active(state))) deal(state, random);
  else if (find(state, state.turn).gone) skipTurn(state);
}

/** Not enough players here. The game can still pick up from this point if people could come back. */
function stop(state) {
  if (state.phase !== 'gameOver') state.stopped = { phase: state.phase, turn: state.turn, step: state.step };
  if (!canPlay(state.players.filter((p) => present(p) || (!p.bot && !p.quit)))) state.stopped = null;
  Object.assign(state, { phase: 'gameOver', turn: null, step: null });
}

function log(state, what, who, extra = {}) {
  state.log.push({ n: ++state.logSeq, what, who, ...extra });
  state.log = state.log.slice(-12);
}

function shuffle(list, random) {
  for (let i = list.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [list[i], list[j]] = [list[j], list[i]];
  }
  return list;
}

/** A new order for another game. Three or more never end up going round the same way as before. */
function shufflePlayers(state, random) {
  const { players } = state;
  state.joined = byJoining(state).map((p) => p.id);
  const next = (i) => players[(i + 1) % players.length];
  const before = new Map(players.map((p, i) => [p, next(i)]));
  shuffle(players, random);
  if (players.length > 2 && players.every((p, i) => next(i) === before.get(p))) [players[0], players[1]] = [players[1], players[0]];
}

/** Next player to the left who is still in the game. */
function leftOf(state, id) {
  const from = state.players.findIndex((p) => p.id === id);
  for (let i = 1; i <= state.players.length; i++) {
    const player = state.players[(from + i) % state.players.length];
    if (!player.gone) return player.id;
  }
  return null;
}

/** Everyone who is back and waiting gets dealt in. */
function seatWaiting(state) {
  for (const p of state.players) if (p.back) sitDown(state, p);
}

function deal(state, random) {
  seatWaiting(state);
  state.deck = shuffle(newDeck(), random);
  state.hands = {};
  for (const p of active(state)) state.hands[p.id] = state.deck.splice(0, state.round);
  state.discard = [state.deck.pop()];
  state.laid = {};
  state.layouts = {};
  state.outBy = null;
  state.lastTurns = [];
  state.drawn = null;
  state.phase = 'playing';
  startTurn(state, leftOf(state, state.dealer));
  log(state, 'dealt', state.dealer);
}

function startTurn(state, id) {
  state.turn = id;
  state.step = 'draw';
  state.turnCount = (state.turnCount ?? 0) + 1;
}

function draw(state, from, random) {
  const { turn } = state;
  check(from === 'deck' || from === 'discard', 'Draw from the deck or the discard pile.');
  if (from === 'deck' && !state.deck.length) {
    const top = state.discard.pop();
    state.deck = shuffle(state.discard, random);
    state.discard = [top];
    log(state, 'reshuffled', null);
  }
  const pile = from === 'deck' ? state.deck : state.discard;
  check(pile.length, 'That pile is empty.');
  const card = pile.pop();
  state.hands[turn].push(card);
  state.drawn = card;
  state.step = 'discard';
  if (from === 'deck') log(state, 'drew', turn);
  else log(state, 'took', turn, { card });
}

function checkMelds(state, melds, hand) {
  check(Array.isArray(melds) && melds.every(Array.isArray), 'Those sets are not valid.');
  const used = melds.flat();
  check(new Set(used).size === used.length && used.every((c) => hand.includes(c)), 'Those sets use cards you don’t have.');
  check(melds.every((m) => isMeld(m, state.round)), 'One of those groups isn’t a book or a run.');
  return hand.filter((c) => !used.includes(c));
}

function discard(state, { card, melds = [], goOut = false }) {
  const { turn, round } = state;
  const hand = state.hands[turn];
  check(hand.includes(card), 'You don’t have that card.');
  const rest = hand.filter((c) => c !== card);

  if (state.outBy || goOut) {
    const dead = checkMelds(state, melds, rest);
    let result = { melds: melds.map((m) => orderMeld(m, round)), dead, points: handPoints(dead, round) };
    if (!state.outBy) check(!dead.length, 'Every card but your discard has to be in a book or run to go out.');
    else if (state.options.helper) {
      const best = arrange(rest, round);
      if (best.points < result.points) result = best;
    }
    state.laid[turn] = result;
    state.hands[turn] = [];
  } else {
    state.hands[turn] = rest;
  }

  state.discard.push(card);
  state.drawn = null;
  log(state, 'discarded', turn, { card });
  if (goOut && !state.outBy) {
    state.outBy = turn;
    for (let id = leftOf(state, turn); id !== turn; id = leftOf(state, id)) state.lastTurns.push(id);
    log(state, 'out', turn);
  } else if (state.outBy) {
    state.lastTurns = state.lastTurns.filter((id) => id !== turn);
    log(state, 'laid', turn, { points: state.laid[turn].points });
  }
  passTurn(state);
}

function passTurn(state) {
  const next = state.outBy ? state.lastTurns[0] : leftOf(state, state.turn);
  if (next) startTurn(state, next);
  else endRound(state);
}

/** Move on from a player who left during their turn. Anything they drew is discarded. */
function skipTurn(state) {
  const { turn, drawn } = state;
  if (drawn) {
    state.hands[turn] = state.hands[turn].filter((c) => c !== drawn);
    state.discard.push(drawn);
    state.drawn = null;
  }
  passTurn(state);
}

function endRound(state) {
  for (const p of state.players) {
    if (!state.laid[p.id]) { // left before finishing it
      p.rounds.push(null);
      continue;
    }
    const { points } = state.laid[p.id];
    p.rounds.push({ points, out: p.id === state.outBy });
    p.total += points;
  }
  state.turn = null;
  state.step = null;
  state.phase = state.round === LAST_ROUND ? 'gameOver' : 'roundEnd';
}

/** Lowest total wins; a tie is shared. */
export function winners(state) {
  const low = Math.min(...active(state).map((p) => p.total));
  return active(state).filter((p) => p.total === low).map((p) => p.id);
}

/** Someone the host removed can come back. Someone who quit can't. */
function remove(state, playerId, random, quit = false) {
  const player = find(state, playerId);
  check(player && present(player), 'That player has already left.');
  if (state.phase === 'lobby') {
    state.players = state.players.filter((p) => p !== player);
    if (!people(state).length) state.players = [];
    return;
  }
  log(state, 'left', playerId);
  Object.assign(player, { gone: true, back: false, quit });
  const { phase, turn } = state.stopped ?? state;
  if (quit && phase === 'playing') {
    // Their cards go to the bottom of the discard pile, back in play at the next reshuffle.
    state.discard.unshift(...(state.hands[playerId] ?? []));
    state.hands[playerId] = [];
    if (turn === playerId) state.drawn = null;
  }
  carryOn(state, random);
}

/** Play the current turn for someone who has wandered off. */
function autoPlay(state, playerId, random) {
  check(state.phase === 'playing' && state.turn === playerId, 'It isn’t their turn.');
  log(state, 'auto', playerId);
  playTurn(state, random, bestDiscard);
}

/**
 * The turn timer ran out. With the hand helper off, the player gets only the sets they
 * have made, so that letting the clock run down is never a way to have them found.
 */
export function timeUp(state, random = Math.random) {
  const { turn, options } = state;
  log(state, 'auto', turn, { late: true });
  const own = (cards, round, how) => ownDiscard(cards, layoutOf(state, turn)?.groups ?? [], round, how);
  playTurn(state, random, options.helper ? bestDiscard : own);
}

function playTurn(state, random, choose) {
  if (state.step === 'draw') draw(state, 'deck', random);
  const { card, melds, points } = choose(state.hands[state.turn], state.round, { keepWilds: !state.outBy });
  discard(state, { card, melds, goOut: !state.outBy && points === 0 });
}

/**
 * Keep the turn timer in step with the game: a fresh clock for each person's turn, and
 * none for bots, between rounds, or while nobody is there. Returns whether it changed.
 */
export function setClock(state, connected, now) {
  const { clock = null, turnCount, options, phase } = state;
  if (!options.timer || phase !== 'playing' || !connected.size || find(state, state.turn).bot) state.clock = null;
  else if (clock?.turn !== turnCount) {
    const justDealt = state.log.at(-1)?.what === 'dealt';
    state.clock = { turn: turnCount, ends: now + options.timer * 1000 + GRACE + (justDealt ? DEALING : 0) };
  }
  return state.clock !== clock;
}

/** Note how a player has arranged their own cards. Returns whether it changed. */
export function setLayout(state, playerId, layout) {
  const hand = state.hands[playerId];
  if (state.phase !== 'playing' || !hand?.length) return false;
  const before = JSON.stringify(layoutOf(state, playerId));
  (state.layouts ??= {})[playerId] = fitLayout(layout, hand);
  return JSON.stringify(layoutOf(state, playerId)) !== before;
}

/** How a player's cards are arranged, as far as we know. They may have drawn or discarded since saying so. */
function layoutOf(state, id) {
  const layout = state.layouts?.[id];
  return layout ? fitLayout(layout, state.hands[id] ?? []) : null;
}

/** The nearest layout that has every card in the hand exactly once, and no others. */
function fitLayout({ groups, loose, picked }, hand) {
  const left = new Set(hand);
  const list = (cards) => (Array.isArray(cards) ? cards : []);
  const take = (cards) => list(cards).filter((c) => left.delete(c));
  return {
    groups: list(groups).map(take).filter((g) => g.length),
    loose: [...take(loose), ...left],
    picked: hand.filter((c) => list(picked).includes(c)),
  };
}

/** Apply one player's action. Throws GameError and leaves the state alone if it isn't allowed. */
export function act(state, playerId, action, { connected, random = Math.random }) {
  const player = find(state, playerId);
  check(player && present(player), 'You’re not in this game.');
  const hostOnly = () => check(hostOf(state, connected) === playerId, 'Only the host can do that.');
  const myTurn = (step) => {
    check(state.phase === 'playing' && state.turn === playerId, 'It isn’t your turn.');
    check(state.step === step, step === 'draw' ? 'You’ve already drawn.' : 'Draw a card first.');
  };

  switch (action?.type) {
    case 'setHelper':
      hostOnly();
      check(state.phase === 'lobby', 'You can only change that before the game starts.');
      state.options.helper = !!action.on;
      break;
    case 'setTimer': {
      hostOnly();
      check(state.phase === 'lobby', 'You can only change that before the game starts.');
      const { seconds } = action;
      check(seconds === 0 || (Number.isInteger(seconds) && seconds >= TIMER.min && seconds <= TIMER.max), 'The turn timer can’t be set to that.');
      state.options.timer = seconds;
      break;
    }
    case 'addBot':
      hostOnly();
      addBot(state);
      break;
    case 'start': {
      hostOnly();
      check(state.phase === 'lobby', 'The game has already started.');
      check(state.players.length >= MIN_PLAYERS, 'You need at least two players.');
      if (state.game) shufflePlayers(state, random);
      state.game++;
      state.round = FIRST_ROUND;
      state.log = [];
      // Never whoever dealt last, so that two players take turns at starting a game.
      const others = state.players.filter((p) => p.id !== state.dealer);
      state.dealer = others[Math.floor(random() * others.length)].id;
      deal(state, random);
      break;
    }
    case 'draw':
      myTurn('draw');
      draw(state, action.from, random);
      break;
    case 'discard':
      myTurn('discard');
      discard(state, action);
      break;
    case 'nextRound':
      hostOnly();
      check(state.phase === 'roundEnd', 'This round isn’t over yet.');
      state.round++;
      seatWaiting(state);
      state.dealer = leftOf(state, state.dealer);
      deal(state, random);
      break;
    case 'playAgain':
      hostOnly();
      check(state.phase === 'gameOver', 'This game isn’t over yet.');
      state.phase = 'lobby';
      state.players = state.players.filter(present);
      for (const p of state.players) Object.assign(p, { total: 0, rounds: [], gone: false, back: false });
      state.stopped = null;
      state.hands = {};
      state.laid = {};
      break;
    case 'autoPlay':
      hostOnly();
      autoPlay(state, action.playerId, random);
      break;
    case 'remove':
      hostOnly();
      remove(state, action.playerId, random);
      break;
    case 'leave':
      remove(state, playerId, random, true);
      break;
    default:
      throw new GameError('Unknown action.');
  }
}

/** Players who have laid down may see the cards of whoever is still playing. Nobody else may. */
function watchable(state, playerId) {
  const { turn } = state;
  if (state.phase !== 'playing' || !state.laid[playerId] || state.laid[turn]) return null;
  return { id: turn, hand: state.hands[turn], drawn: state.drawn, layout: layoutOf(state, turn) };
}

/** What the turn timer shows: ms left, out of how many. There is a little extra while cards are dealt. */
function clockFace({ clock, options }, now) {
  return clock && { left: Math.max(0, clock.ends - GRACE - now), total: options.timer * 1000 };
}

/** Everything one player is allowed to see. Other hands are only a count, unless watchable. */
export function viewFor(state, playerId, connected, now = Date.now()) {
  const over = state.phase === 'gameOver';
  return {
    code: state.code,
    phase: state.phase,
    options: state.options,
    you: playerId,
    host: hostOf(state, connected),
    game: state.game,
    round: state.round,
    dealer: state.dealer,
    turn: state.turn,
    step: state.step,
    turnCount: state.turnCount ?? 0,
    clock: clockFace(state, now) ?? null,
    outBy: state.outBy,
    stopped: !!state.stopped,
    deckCount: state.deck.length,
    discardTop: state.discard.at(-1) ?? null,
    discardCount: state.discard.length,
    hand: state.hands[playerId] ?? [],
    drawn: state.turn === playerId ? state.drawn : null,
    watch: watchable(state, playerId),
    winners: over ? winners(state) : [],
    log: state.log,
    players: state.players.map((p) => ({
      id: p.id,
      name: p.name,
      gone: p.gone,
      back: !!p.back,
      bot: !!p.bot,
      connected: !!p.bot || connected.has(p.id),
      cards: state.hands[p.id]?.length ?? 0,
      total: p.total,
      rounds: p.rounds,
      laid: state.laid[p.id] ?? null,
    })),
  };
}

/** What someone's list of games says about this one. Only people who have played in it get details. */
export function summaryFor(state, token) {
  const me = seatOf(state, token);
  const summary = { code: state.code, phase: state.phase, you: me?.id ?? null };
  if (!me) return summary;
  return {
    ...summary,
    left: !present(me),
    stopped: !!state.stopped,
    round: state.round,
    myTurn: state.turn === me.id,
    turn: find(state, state.turn)?.name ?? null,
    others: state.players.filter((p) => p !== me && present(p)).map((p) => p.name),
  };
}
