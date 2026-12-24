// How a player has their own cards arranged on screen: some in groups, the rest
// loose. Only this browser knows about it until sets are laid down.

import { arrange, cardPoints, isMeld, isWild, parse, SUITS } from './rules.js';

const suitOrder = Object.keys(SUITS);

export class Hand {
  constructor(saved) {
    this.key = saved?.key ?? '';
    this.groups = saved?.groups ?? [];
    this.loose = saved?.loose ?? [];
  }

  toJSON() {
    return { key: this.key, groups: this.groups, loose: this.loose };
  }

  /** Match the cards the server says we hold. A new key means a new deal. */
  sync(key, cards) {
    if (key !== this.key) {
      this.key = key;
      this.groups = [];
      this.loose = [];
    }
    const held = new Set(cards);
    this.groups = this.groups.map((g) => g.filter((c) => held.has(c)));
    this.loose = this.loose.filter((c) => held.has(c));
    const placed = new Set([...this.groups.flat(), ...this.loose]);
    this.loose.push(...cards.filter((c) => !placed.has(c)));
    this.tidy();
  }

  tidy() {
    this.groups = this.groups.filter((g) => g.length);
  }

  groupOf(card) {
    return this.groups.findIndex((g) => g.includes(card));
  }

  take(cards) {
    this.groups = this.groups.map((g) => g.filter((c) => !cards.includes(c)));
    this.loose = this.loose.filter((c) => !cards.includes(c));
  }

  makeGroup(cards) {
    this.take(cards);
    this.groups.push([...cards]);
    this.tidy();
  }

  /** Put cards in a group (or loose, for group -1), before a given card or at the end. */
  place(cards, group, before = null) {
    if (cards.includes(before)) return;
    this.take(cards);
    const list = group < 0 ? this.loose : this.groups[group];
    const at = before ? list.indexOf(before) : -1;
    list.splice(at < 0 ? list.length : at, 0, ...cards);
    this.tidy();
  }

  sortLoose(by, round) {
    const key = (id) => {
      const { joker, suit, rank } = parse(id);
      const wild = isWild(id, round) ? 1e6 + (joker ? 1e4 : 0) : 0;
      const s = suitOrder.indexOf(suit);
      return wild + (by === 'suit' ? s * 100 + (rank ?? 0) : (rank ?? 0) * 100 + s);
    };
    this.loose.sort((a, b) => key(a) - key(b));
  }

  use({ melds, dead }) {
    this.groups = melds.map((m) => [...m]);
    this.loose = [...dead];
  }

  useBest(round) {
    this.use(arrange([...this.groups.flat(), ...this.loose], round));
    this.sortLoose('rank', round);
  }

  /** What laying down now would look like if this card were discarded. */
  planFor(discard, round, helper) {
    const melds = [];
    const dead = this.loose.filter((c) => c !== discard);
    for (const group of this.groups) {
      const rest = group.filter((c) => c !== discard);
      if (isMeld(rest, round)) melds.push(rest);
      else dead.push(...rest);
    }
    const plan = { melds, dead, points: dead.reduce((sum, c) => sum + cardPoints(c, round), 0) };
    if (!helper || plan.points === 0) return plan;
    const best = arrange([...melds.flat(), ...dead], round);
    return best.points < plan.points ? best : plan;
  }
}
