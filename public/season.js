// The color schemes named after seasons have something drifting by in the background: petals,
// suns and popsicles, leaves or snow. It's on a layer of its own, so redrawing the page doesn't
// disturb it. How it moves is in style.css.

import { icon } from './cards.js';

/** What drifts by, the commoner things more than once. */
export const DRIFTS = {
  spring: ['petal', 'petal', 'blossom', 'petal'],
  summer: ['smile', 'sun', 'shine', 'sun', 'pop', 'smile'],
  fall: ['birch', 'maple', 'oak'],
  winter: ['snow', 'flake', 'snow', 'snow'],
};

const between = (least, most) => least + Math.random() * (most - least);
let showing = null;

/** Fill the background to go with a color scheme, or clear it. */
export function drift(theme) {
  if (theme === showing) return;
  showing = theme;
  const kinds = DRIFTS[theme] ?? [];
  // A dozen on a phone, and about twice that on a big screen. Snow is small, so it takes a few more.
  const count = kinds.length && Math.round(Math.min(26, Math.max(12, (innerWidth * innerHeight) / 40_000)) * (theme === 'winter' ? 1.5 : 1));
  document.getElementById('season').replaceChildren(...Array.from({ length: count }, (_, i) => {
    const el = document.createElement('i');
    el.innerHTML = icon(kinds[i % kinds.length]);
    const near = Math.random(); // nearer ones are bigger and pass by faster
    for (const [name, value] of Object.entries({
      // Spread evenly over the screen: across it one by one, and down it in steps that never line up.
      x: (i + between(0.2, 0.8)) / count,
      y: (i * 0.618 + between(0, 0.1)) % 1,
      size: `${14 + near * 12}px`,
      time: `${between(22, 28) - near * 8}s`,
      swing: `${between(3.5, 6)}s`,
      sway: `${between(12, 34)}px`,
      tilt: `${between(0, 360)}deg`,
    })) el.style.setProperty(`--${name}`, value);
    return el;
  }));
}

/** A few to show what a color scheme comes with, for its swatch. */
export const sample = (theme) => DRIFTS[theme] ? [0, 1, 2].map((i) => `<i>${icon(DRIFTS[theme][i % DRIFTS[theme].length])}</i>`).join('') : '';
