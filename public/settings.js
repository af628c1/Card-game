// A player's own preferences, remembered by their browser. To add one, give it a
// default here and a control in settingsSheet (views.js).

import { store } from './store.js';

/** Color schemes, defined in style.css. */
export const THEMES = { sky: 'Sky', meadow: 'Meadow', lilac: 'Lilac' };

const DEFAULTS = { theme: 'lilac' };

function load() {
  try {
    const saved = JSON.parse(store.get('settings')) ?? {};
    if (!Object.hasOwn(THEMES, saved.theme)) delete saved.theme;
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
  // Phones tint the bar around the page to match.
  const color = getComputedStyle(root).getPropertyValue('--table').trim();
  if (color) document.querySelector('meta[name="theme-color"]').content = color;
}
