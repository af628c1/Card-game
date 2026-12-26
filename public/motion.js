// Moving cards. The page is redrawn in one go on every change, so nothing in it can
// travel by itself. Instead a copy of the card flies across a layer on top, while the
// real one waits, hidden, where the copy will land.

import { settings } from './settings.js';
import { cardHtml } from './views.js';

const FLY = 400; // ms for a card to cross the table
const DEAL_FLY = 320;
const RIFFLE = 600;
const PACK = 16; // cards in the pack that gets shuffled

const app = document.getElementById('app');
const layer = document.getElementById('flights');
const find = (selector) => app.querySelector(selector);
const handCard = (id) => find(`.hand [data-face="${id}"]`);
const DECK = '.pile[data-from="deck"] .card';
const PILE = '.pile[data-drop="discard"] .card';

let round = 0;
let top = null; // the card that belongs on the discard pile
let pileShows; // what to show there while others are on their way; undefined = `top`
let onWayToPile = 0;
let dealing = false;
let shuffling = false; // the pack is in the middle, so nothing is on the table yet
let skipping = false;
let held = null; // a card dropped on the discard pile, waiting for the server
const landing = new Set(); // hand cards hidden until their copy arrives
const dropped = new Map(); // where dragged cards were let go
const jobs = new Set();

export const motionOn = () => settings.animations && !document.hidden;

/* ---------- Timing ---------- */

// Plain timers rather than animation events, which browsers pause in background tabs.
/** Do something once cards have had time to land, or at once if the player skips ahead. */
export function after(ms, run) {
  if (skipping || ms <= 0) return run();
  const job = { run, due: performance.now() + ms };
  job.timer = setTimeout(() => {
    jobs.delete(job);
    run();
  }, ms);
  jobs.add(job);
}

/** Jump to the end of everything in progress. */
export function finishMotion() {
  if (skipping) return;
  skipping = true;
  while (jobs.size) {
    const job = [...jobs].sort((a, b) => a.due - b.due)[0];
    clearTimeout(job.timer);
    jobs.delete(job);
    job.run();
  }
  skipping = false;
  letGo();
  layer.replaceChildren();
  dress();
}

/** A tap while the cards are being dealt skips to your turn. */
document.addEventListener('pointerdown', () => {
  if (dealing) finishMotion();
}, true);

/* ---------- Places ---------- */

const box = (el) => {
  const { left, top: y, width, height } = el.getBoundingClientRect();
  return { left, top: y, width, height };
};
const cardAt = (x, y, width) => ({ left: x - width / 2, top: y - width * 0.7, width, height: width * 1.4 });

function middle(width) {
  const area = box(find('.middle') ?? app);
  return cardAt(area.left + area.width / 2, area.top + area.height / 2, width);
}

/** Another player's name plate, kept in sight when the row is scrolled. */
function seat(id) {
  const plate = find(`.player[data-id="${id}"]`);
  if (!plate) return middle(24);
  const row = box(find('.players'));
  const { left, top: y, width, height } = box(plate);
  const x = Math.min(Math.max(left + width / 2, row.left + 16), row.left + row.width - 16);
  return cardAt(x, y + height / 2, 24);
}

const place = (selector) => {
  const el = find(selector);
  return el ? box(el) : middle(48);
};

/* ---------- Flying ---------- */

const spot = ({ left, top: y, width }, base) => `translate(${left}px, ${y}px) scale(${width / base})`;

/**
 * Send a copy of a card from one box to another. No card means face down; reveal
 * turns it over on the way. `fade` makes it appear or vanish at a player's seat.
 * With a delay, the card waits in plain sight where it starts.
 */
