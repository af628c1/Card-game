// Card rules shared by the server (src/game.js) and the browser.
//
// A card is a short string: suit letter, rank, then which of the two decks it
// came from ("H10a" = ten of hearts, deck a). Jokers are "X1" to "X6".

export const SUITS = {
  T: 'stars',
  H: 'hearts',
  C: 'clubs',
  S: 'spades',
  D: 'diamonds',
};
export const FIRST_ROUND = 3;
export const LAST_ROUND = 13;
export const MIN_PLAYERS = 2;
export const MAX_PLAYERS = 7;
/** What the turn timer can be set to, in seconds. */
export const TIMER = { min: 15, max: 180, step: 15, usual: 60 };

const FACES = { 11: 'J', 12: 'Q', 13: 'K' };
const FACE_NAMES = { 11: 'Jack', 12: 'Queen', 13: 'King' };

export const rankLabel = (rank) => FACES[rank] ?? String(rank);
export const rankPlural = (rank) => (FACE_NAMES[rank] ? `${FACE_NAMES[rank]}s` : `${rank}s`);

const parsed = new Map();
export function parse(id) {
  let card = parsed.get(id);
  if (!card) {
    card = id[0] === 'X'
      ? { joker: true, suit: null, rank: null }
      : { joker: false, suit: id[0], rank: parseInt(id.slice(1), 10) };
    parsed.set(id, card);
  }
  return card;
}

export function cardName(id) {
  const { joker, suit, rank } = parse(id);
  return joker ? 'Joker' : `${FACE_NAMES[rank] ?? rank} of ${SUITS[suit]}`;
}

/** 116 cards: two decks of five suits (3 to King) plus three jokers each. */
export function newDeck() {
  const deck = [];
  for (const copy of ['a', 'b']) {
    for (const suit of Object.keys(SUITS)) {
      for (let rank = 3; rank <= 13; rank++) deck.push(`${suit}${rank}${copy}`);
    }
  }
  for (let n = 1; n <= 6; n++) deck.push(`X${n}`);
  return deck;
}

/** The round number is both the hand size and the rank that is wild. */
export function isWild(id, round) {
  const card = parse(id);
  return card.joker || card.rank === round;
}

export function cardPoints(id, round) {
  const card = parse(id);
  if (card.joker) return 50;
  return card.rank === round ? 20 : card.rank;
}

export const handPoints = (ids, round) => ids.reduce((sum, id) => sum + cardPoints(id, round), 0);

/** Three or more of one rank, any suits. Wilds stand in for anything. */
export function isBook(ids, round) {
  if (ids.length < 3) return false;
  const naturals = ids.filter((id) => !isWild(id, round));
  return naturals.every((id) => parse(id).rank === parse(naturals[0]).rank);
}

/** Three or more in sequence in one suit, 3 low and King high, no wrapping. */
export function isRun(ids, round) {
  if (ids.length < 3 || ids.length > 11) return false;
  const naturals = ids.filter((id) => !isWild(id, round)).map(parse);
  if (!naturals.length) return true;
  const ranks = naturals.map((c) => c.rank);
  return (
    naturals.every((c) => c.suit === naturals[0].suit) &&
    new Set(ranks).size === ranks.length &&
    Math.max(...ranks) - Math.min(...ranks) < ids.length
  );
}

export const isMeld = (ids, round) => isBook(ids, round) || isRun(ids, round);

/** Lay a set out the way you would on the table, with wilds in the gaps they fill. */
export function orderMeld(ids, round) {
  const wilds = ids.filter((id) => isWild(id, round));
  const naturals = ids.filter((id) => !isWild(id, round));
  if (isBook(ids, round) || !isRun(ids, round)) return [...naturals, ...wilds];

  naturals.sort((a, b) => parse(a).rank - parse(b).rank);
  const { suit } = parse(naturals[0]);
  const takeWild = (rank) => {
    const own = wilds.findIndex((id) => parse(id).suit === suit && parse(id).rank === rank);
    return wilds.splice(Math.max(own, 0), 1)[0];
  };
  const out = [];
  let next = parse(naturals[0]).rank;
  for (const id of naturals) {
    while (next < parse(id).rank) out.push(takeWild(next++));
    out.push(id);
    next++;
  }
  while (wilds.length && next <= 13) out.push(takeWild(next++));
  return [...wilds, ...out];
}

