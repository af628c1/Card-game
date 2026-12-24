// How a computer player decides. It is given the same view a person in its seat
// would get, so it can't see other hands or the deck.

import { arrange, bestDiscard } from '../public/rules.js';

/** The bot's next action, in the form the game's act() takes. */
export function chooseMove(view) {
  const { hand, round, discardTop } = view;
  const lastTurn = view.outBy !== null;
  const plan = (cards) => bestDiscard(cards, round, { keepWilds: !lastTurn });

  if (view.step === 'draw') {
    if (!discardTop) return { type: 'draw', from: 'deck' };
    // Take the discard only if it completes something and leaves the hand strictly
    // better off. Otherwise bots can pass the same few cards around forever.
    const taken = plan([...hand, discardTop]);
    const useful = taken.melds.flat().includes(discardTop) && taken.points < arrange(hand, round).points;
    return { type: 'draw', from: useful ? 'discard' : 'deck' };
  }

  const { card, melds, points } = plan(hand);
  const goOut = !lastTurn && points === 0;
  return { type: 'discard', card, goOut, melds: goOut || lastTurn ? melds : [] };
}