function fly({ card = null, from, to, reveal = false, fade = null, duration = FLY, delay = 0, land = () => {} }) {
  if (skipping || !from || !to) return land();
  const base = Math.max(from.width, to.width);
  const el = document.createElement('div');
  el.className = 'flyer';
  el.style.setProperty('--fw', `${base}px`);
  const back = `<span class="card back${card ? ' under' : ''}"></span>`;
  el.innerHTML = `<div class="flip">${card ? cardHtml(card, round) : ''}${!card || reveal ? back : ''}</div>`;
  layer.append(el);
  const easing = 'cubic-bezier(.35, .1, .2, 1)';
  el.animate([{ transform: spot(from, base) }, { transform: spot(to, base) }], { duration, delay, easing, fill: 'both' });
  if (reveal) {
    el.firstChild.animate([{ transform: 'rotateY(180deg)' }, { transform: 'none' }], { duration: duration * 0.8, delay, easing: 'ease-in-out', fill: 'both' });
  }
  if (fade) {
    const steps = fade === 'in' ? [0, 1, 1] : [1, 1, 0];
    el.animate(steps.map((opacity, i) => ({ opacity, offset: [0, fade === 'in' ? 0.25 : 0.75, 1][i] })), { duration, delay, fill: 'both' });
  }
  after(delay + duration, () => {
    el.remove();
    land();
  });
}

function toHand(card, from, options) {
  const el = handCard(card);
  const land = () => {
    landing.delete(card);
    dress();
  };
  if (el) fly({ card, from, to: restingBox(el), land, ...options });
  else land();
}

/** Where a hand card sits, ignoring any slide it is in the middle of. */
function restingBox(el) {
  for (const animation of el.getAnimations()) animation.finish();
  return box(el);
}

function toPile(card, from, options) {
  fly({
    card, from, to: place(PILE), ...options,
    land: () => {
      onWayToPile--;
      pileShows = onWayToPile ? card : undefined;
      dress();
    },
  });
}

function expectOnPile(under) {
  if (!onWayToPile++) pileShows = under;
}

/* ---------- Shuffling and dealing ---------- */

/** Riffle a pack in the middle of the table, then set it down as the deck. */
function shuffle(start, riffles) {
  const settle = 240;
  after(start, () => {
    if (skipping) return;
    const width = Math.min(72, place(DECK).width * 1.15);
    const pack = document.createElement('div');
    pack.className = 'flyer pack';
    pack.style.setProperty('--fw', `${width}px`);
    pack.innerHTML = '<span class="card back"></span>'.repeat(PACK);
    layer.append(pack);
    const from = middle(width);
    pack.animate([{ transform: spot(from, width), opacity: 0 }, { transform: spot(from, width), opacity: 1 }], { duration: 120, fill: 'both' });
    [...pack.children].forEach((card, i) => {
      const side = i % 2 ? 1 : -1;
      const rest = `translate(0px, ${-i * 0.7}px)`;
      const apart = `translate(${side * width * 0.62}px, ${-i * 0.7}px) rotate(${side * 7}deg)`;
      const falls = 0.4 + (0.32 * i) / PACK;
      card.animate(
        [{ transform: rest, offset: 0 }, { transform: apart, offset: 0.3 }, { transform: apart, offset: falls }, { transform: rest, offset: falls + 0.26 }, { transform: rest, offset: 1 }],
        { duration: RIFFLE, iterations: riffles, easing: 'linear', fill: 'both' },
      );
    });
    after(riffles * RIFFLE, () => {
      pack.animate([{ transform: spot(from, width) }, { transform: spot(place(DECK), width) }], { duration: settle, easing: 'ease-in-out', fill: 'both' });
      after(settle, () => pack.remove());
    });
  });
  return start + riffles * RIFFLE + settle;
}

function deal(view, start) {
  dealing = true;
  shuffling = true;
  const mine = [...app.querySelectorAll('.hand [data-face]')].map((el) => el.dataset.face).filter((card) => card !== view.drawn);
  for (const card of mine) landing.add(card);
  expectOnPile(null);

  let time = shuffle(start, 2);
  after(time, () => {
    shuffling = false;
    dress();
  });

  // One card each at a time, starting to the dealer's left. Big deals go faster.
  const dealer = view.players.findIndex((p) => p.id === view.dealer);
  const order = [...view.players.slice(dealer + 1), ...view.players.slice(0, dealer + 1)].filter((p) => !p.gone);
  const gap = Math.min(75, 1300 / (order.length * view.round));
  for (let i = 0; i < view.round; i++) {
    for (const player of order) {
      after(time, () => {
        if (player.id !== view.you) fly({ from: place(DECK), to: seat(player.id), fade: 'out', duration: DEAL_FLY });
        else if (mine[i]) toHand(mine[i], place(DECK), { reveal: true, duration: DEAL_FLY });
      });
      time += gap;
    }
  }
  time += DEAL_FLY / 2;
  const { discardTop } = view;
  after(time, () => toPile(discardTop, place(DECK), { reveal: true, duration: DEAL_FLY }));
  time += DEAL_FLY;
  after(time, () => (dealing = false));
  return time;
}

