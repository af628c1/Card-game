// A player's own preferences, remembered by their browser. To add one, give it a
// default here and a control in settingsSheet (views.js).

import { TIMER } from './rules.js';
import { store } from './store.js';

/** Color schemes, defined in style.css. */
export const THEMES = { sky: 'Sky', meadow: 'Meadow', lilac: 'Lilac' };

const DEFAULTS = {
  theme: 'lilac',
  // Off to begin with for anyone who has asked their device for less motion.
  animations: !globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches,
  watch: true, // Watch the others finish the round once you're done.
  buzz: true, // When it's your turn, on Android phones.
  ding: true, // The same, on iPhones.
  timer: TIMER.usual, // The turn limit this player last chose for a room, in seconds.
};

const touch = !!globalThis.matchMedia?.('(pointer: coarse)').matches; // a phone or tablet
/** iPhones don't let web pages buzz, and computers say they can but don't. */
export const canBuzz = touch && !!navigator.vibrate;
/** So iPhones and iPads ding instead (ding.js). */
export const canDing = touch && !canBuzz && /^Apple/.test(navigator.vendor) && !!globalThis.AudioContext;

function load() {
  try {
    const saved = JSON.parse(store.get('settings')) ?? {};
    if (!Object.hasOwn(THEMES, saved.theme)) delete saved.theme;
    if (!(saved.timer >= TIMER.min && saved.timer <= TIMER.max)) delete saved.timer;
    return saved;
  } catch {
    return {};
  }
}
const saved = load();
export const settings = { ...DEFAULTS, ...saved };

/** False until this browser has picked a color scheme. */
export const hasPickedTheme = 'theme' in saved;

export function changeSetting(name, value) {
  settings[name] = value;
  saved[name] = value;
  store.set('settings', JSON.stringify(saved));
  applySettings();
}

export function applySettings() {
  const root = document.documentElement;
  root.dataset.theme = settings.theme;
  root.toggleAttribute('data-still', !settings.animations);
  // Phones tint the bar around the page to match.
  const color = getComputedStyle(root).getPropertyValue('--table').trim();
  if (color) document.querySelector('meta[name="theme-color"]').content = color;
}
