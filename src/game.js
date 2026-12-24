// The game itself: plain functions over one JSON-serialisable state object.
// Nothing here knows about networking. The server calls these and saves the state.

import {
  FIRST_ROUND, LAST_ROUND, MAX_PLAYERS, MIN_PLAYERS,
  arrange, bestDiscard, handPoints, isMeld, newDeck, orderMeld,
} from '../public/rules.js';

/** A move that isn't allowed. The message is shown to the player. */
export class GameError extends Error {}

// One per seat, so there are enough even when people have picked some of the same names.
const BOT_NAMES = ['Duchess', 'Jester', 'Baron', 'Minstrel', 'Countess', 'Squire', 'Falconer'];

const check = (ok, message) => {
  if (!ok) throw new GameError(message);
};

export function createGame(code) {
  return {
    code,
    phase: 'lobby', // lobby | playing | roundEnd | gameOver
    options: { helper: true },
    game: 0,
    players: [],
    round: 0,
    dealer: null,
    turn: null,
    step: null, // draw | discard
    outBy: null,
    lastTurns: [], // who still gets a final turn after someone goes out
    deck: [],
    discard: [],
    hands: {},
    drawn: null,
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

/** The first person to join runs the room, or the next one along while they're away. */
export function hostOf(state, connected) {
  const players = people(state);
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

/** Whether someone could sit in this seat: an absent player's, unless they left for good. */
export const claimable = (player, connected) => !!player && !player.bot && !player.quit && !connected.has(player.id);

/**
 * Take an absent player's seat. This is how someone the host removed gets back in, and,
 * once the host agrees (see worker.js), how someone carries on from a new device.
 */
export function claim(state, playerId, token, connected, random = Math.random) {
  const player = find(state, playerId);
  check(player && !player.bot && !player.quit, 'That seat is gone.');
  check(!connected.has(playerId), `${player.name} is already connected.`);
  player.token = token;
  if (!present(player)) comeBack(state, player, random);
  return player;
}

/** Pick up the same hand if that round is still going, or else wait for the next deal. */
function comeBack(state, player, random) {
  const { id } = player;
  const phase = state.stopped?.phase ?? state.phase;
  if (phase === 'roundEnd' || (phase === 'playing' && (state.hands[id]?.length || state.laid[id]))) {
    sitDown(state, player);
    if (phase === 'playing' && state.outBy && !state.laid[id] && !state.lastTurns.includes(id)) state.lastTurns.push(id);
  } else {
    player.back = true;
  }
  log(state, 'back', id);
  if (state.stopped) resume(state, random);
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

/** Carry on with a game that stopped for lack of players, if there are enough again. */
function resume(state, random) {
  if (active(state).length >= MIN_PLAYERS && people(state).length) {
    Object.assign(state, state.stopped, { stopped: null });
    state.lastTurns = state.lastTurns.filter((id) => !find(state, id).gone);
    if (state.phase === 'playing' && find(state, state.turn).gone) skipTurn(state);
  } else if (state.players.filter(present).length >= MIN_PLAYERS) {
    // Someone here has no cards for this round, so deal it again.
    state.stopped = null;
    deal(state, random);
  }
}

function log(state, what, who, extra = {}) {
  state.log.push({ n: ++state.logSeq, what, who, ...extra });
  state.log = state.log.slice(-12);
}

function shuffle(cards, random) {
  for (let i = cards.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [cards[i], cards[j]] = [cards[j], cards[i]];
  }
  return cards;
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

function deal(state, random) {
  for (const p of state.players) if (p.back) sitDown(state, p);
  state.deck = shuffle(newDeck(), random);
  state.hands = {};
  for (const p of active(state)) state.hands[p.id] = state.deck.splice(0, state.round);
  state.discard = [state.deck.pop()];
  state.laid = {};
  state.outBy = null;
  state.lastTurns = [];
  state.drawn = null;
  state.turn = leftOf(state, state.dealer);
  state.step = 'draw';
  state.phase = 'playing';
  log(state, 'dealt', state.dealer);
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
  state.step = 'draw';
  if (!state.outBy) state.turn = leftOf(state, state.turn);
  else if (state.lastTurns.length) state.turn = state.lastTurns[0];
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
function remove(state, playerId, quit = false) {
  const player = find(state, playerId);
  check(player && present(player), 'That player has already left.');
  if (state.phase === 'lobby') {
    state.players = state.players.filter((p) => p !== player);
    if (!people(state).length) state.players = [];
    return;
  }
  log(state, 'left', playerId);
  player.quit = quit;
  if (player.back) {
    player.back = false;
    return;
  }
  player.gone = true;
  if (active(state).length < MIN_PLAYERS || !people(state).length) {
    if (state.phase !== 'gameOver') state.stopped = { phase: state.phase, turn: state.turn, step: state.step };
    const possible = state.players.filter((p) => !p.gone || (!p.bot && !p.quit));
    if (possible.length < MIN_PLAYERS || possible.every((p) => p.bot)) state.stopped = null; // over for good
    state.phase = 'gameOver';
    state.turn = null;
    state.step = null;
    return;
  }
  if (state.phase !== 'playing') return;
  if (quit) {
    // Their cards go to the bottom of the discard pile, back in play at the next reshuffle.
    state.discard.unshift(...(state.hands[playerId] ?? []));
    state.hands[playerId] = [];
    if (state.turn === playerId) state.drawn = null;
  }
  state.lastTurns = state.lastTurns.filter((id) => id !== playerId);
  if (state.turn === playerId) skipTurn(state);
}

/** Play the current turn for someone who has wandered off. */
function autoPlay(state, playerId, random) {
  check(state.phase === 'playing' && state.turn === playerId, 'It isn’t their turn.');
  log(state, 'auto', playerId);
  if (state.step === 'draw') draw(state, 'deck', random);
  const plan = bestDiscard(state.hands[playerId], state.round, { keepWilds: !state.outBy });
  discard(state, { card: plan.card, melds: plan.melds, goOut: !state.outBy && plan.points === 0 });
}

/** Apply one player's action. Throws GameError and leaves the state alone if it isn't allowed. */
export function act(state, playerId, action, { connected, random = Math.random }) {
  const player = find(state, playerId);
  check(player && (!player.gone || (player.back && action?.type === 'leave')), 'You’re not in this game.');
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
    case 'addBot':
      hostOnly();
      addBot(state);
      break;
    case 'start':
      hostOnly();
      check(state.phase === 'lobby', 'The game has already started.');
      check(state.players.length >= MIN_PLAYERS, 'You need at least two players.');
      state.game++;
      state.round = FIRST_ROUND;
      state.log = [];
      state.dealer = state.players[Math.floor(random() * state.players.length)].id;
      deal(state, random);
      break;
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
      remove(state, action.playerId);
      break;
    case 'leave':
      remove(state, playerId, true);
      break;
    default:
      throw new GameError('Unknown action.');
  }
}

/** Players who have laid down may see the cards of whoever is still playing. Nobody else may. */
function watchable(state, playerId) {
  const { turn } = state;
  if (state.phase !== 'playing' || !state.laid[playerId] || state.laid[turn]) return null;
  return { id: turn, hand: state.hands[turn], drawn: state.drawn };
}

/** Everything one player is allowed to see. Other hands are only a count, unless watchable. */
export function viewFor(state, playerId, connected) {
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
  const seats = state.players.filter((p) => p.token === token && !p.quit);
  const me = seats.find(present) ?? seats[0];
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
