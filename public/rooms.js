// Which rooms this browser has played in, newest first, for the list of games on the
// home page. How each game is going comes from the server.

import { store } from './store.js';

const KEEP = 12; // as many as the server will look up at once

export function knownRooms() {
  try {
    const rooms = JSON.parse(store.get('rooms'));
    if (Array.isArray(rooms)) return rooms;
  } catch { /* Unreadable: start again. */ }
  const last = store.get('last'); // From before there was a list.
  return last ? [{ code: last, at: Date.now() }] : [];
}

const save = (rooms) => {
  store.set('rooms', JSON.stringify(rooms));
  store.set('last', null);
};

export function rememberRoom(code) {
  const rooms = knownRooms();
  if (rooms[0]?.code === code && Date.now() - rooms[0].at < 60_000) return;
  save([{ code, at: Date.now() }, ...rooms.filter((r) => r.code !== code)].slice(0, KEEP));
}

export function forgetRoom(code) {
  save(knownRooms().filter((r) => r.code !== code));
}
