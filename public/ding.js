// The soft ding an iPhone gets in place of a buzz.
//
// Phones only let a page make sound once it has been tapped, and Safari can lose its sound
// after a call or a locked screen. So nothing here counts on it working: a ding that can't
// play is dropped rather than coming late, and the next tap sets it all up again.

import { canDing, settings } from './settings.js';

const SOUNDS = {
  turn: { pitch: 880, volume: 1 },
  hurry: { pitch: 660, volume: 0.5 },
};
// Like a bell: the note itself, with higher ones that fade sooner. [times the pitch, loudness, seconds]
const TONES = [[1, 0.3, 1.2], [2, 0.06, 0.7], [4, 0.05, 0.2]];

let audio = null;
let allowed = false; // by a tap
let naps = true; // resting between dings saves battery
let nap = null;

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function wakeUp() {
  clearTimeout(nap);
  audio ??= new AudioContext();
  const mine = audio;
  mine.resume().then(() => { if (audio === mine) allowed = true; }, () => {});
}

function rest() {
  clearTimeout(nap);
  if (naps) nap = setTimeout(() => audio?.suspend().catch(() => {}), 3000);
}

function strike({ pitch, volume }) {
  const at = audio.currentTime + 0.05;
  for (const [times, loudness, seconds] of TONES) {
    const tone = audio.createOscillator();
    const fade = audio.createGain();
    tone.frequency.value = pitch * times;
    fade.gain.setValueAtTime(0, at);
    fade.gain.linearRampToValueAtTime(loudness * volume, at + 0.006);
    fade.gain.exponentialRampToValueAtTime(0.0001, at + seconds);
    tone.connect(fade).connect(audio.destination);
    tone.start(at);
    tone.stop(at + seconds);
  }
}

/** `why` is one of SOUNDS. */
export async function ding(why) {
  if (!canDing || !settings.ding) return;
  try {
    wakeUp();
    const mine = audio;
    const { currentTime } = mine;
    strike(SOUNDS[why]);
    // Safari can say it's playing when it isn't, so go by whether its clock moves.
    for (let i = 0; i < 10 && mine.currentTime === currentTime; i++) await wait(100);
    if (mine.currentTime !== currentTime) rest();
    else if (audio === mine) startOver();
  } catch { /* No sound, then. The game goes on without it. */ }
}

function startOver() {
  if (allowed) naps = false; // It may be that waking up takes another tap here, so stay awake from now on.
  allowed = false;
  audio.close().catch(() => {});
  audio = null;
}

function tapped() {
  if (!settings.ding || (allowed && naps)) return; // Without naps, every tap makes sure it's still awake.
  try {
    wakeUp();
    rest();
  } catch { /* The same. */ }
}
if (canDing) for (const type of ['touchend', 'click']) document.addEventListener(type, tapped, true);
