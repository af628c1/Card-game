// Drawing the cards. There are two decks to choose from in the settings: animals, or the
// classic suits. It's only how they look. Underneath, a suit is the same letter in both
// (rules.js), so players with different decks can share a table.

import { isWild, parse, rankLabel, rankName } from './rules.js';
import { settings } from './settings.js';

const SUIT_NAMES = {
  animals: { D: 'sheep', H: 'alpacas', C: 'lizards', S: 'cats', T: 'elks' },
  classic: { T: 'stars', H: 'hearts', C: 'clubs', S: 'spades', D: 'diamonds' },
};

/** One of the pictures in index.html. */
export const icon = (id) => `<svg aria-hidden="true"><use href="#s-${id}"/></svg>`;
/** A suit, or X for the Joker. */
export const suitIcon = (suit, deck = settings.deck) => icon(`${deck}-${suit}`);

export const suitNames = () => SUIT_NAMES[settings.deck];

export function cardName(id) {
  const { joker, suit, rank } = parse(id);
  return joker ? 'Joker' : `${rankName(rank)} of ${suitNames()[suit]}`;
}

export function cardFace(id) {
  const { joker, suit, rank } = parse(id);
  if (!joker) return `<span class="idx"><b>${rankLabel(rank)}</b>${suitIcon(suit)}</span><span class="pip">${suitIcon(suit)}</span>`;
  // Only the dragon's head fits in the corner.
  const corner = suitIcon(settings.deck === 'animals' ? 'head' : 'X');
  return `<span class="idx">${corner}<i>Joker</i></span><span class="pip">${suitIcon('X')}</span>`;
}

export const cardClass = (id, round) => `card s-${parse(id).suit ?? 'X'}${isWild(id, round) ? ' wild' : ''}`;

/** A card that's just for looking at. */
export const cardHtml = (id, round, extra = '') =>
  `<span class="${cardClass(id, round)} ${extra}" data-face="${id}" role="img" aria-label="${cardName(id)}">${cardFace(id)}</span>`;

/** Short inline name such as "7♠", drawn with the suit's picture. */
export function chip(id) {
  const { joker, suit, rank } = parse(id);
  return joker ? 'a Joker' : `<span class="tag s-${suit}" aria-label="${cardName(id)}">${rankLabel(rank)}${suitIcon(suit)}</span>`;
}