/* ---------- Turning what happened into movement ---------- */

/** Note where everything is just before the page is redrawn. */
export function beforeDraw() {
  const cards = new Map([...app.querySelectorAll('.hand [data-face]')].map((el) => [el.dataset.face, box(el)]));
  for (const [card, from] of dropped) cards.set(card, from);
  dropped.clear();
  return { cards, top, watching: find('.watching')?.dataset.watching };
}

/**
 * After a redraw: animate each new event, and slide hand cards that changed place.
 * Returns how many ms until it has all happened.
 */
export function afterDraw(view, events, was) {
  round = view.round;
  top = view.discardTop;
  if (!motionOn()) {
    if (jobs.size) finishMotion();
    letGo();
    dress();
    return 0;
  }
  const time = play(view, events, was);
  const watching = find('.watching');
  if (watching && watching.dataset.watching !== was.watching) {
    // Someone else's hand comes up once the table is clear.
    watching.querySelector('.cards').animate([{ opacity: 0 }, { opacity: 1 }], { duration: 250, delay: time, fill: 'backwards' });
  }
  for (const el of app.querySelectorAll('.hand [data-face]')) {
    const from = was.cards.get(el.dataset.face);
    if (!from || landing.has(el.dataset.face) || held?.card === el.dataset.face) continue;
    const to = box(el);
    const x = from.left - to.left;
    const y = from.top - to.top;
    if (Math.abs(x) + Math.abs(y) > 1) {
      el.animate([{ transform: `translate(${x}px, ${y}px)` }, { transform: 'none' }], { duration: 220, easing: 'cubic-bezier(.2, .7, .3, 1)' });
    }
  }
  dress();
  return time;
}

function play(view, events, was) {
  const { you } = view;
  let time = 0; // when the next thing starts, and in the end how long it all takes
  for (const { what, who, card } of events) {
    const me = who === you;
    if (what === 'dealt') {
      time = deal(view, time);
    } else if (what === 'reshuffled') {
      time = shuffle(time, 1);
    } else if (what === 'drew' || what === 'took') {
      const from = what === 'drew' ? DECK : PILE;
      const drawn = me ? view.drawn : view.watch?.id === who ? view.watch.drawn : null;
      const inSight = drawn && handCard(drawn);
      if (inSight) landing.add(drawn);
      after(time, () => {
        if (inSight) toHand(drawn, place(from), { reveal: what === 'drew' });
        else if (!me) fly({ card: what === 'took' ? card : null, from: place(from), to: seat(who), fade: 'out' });
      });
      time += FLY;
    } else if (what === 'discarded') {
      const from = held?.card === card ? held.from : was.cards.get(card); // unknown for a hand you can't see
      if (held?.card === card) letGo();
      expectOnPile(was.top);
      after(time, () => toPile(card, from ?? seat(who), { fade: from ? null : 'in' }));
      time += FLY;
    } else if (what === 'out' || what === 'laid') {
      layDown(view, who, was, Math.max(0, time - FLY / 2));
    }
  }
  return time;
}

/** Sets going down on the table: into their row if it's on screen, or off to the middle. */
function layDown(view, who, was, start) {
  const slots = [...app.querySelectorAll(`[data-laid="${who}"] [data-face]`)].filter((el) => el.offsetParent);
  if (slots.length) {
    slots.forEach((el, i) => {
      el.classList.add('landing');
      const from = was.cards.get(el.dataset.face);
      fly({
        card: el.dataset.face, from: from ?? seat(who), to: box(el), fade: from ? null : 'in', delay: start + i * 30,
        land: () => el.classList.remove('landing'),
      });
    });
  } else {
    const cards = view.players.find((p) => p.id === who)?.laid;
    const all = cards ? [...cards.melds.flat(), ...cards.dead].filter((c) => was.cards.has(c)) : [];
    all.forEach((card, i) => fly({ card, from: was.cards.get(card), to: middle(36), fade: 'out', delay: start + i * 30 }));
  }
}

