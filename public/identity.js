// Which player this browser is, and which rooms it has played in, newest first.
//
// The token is a secret that gets this browser, and nobody else, its seats back. Safari
// can clear everything a page has saved after a week without a visit, so the server also
// looks after a spare copy in a cookie, which doesn't get cleared (spareCopy in worker.js).

import { store } from './store.js';

const KEEP = 12; // rooms, as many as the server will look up at once

let token = null;
let finding = null;
let copied = null; // what the spare copy says, if this page made it

/** This browser's token. It only takes a moment when it isn't saved here. */
export const myToken = () => (finding ??= findToken());

async function findToken() {
  token = store.get('token');
  if (!token) {
    const spare = await askForSpare();
    token = store.get('token') ?? spare.token ?? newToken(); // Another tab may have got there first.
    store.set('token', token);
    if (spare.codes?.length && !knownRooms().length) save(spare.codes.map((code) => ({ code, at: 0 })));
  }
  backUp();
  return token;
}

const newToken = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');

async function askForSpare() {
  for (let wait = 500; ; wait = Math.min(8000, wait * 2)) {
    try {
      const response = await fetch('/api/me');
      if (response.ok) return await response.json();
    } catch { /* Offline. */ }
    // Making a new token now could lose the old one for good, and nothing else works anyway.
    await new Promise((resolve) => setTimeout(resolve, wait));
  }
}

/** Bring the spare copy up to date: once a visit, and when the list of rooms changes. */
function backUp() {
  const codes = knownRooms().map((r) => r.code);
  const copy = JSON.stringify({ token, codes });
  if (!token || copy === copied || (!codes.length && !copied)) return;
  copied = copy;
  fetch('/api/me', { method: 'POST', body: copy, keepalive: true }).catch(() => (copied = null));
}

export function knownRooms() {
  try {
    const rooms = JSON.parse(store.get('rooms'));
    if (Array.isArray(rooms)) return rooms;
  } catch { /* Unreadable: start again. */ }
  const last = store.get('last'); // From before there was a list.
  return last ? [{ code: last, at: Date.now() }] : [];
}

function save(rooms) {
  store.set('rooms', JSON.stringify(rooms));
  store.set('last', null);
  backUp();
}

export function rememberRoom(code) {
  const rooms = knownRooms();
  if (rooms[0]?.code === code && Date.now() - rooms[0].at < 60_000) return;
  save([{ code, at: Date.now() }, ...rooms.filter((r) => r.code !== code)].slice(0, KEEP));
}

export function forgetRoom(code) {
  save(knownRooms().filter((r) => r.code !== code));
}
