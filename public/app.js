// Browser side: the connection to the room, what the player taps or drags, and redrawing.

import { clearRibbon, nudge, ribbon, toast } from './announce.js';
import { bubble, clearBubbles, placeBubbles } from './bubbles.js';
import { Hand } from './hand.js';
import { forgetRoom, knownRooms, myToken, rememberRoom } from './identity.js';
import {
  after, afterDraw, beforeDraw, celebrate, finishMotion, holdDiscard, motionOn, playLast, releasedAt, returnHeld,
} from './motion.js';
import { drift } from './season.js';
import { applySettings, changeSetting, hasPickedTheme, settings } from './settings.js';
import { store } from './store.js';
import {
  gamesList, homeView, inviteView, lobbyView, resultsView, sheetView, startedView, tableView, timeName, wayOut,
} from './views.js';

const app = document.getElementById('app');
const dialog = document.getElementById('sheet');

const ui = {
  screen: 'home', // home | connecting | invite | started | room
  code: null,
  view: null,
  hand: new Hand(),
  selected: new Set(),
  sheet: null,
  emojis: false, // choosing one to send
  error: '',
  notice: '',
  busy: false,
  seen: null, // number of the last game event already shown
  shown: null, // which phase of the game is on the page
  ending: false, // the round's last discard is still landing
  limit: null, // { seconds, sent }: a turn limit we've picked that the room doesn't have yet
  late: false, // the turn timer has played for us and we haven't said so yet
  told: null, // { out, turn }: which round's going out, and which turn of ours, we've announced
  called: null, // the turn of ours whose ribbon has come up
  warned: null, // the turn of ours we've been told is nearly out of time
  clockEnds: 0, // when the current turn runs out of time
  seats: [],
  players: [],
  games: [], // for the list on the home page
  allGames: false,
};

/* ---------- Connection ---------- */

const net = { ws: null, retry: 0, timer: null, awaitingPong: null, name: null, seat: null };

