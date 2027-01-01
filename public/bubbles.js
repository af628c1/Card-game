// Emojis from the players. Each one pops up in a bubble by its sender's name for a moment,
// on a layer of its own, so that redrawing the page doesn't disturb it.

import { toast } from './announce.js';
import { EMOJIS } from './emojis.js';
import { esc } from './views.js';

const app = document.getElementById('app');
const dialog = document.getElementById('sheet');
const layer = document.getElementById('bubbles');

const TIME = 4000; // ms each one stays, the same as its animation in style.css
const EDGE = 32; // px from a bubble's middle to the side of the screen, at least

const up = new Map(); // by player: the bubble they have up now
const missed = new Map(); // by player: what they last sent while this page was out of sight
const mentions = new Map(); // by player: what they just sent, if their name isn't in sight
let mentionsTimer;

/** Where a player's bubble goes: by their name, or null if that's not in sight or there's no room by it. */
function spot(id) {
  const name = app.querySelector(`[data-who="${id}"]`);
  if (!name) return null;
  let { left, right, top, bottom } = name.getBoundingClientRect();
  const fits = (above, below) => above >= 0 && below <= innerHeight;
  const strip = name.closest('.players')?.getBoundingClientRect();
  if (strip) { // With enough players, this row of names runs off the side of the screen.
    left = Math.max(left, strip.left);
    right = Math.min(right, strip.right);
    return right - left >= EDGE && fits(top, bottom + 60) ? { side: 'under', x: (left + right) / 2, y: bottom } : null;
  }
  if (name.closest('.hand')) return fits(top - 60, bottom) ? { side: 'over', x: (left + right) / 2, y: top } : null;
  const y = (top + bottom) / 2;
  return fits(y - 25, y + 25) ? { side: 'beside', x: right, y } : null;
}

function put(el, { side, x, y }) {
  el.classList.remove('under', 'over', 'beside');
  el.classList.add(side);
  el.style.left = `${Math.min(Math.max(x, EDGE), innerWidth - (side === 'beside' ? 2 : 1) * EDGE)}px`;
  el.style.top = `${y}px`;
}

/** Say who it's from instead, next to anyone else who just sent one. */
function mention({ id, name, emoji }) {
  mentions.set(id, `${name} ${emoji}`);
  toast([...mentions.values()].join(', '));
  clearTimeout(mentionsTimer);
  mentionsTimer = setTimeout(() => mentions.clear(), 3200); // as long as that stays up
}

function pop(id) {
  clearTimeout(up.get(id)?.timer);
  up.get(id)?.el.remove();
  up.delete(id);
  mentions.delete(id);
}

/** Show an emoji from a player. If this page is out of sight, that waits until someone's looking. */
export function bubble(from) {
  const { id, name, emoji } = from;
  if (document.hidden) return missed.set(id, from);
  pop(id); // what they said before
  const at = dialog.open ? null : spot(id);
  if (!at) return mention(from);
  const el = document.createElement('div');
  el.className = `bubble ${emoji === '⏰' ? 'ringing' : ''}`;
  el.innerHTML = `<span class="sr">${esc(name)}: ${esc(EMOJIS[emoji] ?? '')}</span><b aria-hidden="true">${esc(emoji)}</b>`;
  put(el, at);
  layer.append(el);
  up.set(id, { el, timer: setTimeout(pop, TIME, id) });
}

document.addEventListener('visibilitychange', () => {
  if (document.hidden) return;
  const waiting = [...missed.values()];
  missed.clear();
  waiting.forEach(bubble);
});

/** Keep the bubbles with their names, which move when the page is redrawn or scrolled. */
export function placeBubbles() {
  for (const [id, { el }] of up) {
    const at = spot(id);
    if (at) put(el, at);
    else pop(id);
  }
}
document.addEventListener('scroll', placeBubbles, { capture: true, passive: true });
addEventListener('resize', placeBubbles);

export function clearBubbles() {
  missed.clear();
  [...up.keys()].forEach(pop);
}
