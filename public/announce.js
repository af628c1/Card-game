// Things that pop up over the page: short messages, the ribbon for big news, and the
// phone's buzz.

import { canBuzz, settings } from './settings.js';

const dialog = document.getElementById('sheet');
const toastBox = document.getElementById('toast');
const ribbonBox = document.getElementById('ribbon');

/** A modal dialog covers everything outside it, so whatever pops up has to go inside. */
const onTop = () => (dialog.open ? dialog : document.body);
dialog.addEventListener('close', () => document.body.append(ribbonBox, toastBox));

let toastTimer;
export function toast(text) {
  onTop().append(toastBox);
  toastBox.textContent = text;
  toastBox.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('show'), 3200);
}

let showing = null; // the ribbon on screen now

/** Hang a ribbon `top` px down the screen for a moment. Taps go straight through it. */
export function ribbon(title, { note = '', look, top = 0, time }) {
  clearRibbon();
  const el = document.createElement('div');
  el.className = `ribbon ${look}`;
  const add = (tag, text) => {
    const part = document.createElement(tag);
    part.textContent = text;
    el.append(part);
  };
  add('strong', title);
  if (note) add('span', note);
  onTop().append(ribbonBox);
  ribbonBox.style.top = `${top}px`;
  ribbonBox.replaceChildren(el);
  if (settings.animations) {
    const from = look === 'turn' ? { translate: '0 -100%' } : { scale: 0.4, opacity: 0 };
    el.animate([from, { translate: '0 0', scale: 1, opacity: 1 }], { duration: 300, easing: 'cubic-bezier(.2, .9, .3, 1.2)' });
  }
  showing = { el, since: performance.now(), timer: setTimeout(hideRibbon, time) };
}

export function hideRibbon() {
  if (!showing) return;
  const { el, timer } = showing;
  clearTimeout(timer);
  showing = null;
  if (!settings.animations) return el.remove();
  const away = el.animate([{}, { translate: '0 -30px', opacity: 0 }], { duration: 180, easing: 'ease-in', fill: 'forwards' });
  away.onfinish = () => el.remove();
}

/** Take it down at once. */
export function clearRibbon() {
  clearTimeout(showing?.timer);
  showing = null;
  ribbonBox.replaceChildren();
}

// Anyone already busy with the game has seen it.
document.addEventListener('pointerdown', () => {
  if (showing && performance.now() - showing.since > 600) hideRibbon();
}, true);

/** Only Android phones let a web page do this. Lengths in ms: on, off, on... */
export function buzz(pattern) {
  if (!canBuzz || !settings.buzz) return;
  try { navigator.vibrate(pattern); } catch { /* Not allowed just now. */ }
}