/** Someone went out: confetti in the five suits from their name, or up from our own hand. */
export function celebrate(id) {
  if (!motionOn() || skipping) return;
  const plate = id && find(`.player[data-id="${id}"]`);
  plate?.animate([{ scale: 1 }, { scale: 1.14, offset: 0.3 }, { scale: 1 }], { duration: 500, easing: 'ease-out' });
  const from = id ? seat(id) : { left: innerWidth / 2, top: innerHeight, width: 0, height: 0 };
  const x = from.left + from.width / 2;
  const y = from.top + from.height / 2;
  // Up from the bottom of the screen for us; out from a name at the top, and down over the table.
  const [bits, spread, lift, drop] = id ? [45, 300, 70, innerHeight * 0.6] : [70, 420, innerHeight * 0.85, 300];
  for (let i = 0; i < bits; i++) {
    const suit = 'THCSD'[i % 5];
    const el = document.createElement('div');
    el.className = `bit s-${suit}`;
    el.innerHTML = `<svg><use href="#s-${suit}"/></svg>`;
    el.style.setProperty('--size', `${10 + Math.random() * 10}px`);
    layer.append(el);
    const duration = 1500 + Math.random() * 900;
    const sideways = (Math.random() - 0.5) * 2 * spread;
    const up = lift * (0.4 + Math.random() * 0.6);
    const down = up + drop * (0.3 + Math.random() * 0.7);
    const spin = (Math.random() - 0.5) * 900;
    // Thrown up by `up` px and then falling `down` px, in ten straight steps.
    const pull = Math.sqrt(up) + Math.sqrt(down);
    const steps = Array.from({ length: 11 }, (_, n) => {
      const t = n / 10;
      const height = pull * t * (2 * Math.sqrt(up) - pull * t);
      return { transform: `translate(${x + sideways * (1 - (1 - t) ** 2)}px, ${y - height}px) rotate(${spin * t}deg)`, opacity: t < 0.7 ? 1 : (1 - t) / 0.3 };
    });
    el.animate(steps, { duration, easing: 'linear', fill: 'both' });
    after(duration, () => el.remove());
  }
}

/**
 * The round's last discard, played on the table as it stands before the results
 * replace it. Calls done when it's time to show them.
 */
export function playLast(view, events, done) {
  const was = beforeDraw();
  const last = events.filter((e) => ['drew', 'took', 'discarded'].includes(e.what));
  play({ ...view, drawn: null }, last, was);
  for (const { what, card } of last) {
    const el = what === 'discarded' && handCard(card);
    if (el) el.style.visibility = 'hidden'; // its copy is on the way
  }
  top = view.discardTop;
  dress();
  after(last.length * FLY + 350, done);
}

/** Put the page in step with what's still in the air. Safe to call after any redraw. */
export function dress() {
  for (const el of app.querySelectorAll('.hand [data-face]')) {
    el.classList.toggle('landing', landing.has(el.dataset.face) || held?.card === el.dataset.face);
  }
  find('.table')?.classList.toggle('shuffling', shuffling);
  const pile = find(PILE);
  const shows = pileShows === undefined ? top : pileShows;
  if (pile && (pile.dataset.face ?? null) !== shows) {
    pile.outerHTML = shows ? cardHtml(shows, round) : '<span class="card empty"></span>';
  }
}

/* ---------- Dragging ---------- */

/** Remember where dragged cards were released, so they settle from there. */
export function releasedAt(cards) {
  if (motionOn()) for (const [card, from] of cards) dropped.set(card, from);
}

/** Keep a card where it was dropped until the server confirms the discard. */
export function holdDiscard(card) {
  const from = dropped.get(card);
  if (!from) return;
  letGo();
  const el = document.createElement('div');
  el.className = 'flyer';
  el.style.setProperty('--fw', `${from.width}px`);
  el.style.transform = spot(from, from.width);
  el.innerHTML = cardHtml(card, round);
  layer.append(el);
  held = { card, from, el, timer: setTimeout(returnHeld, 2500) };
}

function letGo() {
  if (!held) return;
  clearTimeout(held.timer);
  held.el.remove();
  held = null;
}

/** The discard was refused: put the card back in the hand. */
export function returnHeld() {
  if (!held) return;
  const { card, from } = held;
  letGo();
  landing.add(card);
  toHand(card, from);
  dress();
}
