// Browser side: the connection to the room, what the player taps or drags, and redrawing.

import { Hand } from './hand.js';
import {
  afterDraw, beforeDraw, finishMotion, holdDiscard, motionOn, playLast, releasedAt, returnHeld,
} from './motion.js';
import { applySettings, changeSetting, hasPickedTheme, settings } from './settings.js';
import { forgetRoom, knownRooms, rememberRoom } from './rooms.js';
import { store } from './store.js';
import {
  askBanner, askingView, gamesList, homeView, inviteView, lobbyView, resultsView, sheetView, startedView, tableView, wayOut,
} from './views.js';

const app = document.getElementById('app');
const dialog = document.getElementById('sheet');
const toastBox = document.getElementById('toast');

/** A secret that identifies this browser, so a refresh gets the same seat back. */
function deviceToken() {
  let token = store.get('token');
  if (!token) {
    token = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
    store.set('token', token);
  }
  return token;
}
const token = deviceToken();

const ui = {
  screen: 'home', // home | connecting | invite | started | room
  code: null,
  view: null,
  hand: new Hand(),
  selected: new Set(),
  sheet: null,
  error: '',
  notice: '',
  busy: false,
  seen: null, // number of the last game event already shown
  shown: null, // which phase of the game is on the page
  ending: false, // the round's last discard is still landing
  seats: [],
  players: [],
  asking: null, // whose seat we've asked for, and who can say yes
  games: [], // for the list on the home page
  allGames: false,
};

/* ---------- Connection ---------- */

const net = { ws: null, retry: 0, timer: null, awaitingPong: null, name: null, seat: null };

function connect(code, { name = null, seat = null } = {}) {
  ui.code = code;
  net.name = name;
  net.seat = seat; // to take back a seat we left
  net.retry = 0;
  openSocket();
}