function connect(code, { name = null, seat = null } = {}) {
  ui.code = code;
  net.name = name;
  net.seat = seat; // our own, to sit back down in after the host removed us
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
  shared = null;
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

async function hello() {
  const { ws } = net;
  const token = await myToken();
  if (net.ws === ws && online()) ws.send(JSON.stringify({ type: 'hello', token, name: net.name, seat: net.seat }));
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
let lastPing = Date.now();
setInterval(() => {
  const asleep = Date.now() - lastPing > 40_000;
  lastPing = Date.now();
  if (asleep) wake();
  ping();
}, 20000);

/** Back at this page. If it's still connected, say so: the answer catches us up on the game. */
function wake() {
  if (document.visibilityState !== 'visible') return;
  if (ui.screen === 'home') return loadGames();
  if (!ui.code) return;
  if (!online()) return openSocket();
  ping();
  if (ui.screen === 'room') net.ws.send(JSON.stringify({ type: 'here' }));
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
  if (message.type === 'emoji') return hear(message); // Nothing in the game has changed.
  ui.busy = false;
  switch (message.type) {
    case 'state':
      enterRoom(message.view);
      break;
    case 'watch':
      if (ui.view?.watch) ui.view.watch = message.watch;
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
      ui.limit = null;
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
  sendTimer();
  render();
}

function hear({ who, emoji }) {
  const player = ui.view?.players.find((p) => p.id === who);
  if (player && settings.emojis) bubble({ id: who, name: who === ui.view.you ? 'You' : player.name, emoji });
}

function enterRoom(view) {
  const before = ui.view;
  ui.screen = 'room';
  ui.view = view;
  if (view.clock) ui.clockEnds = Date.now() + view.clock.left;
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

  document.title = view.turn === view.you ? 'Your turn! · Wild Court' : 'Wild Court';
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
  ui.screen = 'home';
  finishMotion();
  clearBubbles();
  Object.assign(ui, {
    view: null, seen: null, told: null, called: null, warned: null, late: false, limit: null, ending: false,
    sheet: null, emojis: false, error, notice, leaving: false, busy: false,
  });
  ui.selected.clear();
  document.title = 'Wild Court';
  history.replaceState(null, '', location.pathname);
  loadGames();
}

/** Look up how each of our games is getting on, then fill in the list. */
async function loadGames() {
  ui.games = knownRooms().map((room) => ({ ...room, ...ui.games.find((g) => g.code === room.code) }));
  const token = await myToken();
  const rooms = knownRooms(); // Read again, in case the spare copy brought some back.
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

/** What has happened since the last redraw. */
function newEvents() {
  const { log } = ui.view;
  const { seen } = ui;
  ui.seen = log.at(-1)?.n ?? 0;
  return seen === null ? [] : log.filter((e) => e.n > seen);
}

/** The part of it to animate. */
function toAnimate(events) {
  if (!motionOn()) return [];
  const dealt = events.findLastIndex((e) => e.what === 'dealt');
  const recent = events.slice(Math.max(0, dealt));
  // Back after a while away: just show the table. Dealing takes a while itself, so less can follow it.
  return recent.length > (dealt < 0 ? 6 : 3) ? [] : recent;
}

/* ---------- Big news ---------- */

/**
 * Someone going out, and the start of our turn, each get a ribbon: once, after any cards
 * have landed. While the page is hidden that waits, since coming back to it always brings
 * the latest state, and so another redraw.
 */
function announce(wait) {
  const { view } = ui;
  const round = `${view.game}/${view.round}`;
  const { turnCount } = view;
  ui.told ??= { out: view.outBy && round };
  if (document.hidden) return;
  const out = view.outBy && ui.told.out !== round;
  const turn = view.turn === view.you && ui.told.turn !== turnCount;
  if (!out && !turn) return;
  if (out) ui.told.out = round;
  if (turn) ui.told.turn = turnCount;
  after(wait, () => {
    if (ui.shown !== 'playing' || ui.screen !== 'room') return;
    if (document.hidden) { // Since just now, so it still has to be told.
      if (out) ui.told.out = null;
      if (turn) ui.told.turn = null;
      return;
    }
    const ours = turn && myTurn() === turnCount;
    if (ours) {
      ui.called = turnCount;
      frame();
      nudge('turn');
    }
    if (out) callOut();
    else if (ours) ribbon(ui.view.outBy ? 'Your last turn!' : 'Your turn!', { look: 'turn', time: 2000 });
  });
}

/** The number of this turn if it's ours, or null. */
const myTurn = () => (ui.view?.phase === 'playing' && ui.view.turn === ui.view.you ? ui.view.turnCount : null);

function callOut() {
  const { outBy, players, turn, you } = ui.view;
  if (!outBy) return;
  const me = players.find((p) => p.id === you);
  const stillIn = me.id !== outBy && !me.gone;
  const strip = app.querySelector('.players')?.getBoundingClientRect();
  celebrate(outBy === you ? null : outBy);
  ribbon(`${outBy === you ? 'You' : players.find((p) => p.id === outBy).name} went out!`, {
    look: 'out',
    note: turn === you ? 'This is your last turn.' : stillIn ? 'You get one last turn.' : 'Everyone else gets one last turn.',
    top: strip ? Math.max(0, strip.bottom) : 0, // under the names, so theirs stays in sight
    time: 3000,
  });
}

/** The edge of the screen glows for as long as it's our turn. */
function frame() {
  const turn = ui.shown === 'playing' ? myTurn() : null;
  document.body.classList.toggle('your-turn', turn !== null && turn === ui.called);
}

/** If the turn timer played for us, say so once we're looking, or our cards seem to change by themselves. */
function tellLate(events) {
  ui.late ||= events.some((e) => e.what === 'auto' && e.late && e.who === ui.view.you);
  if (!ui.late || document.hidden) return;
  ui.late = false;
  toast('Time’s up! The computer played that turn for you.');
}

/* ---------- Turn timer ---------- */

function tick() {
  const clock = app.querySelector('.clock b')?.parentElement;
  if (!clock || !ui.view?.clock) return; // The table can stay up for a moment after its game has moved on.
  const { total } = ui.view.clock;
  // It starts with a little extra while the cards are dealt, which isn't worth showing.
  const left = Math.min(total, Math.max(0, ui.clockEnds - Date.now()));
  const low = left <= Math.min(10_000, total / 3);
  const seconds = Math.ceil(left / 1000);
  clock.querySelector('b').textContent = `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`;
  clock.style.setProperty('--left', left / total);
  clock.classList.toggle('low', low);
  if (low && myTurn() && ui.warned !== myTurn() && !document.hidden) {
    ui.warned = myTurn();
    nudge('hurry');
  }
}
setInterval(tick, 200);

/** Pick a limit for the room. It shows here at once. */
function setTimer(seconds) {
  if (seconds) changeSetting('timer', seconds);
  ui.limit = { seconds, sent: false };
  sendTimer();
}

/** Called again after every message, since news already on its way can still have an older limit. */
function sendTimer() {
  const { limit, view } = ui;
  if (!limit) return;
  if (ui.screen !== 'room' || view.phase !== 'lobby' || (limit.sent && view.options.timer === limit.seconds)) ui.limit = null;
  else if (online() && !ui.busy) limit.sent = send({ type: 'setTimer', seconds: limit.seconds });
}

/* ---------- Showing how our cards are arranged ---------- */

let shared = null; // what we last sent
let sharing = null;

/**
 * Tell the server how we have our cards, but only when it makes a difference: once someone
 * is out, for the players who are done and watching, and with a turn timer and no helper,
 * since running out of time then plays our own sets.
 */
function shareLayout() {
  sharing ??= setTimeout(() => {
    sharing = null;
    const { hand, selected, view } = ui;
    if (ui.screen !== 'room' || view.phase !== 'playing' || !view.hand.length || !online()) return;
    if (!view.outBy && (!view.options.timer || view.options.helper)) return;
    const layout = JSON.stringify({ type: 'arrange', groups: hand.groups, loose: hand.loose, picked: [...selected] });
    if (shared === hand.key + layout) return;
    shared = hand.key + layout;
    net.ws.send(layout);
  }, 150);
}

/* ---------- Drawing ---------- */

let pointerDown = false; // dragging or tapping a card
let pressing = null; // on any other control: a timer, since phones don't always say when a finger lifts
let renderWaiting = false;

/** While something is being pressed or slid, leave it where it is. */
function press(ms = 4000) {
  clearTimeout(pressing);
  pressing = setTimeout(release, ms);
}
/** The press is over, so redraw after whatever comes of it. */
function release() {
  clearTimeout(pressing);
  pressing = null;
  setTimeout(() => renderWaiting && render());
}
document.addEventListener('pointerdown', ({ target }) => {
  const control = target.closest?.('button, label, input');
  if (control && !control.disabled && !control.dataset.card) press();
});
// iPhones send the click a moment after the finger lifts, and not at all if the button has been replaced by then.
document.addEventListener('pointerup', () => pressing && press(300));
document.addEventListener('click', release, true);
document.addEventListener('pointercancel', release);

/** Finds the same button again after a redraw, so keyboard users keep their place. */
function selectorFor(el) {
  return ['card', 'do', 'change', 'name', 'value', 'type', 'by', 'from', 'group', 'sheet', 'id', 'code']
    .filter((key) => el.dataset[key])
    .map((key) => `[data-${key}="${CSS.escape(el.dataset[key])}"]`)
    .join('');
}

// Offer the color schemes up front until this browser has picked one. Decided once
// per visit, so the picker doesn't vanish at the first tap.
const pickTheme = !hasPickedTheme;

function render() {
  // Redrawing mid-tap would pull the card out from under the player's finger.
  if (pointerDown || pressing) {
    renderWaiting = true;
    return;
  }
  renderWaiting = false;
  drift(settings.theme);
  if (ui.ending) return;
  const inGame = ui.screen === 'room' && ui.view.phase !== 'lobby';
  const news = ui.screen === 'room' ? newEvents() : [];
  const events = toAnimate(news);
  tellLate(news);
  if (inGame && ui.view.phase !== 'playing' && ui.shown === 'playing' && events.some((e) => e.what === 'discarded')) {
    // Let the last discard land before the results take over.
    ui.ending = true;
    frame();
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
  else if (ui.screen === 'started') html = startedView({ code: ui.code, seats: ui.seats });
  else if (ui.view.phase === 'lobby') html = lobbyView(ui.view, ui.limit?.seconds, ui.emojis);
  else if (ui.view.phase === 'playing') html = tableView(ui.view, ui.hand, ui);
  else html = resultsView(ui.view, ui.emojis);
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
  tick();
  frame();
  renderSheet();
  if (ui.shown === 'playing') {
    announce(afterDraw(ui.view, events, was));
    shareLayout();
  } else {
    finishMotion();
    clearRibbon();
  }
  placeBubbles();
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
  dialog.querySelector('.sheet').innerHTML = html;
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

/* ---------- Emojis ---------- */

let tappedEmoji = -Infinity; // when one was last tapped

function putEmojisAway() {
  ui.emojis = false;
  const button = app.querySelector('[data-do="emojis"]');
  if (button?.parentElement.contains(document.activeElement)) button.focus({ preventScroll: true });
  button?.setAttribute('aria-expanded', 'false');
  app.querySelector('.emojis')?.remove();
}
// A tap anywhere else puts them away and still does its own job, so the page mustn't be redrawn under it.
document.addEventListener('pointerdown', ({ target }) => {
  if (ui.emojis && !target.closest?.('.chat')) putEmojisAway();
}, true);
document.addEventListener('keydown', ({ key }) => {
  if (ui.emojis && key === 'Escape') putEmojisAway();
});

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
  emojis: () => (ui.emojis = !ui.emojis),
  emoji({ value }) {
    putEmojisAway();
    if (online()) net.ws.send(JSON.stringify({ type: 'emoji', emoji: value }));
    else toast('Reconnecting. Try again in a moment.');
  },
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
  rejoin({ id }) {
    net.seat = id;
    hello();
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
  const chatting = event.target.closest('.chat');
  if (ui.ending && !chatting) return;
  // Tapping an emoji over and over mustn't play whatever was underneath.
  if (!chatting && event.timeStamp - tappedEmoji < 400) return (tappedEmoji = event.timeStamp);
  const card = event.target.closest('[data-card]');
  if (card) {
    if (!drag.suppressClick) pick(card.dataset.card);
    return;
  }
  const button = event.target.closest('[data-do]');
  if (!button || button.disabled) return;
  if (button.dataset.do === 'emoji') tappedEmoji = event.timeStamp;
  handlers[button.dataset.do]?.(button.dataset);
  if (ui.screen === 'room') saveHand();
  render();
});

document.addEventListener('change', ({ target }) => {
  const { change } = target.dataset;
  if (change === 'helper') send({ type: 'setHelper', on: target.checked });
  if (change === 'timerOn') setTimer(target.checked ? settings.timer : 0);
  if (change === 'timer') setTimer(Number(target.value));
  if (['animations', 'buzz', 'ding', 'emojis'].includes(change)) changeSetting(change, target.checked);
  if (change === 'buzz' || change === 'ding') nudge('turn'); // a sample, if it's on now
  if (['timerOn', 'timer', 'emojis'].includes(change)) {
    release();
    render();
  }
});

document.addEventListener('input', ({ target }) => {
  if (target.name === 'code') target.value = target.value.toUpperCase().replace(/[^A-Z]/g, '');
  if (target.dataset.change === 'timer') {
    press();
    const time = timeName(Number(target.value));
    target.closest('.limit').querySelector('output').textContent = time;
    target.setAttribute('aria-valuetext', time);
    target.style.setProperty('--at', (target.value - target.min) / (target.max - target.min));
  }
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