/**
 * Finds the cheapest way to split any part of a hand into sets. Only sets of
 * 3 to 5 cards are tried because anything longer splits into those.
 */
function solver(ids, round) {
  const n = ids.length;
  const points = ids.map((id) => cardPoints(id, round));
  const meldsFrom = ids.map(() => []);
  const collect = (start, picked, mask) => {
    if (picked.length >= 3 && isMeld(picked.map((i) => ids[i]), round)) meldsFrom[picked[0]].push(mask);
    if (picked.length === 5) return;
    for (let i = start; i < n; i++) collect(i + 1, [...picked, i], mask | (1 << i));
  };
  collect(0, [], 0);

  const best = new Int32Array(1 << n).fill(-1);
  const choice = new Int32Array(1 << n);
  best[0] = 0;
  const solve = (mask) => {
    if (best[mask] >= 0) return best[mask];
    const low = 31 - Math.clz32(mask & -mask);
    let least = points[low] + solve(mask ^ (1 << low));
    for (const meld of meldsFrom[low]) {
      if (least === 0) break;
      if ((meld & mask) !== meld) continue;
      const rest = solve(mask ^ meld);
      if (rest < least) {
        least = rest;
        choice[mask] = meld;
      }
    }
    return (best[mask] = least);
  };
  const cards = (mask) => ids.filter((_, i) => mask & (1 << i));
  const layout = (mask) => {
    const result = { melds: [], dead: [], points: solve(mask) };
    while (mask) {
      const meld = choice[mask];
      if (meld) result.melds.push(orderMeld(cards(meld), round));
      else result.dead.push(...cards(mask & -mask));
      mask ^= meld || mask & -mask;
    }
    return result;
  };
  return { solve, layout };
}

/** Best arrangement of a hand: { melds, dead, points }. */
export function arrange(ids, round) {
  return solver(ids, round).layout((1 << ids.length) - 1);
}

/**
 * Best card to throw away, with the arrangement it leaves: { card, melds, dead, points }.
 * keepWilds avoids discarding a wild unless doing so lets the player go out.
 */
export function bestDiscard(ids, round, { keepWilds = false } = {}) {
  const { solve, layout } = solver(ids, round);
  const full = (1 << ids.length) - 1;
  const options = ids.map((card, i) => ({ card, mask: full ^ (1 << i), points: solve(full ^ (1 << i)) }));
  const { card, mask } = cheapest(options, round, keepWilds);
  return { card, ...layout(mask) };
}

/** The same choice, counting only the sets a player has put together themselves. */
export function ownDiscard(ids, groups, round, { keepWilds = false } = {}) {
  const options = ids.map((card) => {
    const melds = groups.map((g) => g.filter((id) => id !== card)).filter((g) => isMeld(g, round));
    const used = new Set(melds.flat());
    const dead = ids.filter((id) => id !== card && !used.has(id));
    return { card, melds, dead, points: handPoints(dead, round) };
  });
  return cheapest(options, round, keepWilds);
}

function cheapest(options, round, keepWilds) {
  const natural = options.filter((o) => !isWild(o.card, round));
  const goesOut = options.some((o) => o.points === 0);
  const pool = keepWilds && !goesOut && natural.length ? natural : options;
  return pool.sort(
    (a, b) =>
      a.points - b.points ||
      isWild(a.card, round) - isWild(b.card, round) ||
      cardPoints(b.card, round) - cardPoints(a.card, round),
  )[0];
}