function openSocket() {
  clearTimeout(net.timer);
  clearTimeout(net.awaitingPong);
  net.awaitingPong = null;
  const old = net.ws;
  net.ws = null;
  old?.close();
  const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/api/rooms/${ui.code}/ws`);
  net.ws = ws;
  ws.onopen = () => hello();
  ws.onmessage = ({ data }) => {
    if (net.ws !== ws) return;
    clearTimeout(net.awaitingPong);
    net.awaitingPong = null;
    if (data !== 'pong') receive(JSON.parse(data));
  };
  ws.onclose = () => {
    if (net.ws !== ws) return;
    net.ws = null;
    ui.busy = false;
    net.timer = setTimeout(openSocket, Math.min(8000, 500 * 2 ** net.retry++));
    render();
  };
}

function hello() {
  net.ws?.send(JSON.stringify({ type: 'hello', token, name: net.name, seat: net.seat }));
}

function disconnect() {
  clearTimeout(net.timer);
  clearTimeout(net.awaitingPong);
  const { ws } = net;
  net.ws = null;
  ws?.close();
}

const online = () => net.ws?.readyState === WebSocket.OPEN;

/** Phones drop connections without saying so, so check that the room still answers. */
function ping() {
  if (!online() || net.awaitingPong) return;
  net.ws.send('ping');
  net.awaitingPong = setTimeout(openSocket, 6000);
}
setInterval(ping, 20000);
function wake() {
  if (document.visibilityState !== 'visible') return;
  if (ui.screen === 'home') return loadGames();
  if (!ui.code) return;
  if (online()) ping();
  else openSocket();
}
document.addEventListener('visibilitychange', wake);
window.addEventListener('online', wake);

function send(action) {
  if (!online()) return toast('Reconnecting. Try again in a moment.');
  if (ui.busy) return false;
  ui.busy = true;
  setTimeout(() => (ui.busy = false), 1500);
  net.ws.send(JSON.stringify({ type: 'act', action }));
  return true;
}

function receive(message) {
  net.retry = 0;
  ui.busy = false;
  switch (message.type) {
    case 'state':
      enterRoom(message.view);
      break;
    case 'needName':
      ui.screen = 'invite';
      ui.players = message.players;
      break;
    case 'started':
      ui.screen = 'started';
      ui.seats = message.seats;
      net.seat = null;
      break;
    case 'asking':
      ui.screen = 'asking';
      ui.asking = message;
      break;
    case 'refused':
      net.seat = null;
      toast('You weren’t let into that seat.');
      hello(); // Back to the choice of seats.
      return;
    case 'noRoom':
      forgetRoom(ui.code);
      goHome(`There’s no room ${ui.code}. Check the code and try again.`);
      break;
    case 'removed':
      if (ui.leaving || ui.view?.phase === 'lobby') {
        forgetRoom(ui.code); // No seat to come back to.
        goHome(ui.leaving ? '' : 'You’re no longer in that room.');
      } else goHome('', 'The host took you out of that game, but you can rejoin it here.');
      break;
    case 'error':
      returnHeld();
      if (ui.screen === 'room') toast(message.message);
      else {
        // Refused while joining, e.g. the name is taken.
        ui.error = message.message;
        net.name = null;
        if (ui.screen === 'connecting') ui.screen = 'invite';
        if (net.seat) { net.seat = null; hello(); toast(message.message); }
      }
      break;
  }
  render();
}

function enterRoom(view) {
  const before = ui.view;
  ui.screen = 'room';
  ui.view = view;
  ui.error = '';
  net.name = null;
  net.seat = null;
  rememberRoom(view.code);
  if (new URLSearchParams(location.search).get('room') !== view.code) history.replaceState(null, '', `?room=${view.code}`);

  const key = `${view.code}/${view.game}/${view.round}`;
  if (ui.hand.key !== key) {
    const saved = JSON.parse(store.get('hand') ?? 'null');
    ui.hand = new Hand(saved?.key === key ? saved : undefined);
  }
  ui.hand.sync(key, view.hand);
  saveHand();
  ui.selected = new Set([...ui.selected].filter((c) => view.hand.includes(c)));

  const myTurn = view.turn === view.you;
  document.title = myTurn ? 'Your turn! · Wild Court' : 'Wild Court';
  if (myTurn && before && before.turn !== view.you) {
    try { navigator.vibrate?.(60); } catch { /* Not supported. */ }
  }
  if (before && before.phase !== view.phase) {
    if (ui.sheet?.name !== 'rules') ui.sheet = null;
    scrollTo(0, 0);
  }
}

function saveHand() {
  store.set('hand', JSON.stringify(ui.hand));
}

function goHome(error = '', notice = '') {
  disconnect();
  finishMotion();
  Object.assign(ui, { screen: 'home', view: null, seen: null, ending: false, sheet: null, error, notice, leaving: false, busy: false });
  ui.selected.clear();
  document.title = 'Wild Court';
  history.replaceState(null, '', location.pathname);
  loadGames();
}

/** Look up how each of our games is getting on, then fill in the list. */
async function loadGames() {
  const rooms = knownRooms();
  ui.games = rooms.map((room) => ({ ...room, ...ui.games.find((g) => g.code === room.code) }));
  if (!rooms.length) return;
  let answer = null;
  try {
    const response = await fetch('/api/games', { method: 'POST', body: JSON.stringify({ token, codes: rooms.map((r) => r.code) }) });
    if (response.ok) answer = await response.json();
  } catch { /* Offline: the list still works as links. */ }
  answer?.expired.forEach(forgetRoom);
  ui.games = knownRooms().map((room) => ({ ...room, info: answer?.games.find((g) => g.code === room.code), failed: !answer }));
  // Only the list is redrawn, so nobody loses their place while typing their name.
  const list = app.querySelector('.games');
  if (ui.screen === 'home' && list) list.outerHTML = gamesList(ui.games, ui.allGames);
}

/* ---------- Drawing the page ---------- */

/** What has happened since the last redraw, for animating. */
function newEvents() {
  const { view } = ui;
  const latest = view.log.at(-1)?.n ?? 0;
  const seen = ui.seen;
  ui.seen = latest;
  if (seen === null || !motionOn()) return [];
  const events = view.log.filter((e) => e.n > seen);
  const dealt = events.findLastIndex((e) => e.what === 'dealt');
  if (dealt >= 0) return events.slice(dealt);
  return events.length > 6 ? [] : events; // Back after a while away: just show the table.
}

let pointerDown = false;
let renderWaiting = false;

/** Finds the same button again after a redraw, so keyboard users keep their place. */
function selectorFor(el) {
  return ['card', 'do', 'name', 'value', 'type', 'by', 'from', 'group', 'sheet', 'id', 'code']
    .filter((key) => el.dataset[key])
    .map((key) => `[data-${key}="${CSS.escape(el.dataset[key])}"]`)
    .join('');
}

// Offer the color schemes up front until this browser has picked one. Decided once
// per visit, so the picker doesn't vanish at the first tap.
const pickTheme = !hasPickedTheme;

function render() {
  // Redrawing mid-tap would pull the card out from under the player's finger.
  if (pointerDown) {
    renderWaiting = true;
    return;
  }
  renderWaiting = false;
  if (ui.ending) return;
  const inGame = ui.screen === 'room' && ui.view.phase !== 'lobby';
  const events = ui.screen === 'room' ? newEvents() : [];
  if (inGame && ui.view.phase !== 'playing' && ui.shown === 'playing' && events.some((e) => e.what === 'discarded')) {
    // Let the last discard land before the results take over.
    ui.ending = true;
    playLast(ui.view, events, () => {
      ui.ending = false;
      render();
    });
    return;
  }
  const was = beforeDraw();
  const focused = app.contains(document.activeElement) ? selectorFor(document.activeElement) : null;
  const typed = Object.fromEntries([...app.querySelectorAll('input[name]')].map((i) => [i.name, i.value]));
  const name = typed.name ?? store.get('name') ?? '';

  let html;
  if (ui.screen === 'home') {
    html = homeView({ name, error: ui.error, notice: ui.notice, code: typed.code ?? '', games: gamesList(ui.games, ui.allGames), busy: ui.busy, pickTheme });
  } else if (ui.screen === 'connecting') html = '<main class="home"><p class="lede">Finding the room…</p><p class="links"><button class="link" data-do="home">Main menu</button></p></main>';
  else if (ui.screen === 'invite') html = inviteView({ code: ui.code, name, error: ui.error, players: ui.players, pickTheme });
  else if (ui.screen === 'asking') html = askingView({ code: ui.code, ...ui.asking });
  else if (ui.screen === 'started') html = startedView({ code: ui.code, seats: ui.seats });
  else if (ui.view.phase === 'lobby') html = lobbyView(ui.view);
  else if (ui.view.phase === 'playing') html = tableView(ui.view, ui.hand, ui);
  else html = resultsView(ui.view);
  if (ui.screen === 'room') html = askBanner(ui.view.asks) + html;
  if (ui.screen !== 'home' && !online()) html += '<div class="offline" role="status">Reconnecting…</div>';

  const strip = app.querySelector('.players')?.scrollLeft;
  app.innerHTML = html;
  const players = app.querySelector('.players');
  if (players) {
    players.scrollLeft = strip ?? 0;
    // Bring whoever is playing into sight when the turn moves on.
    const playing = players.querySelector('.turn');
    if (playing && ui.shownTurn !== ui.view.turn) {
      players.scrollLeft = playing.offsetLeft - (players.clientWidth - playing.offsetWidth) / 2;
    }
    ui.shownTurn = ui.view.turn;
  }
  if (focused) app.querySelector(focused)?.focus({ preventScroll: true });
  ui.shown = ui.screen === 'room' ? ui.view.phase : null;
  if (ui.shown === 'playing') afterDraw(ui.view, events, was);
  else finishMotion();
  renderSheet();
}

function renderSheet() {
  const html = ui.sheet && sheetView(ui.sheet, ui.view);
  if (!html) {
    ui.sheet = null;
    if (dialog.open) dialog.close();
    return;
  }
  const scroll = dialog.querySelector('.sheet-body')?.scrollTop ?? 0;
  const same = dialog.dataset.name === ui.sheet.name;
  const focused = same && dialog.contains(document.activeElement) ? selectorFor(document.activeElement) : null;
  dialog.dataset.name = ui.sheet.name;
  dialog.innerHTML = html;
  if (!dialog.open) dialog.showModal();
  // "Are you sure?" and what it means are at the bottom.
  if (same) dialog.querySelector('.sheet-body').scrollTop = ui.sheet.confirm ? 1e6 : scroll;
  if (focused) dialog.querySelector(focused)?.focus({ preventScroll: true });
}
dialog.addEventListener('close', () => {
  if (!dialog.open) ui.sheet = null;
});
dialog.addEventListener('click', (e) => {
  if (e.target === dialog) dialog.close(); // tapped outside the sheet
});

let toastTimer;
function toast(text) {
  // A modal dialog covers everything outside it, so show the message on top of it.
  (dialog.open ? dialog : document.body).append(toastBox);
  toastBox.textContent = text;
  toastBox.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => toastBox.classList.remove('show'), 3200);
}

/* ---------- Taps and forms ---------- */

function discard(card, goOut = false) {
  const plan = ui.hand.planFor(card, ui.view.round, ui.view.options.helper);
  const laying = goOut || ui.view.outBy;
  return send({ type: 'discard', card, goOut, melds: laying ? plan.melds : [] });
}

async function share() {
  const url = `${location.origin}${location.pathname}?room=${ui.code}`;
  if (navigator.share) {
    try {
      await navigator.share({ title: 'Wild Court', text: `Join my Wild Court game. Room code: ${ui.code}`, url });
      return;
    } catch (error) {
      if (error.name === 'AbortError') return;
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    toast('Invite link copied.');
  } catch {
    toast(url);
  }
}

const handlers = {
  sheet: ({ sheet, id }) => (ui.sheet = { name: sheet, id }),
  close: () => (ui.sheet = null),
  setting: ({ name, value }) => changeSetting(name, value),
  watch: () => changeSetting('watch', !settings.watch),
  confirm: ({ type }) => (ui.sheet.confirm = type),
  share,
  home: () => goHome(),
  open({ code, seat }) {
    ui.error = '';
    ui.screen = 'connecting';
    connect(code, { seat });
  },
  allGames: () => (ui.allGames = true),
  retry: () => hello(),
  claim({ id }) {
    net.seat = id;
    hello();
  },
  notMe() {
    net.seat = null;
    ui.screen = 'connecting';
    openSocket();
  },
  answer({ id, yes }) {
    if (online()) net.ws.send(JSON.stringify({ type: 'answer', id, yes: !!yes }));
  },
  act({ type, id }) {
    if (type === 'leave') ui.leaving = true;
    ui.sheet = null;
    send({ type, playerId: id });
  },
  draw: ({ from }) => send({ type: 'draw', from }),
  discard: () => discard([...ui.selected][0]),
  goOut: () => discard([...ui.selected][0], true),
  group() {
    ui.hand.makeGroup([...ui.selected]);
    ui.selected.clear();
  },
  ungroup() {
    ui.hand.place([...ui.selected].filter((c) => ui.hand.groupOf(c) >= 0), -1);
    ui.selected.clear();
  },
  add({ group }) {
    ui.hand.place([...ui.selected], Number(group));
    ui.selected.clear();
  },
  sort: ({ by }) => ui.hand.sortLoose(by, ui.view.round),
  arrange() {
    ui.hand.useBest(ui.view.round);
    ui.selected.clear();
  },
  showOut() {
    const plan = wayOut(ui.view);
    ui.hand.use({ melds: plan.melds, dead: [plan.card] });
    ui.selected = new Set([plan.card]);
  },
};

function pick(id) {
  if (!ui.selected.delete(id)) ui.selected.add(id);
  render();
}

// Touches on your own cards are handled entirely here. Left to itself, the browser
// treats a drag as a scroll and then ignores the next quick tap anywhere on the page.
const touchedCard = (event) => event.target.closest?.('.hand [data-card]');
document.addEventListener('touchstart', (event) => {
  if (touchedCard(event)) event.preventDefault();
}, { passive: false });
document.addEventListener('touchend', (event) => {
  const card = touchedCard(event);
  if (card && !drag.suppressClick) pick(card.dataset.card);
});

document.addEventListener('click', (event) => {
  if (ui.ending) return;
  const card = event.target.closest('[data-card]');
  if (card) {
    if (!drag.suppressClick) pick(card.dataset.card);
    return;
  }
  const button = event.target.closest('[data-do]');
  if (!button || button.disabled) return;
  handlers[button.dataset.do]?.(button.dataset);
  if (ui.screen === 'room') saveHand();
  render();
});

document.addEventListener('change', (event) => {
  const { change } = event.target.dataset;
  if (change === 'helper') send({ type: 'setHelper', on: event.target.checked });
  if (change === 'animations') changeSetting('animations', event.target.checked);
});

document.addEventListener('input', (event) => {
  if (event.target.name === 'code') event.target.value = event.target.value.toUpperCase().replace(/[^A-Z]/g, '');
});

document.addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target;
  const name = form.elements.name.value.trim();
  const fail = (message, field) => {
    ui.error = message;
    render();
    app.querySelector(`input[name="${field}"]`)?.focus();
  };
  if (!name) return fail('Enter your name first.', 'name');
  store.set('name', name);
  // Going ahead with the colors on screen counts as picking them.
  if (pickTheme) changeSetting('theme', settings.theme);
  ui.error = '';

  if (form.dataset.form === 'name') {
    net.name = name;
    if (online()) hello();
    return;
  }
  // Pressing Enter in the code box should join, not start a new room.
  const typedCode = form.elements.code.value;
  const join = event.submitter?.value === 'join' || (document.activeElement?.name === 'code' && typedCode);
  if (join) {
    if (typedCode.length !== 4) return fail('Room codes are four letters.', 'code');
    ui.screen = 'connecting';
    connect(typedCode, { name });
    return render();
  }
  ui.busy = true;
  render();
  try {
    const response = await fetch('/api/rooms', { method: 'POST' });
    const { code, error } = await response.json();
    if (!code) throw new Error(error);
    ui.screen = 'connecting';
    connect(code, { name });
  } catch (error) {
    ui.busy = false;
    ui.error = error.message || 'Couldn’t reach the server. Try again.';
  }
  render();
});

/* ---------- Dragging cards ---------- */

const drag = { cards: null, start: null, ghost: null, target: null, suppressClick: false };

document.addEventListener('pointerdown', (event) => {
  drag.suppressClick = false;
  const card = event.target.closest?.('.hand [data-card]');
  if (!card || event.button !== 0 || !event.isPrimary) return;
  pointerDown = true;
  drag.start = { x: event.clientX, y: event.clientY, id: event.pointerId, card };
});

document.addEventListener('pointermove', (event) => {
  if (!drag.start || event.pointerId !== drag.start.id) return;
  if (!drag.cards) {
    if (Math.hypot(event.clientX - drag.start.x, event.clientY - drag.start.y) < 8) return;
    beginDrag();
  }
  drag.ghost.style.translate = `${event.clientX}px ${event.clientY}px`;
  showDropTarget(findDropTarget(event.clientX, event.clientY));
});

function beginDrag() {
  const { card } = drag.start;
  const id = card.dataset.card;
  // Dragging a picked card brings the other picked cards along.
  drag.cards = ui.selected.has(id) ? [...ui.selected] : [id];
  drag.suppressClick = true;
  drag.ghost = document.createElement('div');
  drag.ghost.className = 'ghost';
  drag.ghost.style.setProperty('--w', `${card.offsetWidth}px`);
  for (const c of drag.cards) {
    const el = app.querySelector(`[data-card="${c}"]`);
    const copy = el.cloneNode(true);
    copy.removeAttribute('data-card');
    drag.ghost.append(copy);
    el.classList.add('lifted');
  }
  document.body.append(drag.ghost);
  app.querySelector('.hand')?.classList.add('dragging');
}

function findDropTarget(x, y) {
  const under = document.elementFromPoint(x, y);
  const zone = under?.closest('[data-drop]');
  if (!zone) return under?.closest('.actions') ? { group: 'new', el: under.closest('.actions') } : null;
  if (zone.dataset.drop === 'discard') return { group: 'discard', el: zone };
  const over = under.closest('[data-card]');
  let before = null;
  if (over) {
    const box = over.getBoundingClientRect();
    before = x < box.left + box.width / 2 ? over : over.nextElementSibling;
  }
  return { group: Number(zone.dataset.drop), before: before?.dataset?.card ?? null, el: zone, mark: before, end: over };
}

function showDropTarget(target) {
  for (const el of app.querySelectorAll('.drop, .drop-before, .drop-after')) el.classList.remove('drop', 'drop-before', 'drop-after');
  drag.target = target;
  target?.el.classList.add('drop');
  if (target?.mark) target.mark.classList.add('drop-before');
  else target?.end?.classList.add('drop-after');
}

function endDrag(event) {
  if (!drag.start || event.pointerId !== drag.start.id) return;
  const { cards, target } = drag;
  if (cards) releasedAt([...drag.ghost.children].map((el, i) => [cards[i], el.getBoundingClientRect()]));
  drag.ghost?.remove();
  Object.assign(drag, { cards: null, start: null, ghost: null, target: null });
  pointerDown = false;
  if (cards && target && event.type === 'pointerup') drop(cards.filter((c) => ui.view?.hand.includes(c)), target);
  // Let the click that follows this event land before redrawing.
  if (cards || renderWaiting) setTimeout(render);
}
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);

function drop(cards, target) {
  if (!cards.length) return;
  if (target.group === 'discard') {
    const { view } = ui;
    if (view.turn !== view.you) return toast('It isn’t your turn.');
    if (view.step !== 'discard') return toast('Draw a card first.');
    if (cards.length > 1) return toast('You can only discard one card.');
    ui.selected = new Set(cards);
    const plan = ui.hand.planFor(cards[0], view.round, view.options.helper);
    // If this discard would go out, leave the card picked so the player can choose.
    if ((view.outBy || plan.points > 0) && discard(cards[0])) holdDiscard(cards[0]);
    return;
  }
  if (target.group === 'new') ui.hand.makeGroup(cards);
  else ui.hand.place(cards, target.group, target.before);
  ui.selected.clear();
  saveHand();
}

/* ---------- Start ---------- */

applySettings();

const invited = new URLSearchParams(location.search).get('room')?.toUpperCase();
if (/^[A-Z]{4}$/.test(invited ?? '')) {
  ui.screen = 'connecting';
  connect(invited);
} else loadGames();
render();
