// Builds the HTML for each screen from the server's view and local UI state.

import { cardClass, cardFace, cardHtml, cardName, chip, icon, suitIcon, suitNames } from './cards.js';
import {
  FIRST_ROUND, LAST_ROUND, MAX_PLAYERS, TIMER, bestDiscard, isBook, isMeld, isRun, isWild, rankPlural,
} from './rules.js';
import { EMOJIS } from './emojis.js';
import { Hand } from './hand.js';
import { sample } from './season.js';
import { canBuzz, canDing, DECKS, settings, THEMES } from './settings.js';

export const esc = (text) =>
  String(text).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/* ---------- Settings ---------- */

const gear = (place = '') =>
  `<button class="btn small gear ${place}" data-do="sheet" data-sheet="settings" aria-label="Settings">${icon('gear')}</button>`;

/** The smiley by the gear, and the emojis to choose from while that's `open`. */
const chat = (open) => (settings.emojis ? `
  <div class="chat">
    <button class="btn small smiley" data-do="emojis" aria-label="Send an emoji" aria-expanded="${!!open}">${icon('emoji')}</button>
    ${open ? `<div class="emojis" role="group" aria-label="Emojis to send">${Object.entries(EMOJIS).map(([emoji, says]) =>
      `<button data-do="emoji" data-value="${emoji}" aria-label="${says}">${emoji}</button>`).join('')}</div>` : ''}
  </div>` : '');

/** Tiles to choose one from, each with a picture of what you'd get. */
const picker = (label, setting, choices, picture) => `
  <fieldset class="picker ${setting}s"><legend>${label}</legend><div>${Object.entries(choices).map(([id, name]) => `
    <button type="button" class="${setting}" data-do="setting" data-name="${setting}" data-value="${id}" aria-pressed="${settings[setting] === id}">
      ${picture(id)}${name}</button>`).join('')}</div>
  </fieldset>`;

const themePicker = (label) => picker(label, 'theme', THEMES, (id) => `<span class="swatch" data-theme="${id}">${sample(id)}</span>`);
const deckPicker = () => picker('Cards', 'deck', DECKS, (id) => `<span class="suits" data-deck="${id}">${[...'DHCSTX']
  .map((suit) => `<span class="s-${suit}">${suitIcon(suit, id)}</span>`).join('')}</span>`);

/* ---------- Home and lobby ---------- */

const nameField = (name) => `
  <label class="field"><span>Your name</span>
    <input name="name" value="${esc(name)}" maxlength="14" autocomplete="given-name" autocapitalize="words" required></label>`;

export function homeView({ name, error, notice, code = '', games = '', busy, pickTheme }) {
  const fan = ['T13a', 'H12a', 'S11a', 'X1', 'C10a', 'D9a'].map((c) => cardHtml(c, 0)).join('');
  return `
  <main class="home">
    ${gear('corner')}
    <div class="fan" aria-hidden="true">${fan}</div>
    <h1>Wild Court</h1>
    <p class="lede">Five suits, eleven rounds, and a new wild card every time.</p>
    ${notice ? `<p class="notice" role="alert">${esc(notice)}</p>` : ''}
    ${games}
    ${pickTheme ? themePicker('Pick your colors') : ''}
    <form data-form="enter" class="panel" novalidate>
      ${nameField(name)}
      ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
      <button class="btn primary" name="go" value="create" ${busy ? 'disabled' : ''}>Start a new room</button>
      <div class="join">
        <label class="field"><span>Room code</span>
          <input name="code" class="code-input" value="${esc(code)}" maxlength="4" autocomplete="off" autocapitalize="characters" spellcheck="false" placeholder="ABCD"></label>
        <button class="btn" name="go" value="join" ${busy ? 'disabled' : ''}>Join room</button>
      </div>
    </form>
    <p class="links">
      <button class="link" data-do="sheet" data-sheet="rules">How to play</button>
    </p>
  </main>`;
}

const SHOWN = 3; // games listed before "Show more"
const DAY = 24 * 60 * 60 * 1000;

/** The games this browser has played in, with a way back into each. */
export function gamesList(games, all) {
  const over = ({ info }) => info?.phase === 'gameOver' && !info.stopped;
  const live = ({ info }) => !info || (!over({ info }) && !info.left);
  const rows = games
    // Someone else's game now: it started again without us.
    .filter(({ info }) => !info || info.you || info.phase === 'lobby')
    // Finished games stay for a day, for another round with the same people.
    .filter((g) => !over(g) || (!g.info.left && Date.now() - g.at < DAY))
    .sort((a, b) => live(b) - live(a));
  const shown = all ? rows : rows.slice(0, SHOWN);
  return `
  <section class="games" ${rows.length ? '' : 'hidden'}>
    <h2>Your games</h2>
    <ul>${shown.map(gameRow).join('')}</ul>
    ${shown.length < rows.length ? `<button type="button" class="link" data-do="allGames">Show ${rows.length - shown.length} more</button>` : ''}
  </section>`;
}

function gameRow({ code, info, failed }) {
  const { phase, others } = info ?? {};
  const where = () => `${roundTitle(info.round)} · `;
  let state;
  if (!info) state = failed ? 'Can’t check on this one right now' : 'Checking…';
  else if (phase === 'lobby') state = 'Not started yet';
  else if (info.left) state = `${where()}Your seat is saved`;
  else if (info.stopped) state = `${where()}Paused, not enough players`;
  else if (phase === 'gameOver') state = 'Finished';
  else if (phase === 'roundEnd') state = `${where()}Ready for the next deal`;
  else state = info.myTurn ? `${where()}<b class="yours">Your turn</b>` : `${where()}${esc(info.turn)}’s turn`;
  const going = info?.you && phase !== 'lobby' && (phase !== 'gameOver' || info.stopped);
  return `
  <li><button type="button" class="game" data-do="open" data-code="${code}" ${info?.left ? `data-seat="${info.you}"` : ''}>
    <span class="who">${others?.length ? `With ${esc(listNames(others))}` : `Room ${code}`}</span>
    <span class="how">${state}</span>
    <span class="go">${going ? 'Rejoin' : 'Open'}</span>
  </button></li>`;
}

export function inviteView({ code, name, error, players, pickTheme }) {
  const here = players.length ? `${esc(listNames(players))} ${players.length === 1 ? 'is' : 'are'} here.` : 'Nobody else is here yet.';
  return `
  <main class="home">
    ${gear('corner')}
    ${codeCards(code)}
    <h1>You’re invited</h1>
    <p class="lede">${here}</p>
    ${pickTheme ? themePicker('Pick your colors') : ''}
    <form data-form="name" class="panel" novalidate>
      ${nameField(name)}
      ${error ? `<p class="error" role="alert">${esc(error)}</p>` : ''}
      <button class="btn primary">Join the game</button>
    </form>
    <p class="links"><button class="link" data-do="home">Main menu</button></p>
  </main>`;
}

/** The game started without us, or the host removed us and we can sit back down. */
export function startedView({ code, seats }) {
  const [mine] = seats;
  return `
  <main class="home">
    ${gear('corner')}
    ${codeCards(code)}
    <h1>${mine ? 'Welcome back' : 'Already dealt'}</h1>
    <p class="lede">${mine ? 'Your seat is saved.' : 'This game has started. You can join when it finishes.'}</p>
    <div class="panel stack">
      ${mine
        ? `<button class="btn primary" data-do="rejoin" data-id="${mine.id}">Rejoin as ${esc(mine.name)}</button>`
        : `<button class="btn primary" data-do="retry">Check again</button>
          <p class="saved">Already playing? Open the game in the browser you joined with. Nobody can get into your seat from anywhere else.</p>`}
    </div>
    <p class="links"><button class="link" data-do="home">Main menu</button></p>
  </main>`;
}

function codeCards(code) {
  const suits = 'THCD';
  return `<div class="code-cards" role="img" aria-label="Room code ${[...code].join(' ')}">${[...code]
    .map((letter, i) => `<span class="card s-${suits[i]}"><b>${letter}</b>${suitIcon(suits[i])}</span>`).join('')}</div>`;
}

export function listNames(names) {
  return names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`;
}

/** `limit` is the turn limit the host has just picked, if the room doesn't have it yet. */
export function lobbyView(view, limit = view.options.timer, choosing = false) {
  const host = view.host === view.you;
  const hostName = view.players.find((p) => p.id === view.host)?.name;
  const enough = view.players.length >= 2;
  return `
  <main class="home lobby">
    <div class="corner">${chat(choosing)}${gear()}</div>
    ${codeCards(view.code)}
    <p class="lede">Share this code, or send the link.</p>
    <button class="btn" data-do="share">Share invite link</button>
    <section class="panel">
      <h2>At the table <small>${view.players.length} of ${MAX_PLAYERS}</small></h2>
      <ul class="seats">${view.players.map((p) => `
        <li class="${p.connected ? '' : 'away'}">
          <span data-who="${p.id}">${esc(p.name)}${p.id === view.you ? ' <small>you</small>' : ''}${p.id === view.host ? ' <small>host</small>' : ''}${p.bot ? ' <small>computer</small>' : ''}${p.connected ? '' : ' <small>away</small>'}</span>
          ${host && p.id !== view.you ? `<button class="link" data-do="act" data-type="remove" data-id="${p.id}" aria-label="Remove ${esc(p.name)}">Remove</button>` : ''}
        </li>`).join('')}
      </ul>
      ${host && view.players.length < MAX_PLAYERS ? '<button class="btn" data-do="act" data-type="addBot">Add a computer player</button>' : ''}
      <label class="switch">
        <input type="checkbox" data-change="helper" ${view.options.helper ? 'checked' : ''} ${host ? '' : 'disabled'}>
        <span><b>Hand helper</b> Finds your best sets and tells you when you can go out.</span>
      </label>
      ${turnTimer(limit, host)}
      ${host
        ? `<button class="btn primary" data-do="act" data-type="start" ${enough ? '' : 'disabled'}>${enough ? 'Deal the first hand' : 'You need one more player'}</button>`
        : `<p class="wait">Waiting for ${esc(hostName)} to deal.</p>`}
    </section>
    <p class="links">
      <button class="link" data-do="sheet" data-sheet="rules">How to play</button>
      <button class="link" data-do="act" data-type="leave">Leave room</button>
    </p>
  </main>`;
}

function turnTimer(seconds, host) {
  const time = `<span>Time for each turn <output>${timeName(seconds)}</output></span>`;
  return `
  <div class="timer">
    <label class="switch">
      <input type="checkbox" data-change="timerOn" ${seconds ? 'checked' : ''} ${host ? '' : 'disabled'}>
      <span><b>Turn timer</b> If someone runs out of time, the computer plays that turn.</span>
    </label>
    ${!seconds ? '' : host ? `
    <label class="limit">
      ${time}
      <input type="range" data-change="timer" min="${TIMER.min}" max="${TIMER.max}" step="${TIMER.step}" value="${seconds}"
        aria-valuetext="${timeName(seconds)}" style="--at:${(seconds - TIMER.min) / (TIMER.max - TIMER.min)}">
    </label>` : `<p class="limit">${time}</p>`}
  </div>`;
}

export function timeName(seconds) {
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  if (!minutes) return plural(rest, 'second');
  return rest ? `${minutes} min ${rest} sec` : plural(minutes, 'minute');
}

/* ---------- The table ---------- */

const roundTitle = (round) => `Round ${round - FIRST_ROUND + 1} of ${LAST_ROUND - FIRST_ROUND + 1}`;

export function tableView(view, hand, ui) {
  const me = view.players.find((p) => p.id === view.you);
  const myTurn = view.turn === view.you;
  return `
  <div class="table ${myTurn ? 'my-turn' : ''} ${view.round >= 7 ? 'crowded' : ''}">
    ${topBar(view, ui.emojis)}
    ${playersStrip(view)}
    <section class="middle" aria-label="Table">
      <div class="piles">
        ${status(view)}
        <button class="pile" data-do="draw" data-from="deck" ${myTurn && view.step === 'draw' ? '' : 'disabled'}>
          <span class="card back"></span><span>Deck <small>${view.deckCount}</small></span>
        </button>
        <button class="pile" data-do="draw" data-from="discard" data-drop="discard" ${myTurn && view.step === 'draw' ? '' : 'disabled'}
          aria-label="Discard pile, top card ${view.discardTop ? cardName(view.discardTop) : 'none'}">
          ${view.discardTop ? cardHtml(view.discardTop, view.round) : '<span class="card empty"></span>'}<span>Discard</span>
        </button>
      </div>
      ${laidOut(view)}
    </section>
    ${me.back ? waitingView(me) : me.laid ? doneView(view, me) : handView(view, hand, ui)}
  </div>`;
}

function topBar(view, choosing) {
  return `
  <header class="bar">
    <h1><span>${roundTitle(view.round)}${view.outBy ? ' · Last turns' : ''}</span> ${rankPlural(view.round)} are wild</h1>
    <button class="btn small" data-do="sheet" data-sheet="scores">Scores</button>
    ${chat(choosing)}
    ${gear()}
  </header>`;
}

const here = (p) => !p.gone || p.back;

/** Everyone else, starting with whoever plays after you. */
function playersStrip(view) {
  const mine = view.players.findIndex((p) => p.id === view.you);
  const others = [...view.players.slice(mine + 1), ...view.players.slice(0, mine)].filter(here);
  return `<ol class="players">${others.map((p) => {
    const out = p.id === view.outBy;
    const note = out ? 'Out!' : !p.connected ? 'Away' : p.back ? 'Next round' : p.laid ? `+${p.laid.points}` : plural(p.cards, 'card');
    return `<li><button class="player ${out ? 'out' : ''} ${p.id === view.turn ? 'turn' : ''} ${p.connected ? '' : 'away'}" data-do="sheet" data-sheet="player" data-id="${p.id}" data-who="${p.id}"
        ${p.id === view.turn ? 'aria-current="true"' : ''}>
      <b>${esc(p.name)}</b>
      <span>${note}</span>
      <span class="total" aria-label="${p.total} points in total">${p.total}</span>
    </button></li>`;
  }).join('')}</ol>`;
}

function status(view) {
  const name = (id) => esc(view.players.find((p) => p.id === id)?.name ?? 'Someone');
  const who = (id) => (id === view.you ? 'You' : name(id));
  let line;
  if (view.turn === view.you) {
    line = view.step === 'draw'
      ? `Your ${view.outBy ? 'last ' : ''}turn. Draw a card.`
      : (view.outBy ? 'Last turn: group what you can, then pick a discard.' : 'Pick a card to discard.');
  } else {
    line = `${name(view.turn)}’s ${view.outBy ? 'last ' : ''}turn`;
  }

  // What the player before us just did, since a card taken from the discard pile is public.
  const recent = [];
  for (const e of [...view.log].reverse()) {
    if (e.what === 'dealt') {
      if (!recent.length) recent.push(e);
      break;
    }
    if (recent.length && e.who !== recent[0].who && e.who !== null) break;
    if (['took', 'drew', 'discarded', 'out', 'laid', 'left', 'back', 'reshuffled', 'auto'].includes(e.what)) recent.unshift(e);
  }
  const words = {
    dealt: () => 'dealt',
    took: (e) => `took ${chip(e.card)}`,
    drew: () => 'drew from the deck',
    discarded: (e) => `discarded ${chip(e.card)}`,
    out: () => 'went out',
    laid: (e) => `scored ${e.points}`,
    left: () => 'left the game',
    back: () => 'came back',
  };
  const actor = recent.find((e) => e.who)?.who;
  const did = recent.filter((e) => words[e.what]).map((e) => words[e.what](e));
  const notes = [];
  if (did.length) notes.push(`${who(actor)} ${did.length > 1 ? `${did.slice(0, -1).join(', ')} and ${did.at(-1)}` : did[0]}.`);
  const auto = recent.find((e) => e.what === 'auto');
  if (auto) notes.push(auto.late ? '(Time ran out, so the computer played.)' : '(The host played that turn.)');
  if (recent.some((e) => e.what === 'reshuffled')) notes.push('The discards were shuffled back into the deck.');
  return `
  <div class="status">
    <p class="now">${line}</p>
    ${view.options.timer ? `<p class="clock" role="timer">${view.clock ? `${icon('clock')}<b></b><i></i>` : ''}</p>` : ''}
    <p class="last">${notes.join(' ')}</p>
  </div>`;
}

const wentOut = '<small class="badge">Went out!</small>';

const setsRow = (laid, round) => `
  <div class="sets">
    ${laid.melds.map((m) => `<span class="set">${m.map((c) => cardHtml(c, round)).join('')}</span>`).join('')}
    ${laid.dead.length ? `<span class="set dead">${laid.dead.map((c) => cardHtml(c, round)).join('')}</span>` : ''}
  </div>`;

function laidOut(view) {
  const down = view.players.filter((p) => p.laid && !p.gone);
  if (!down.length) return '';
  return `<div class="laid">${down.map((p) => `
    <div data-laid="${p.id}"><h3>${p.id === view.you ? 'You' : esc(p.name)} ${p.id === view.outBy ? wentOut : `<small>+${p.laid.points}</small>`}</h3>
      ${setsRow(p.laid, view.round)}</div>`).join('')}</div>`;
}

const handCard = (id, view, ui) => {
  const on = ui.selected.has(id);
  const fresh = id === view.drawn;
  return `<button class="${cardClass(id, view.round)} ${on ? 'on' : ''} ${fresh ? 'fresh' : ''}" data-card="${id}" data-face="${id}" aria-pressed="${on}"
    aria-label="${cardName(id)}${isWild(id, view.round) ? ', wild' : ''}${fresh ? ', just drawn' : ''}">${cardFace(id)}</button>`;
};

function groupLabel(group, round) {
  if (isBook(group, round)) return 'Book';
  if (isRun(group, round)) return 'Run';
  return 'Not a set yet';
}

function handView(view, hand, ui) {
  const sel = [...ui.selected];
  const { round } = view;
  const me = view.players.find((p) => p.id === view.you);
  const addable = (cards) => sel.length && sel.some((c) => !cards.includes(c));
  return `
  <section class="hand" aria-label="Your hand">
    <div class="tools">
      <span class="mine" data-who="${me.id}">You: <b>${me.total}</b></span>
      <button class="btn small" data-do="sort" data-by="rank">By number</button>
      <button class="btn small" data-do="sort" data-by="suit">By suit</button>
      ${view.options.helper ? '<button class="btn small" data-do="arrange">Best sets</button>' : ''}
    </div>
    ${hand.groups.length ? `<div class="groups">${hand.groups.map((g, i) => `
      <div class="group ${isMeld(g, round) ? 'good' : ''}" data-drop="${i}">
        <div class="fan-row">${g.map((c) => handCard(c, view, ui)).join('')}</div>
        ${addable(g)
          ? `<button class="link" data-do="add" data-group="${i}">Add here</button>`
          : `<span class="label">${groupLabel(g, round)}</span>`}
      </div>`).join('')}</div>` : ''}
    <div class="loose" data-drop="-1">${hand.loose.map((c) => handCard(c, view, ui)).join('')
      || '<span class="label">Every card is in a group.</span>'}</div>
    ${actionBar(view, hand, ui)}
  </section>`;
}

const waitingView = (me) => `
  <section class="hand done"><p data-who="${me.id}">Welcome back! You’ll get cards when the next round is dealt.</p></section>`;

/** After your last turn: watch whoever is playing, or just wait. */
function doneView(view, me) {
  const { watch, round } = view;
  const result = me.id === view.outBy
    ? '<b class="badge">You went out!</b> You’re done for this round.'
    : `You’re done for this round. You scored ${me.laid.points}.`;
  const player = watch && view.players.find((p) => p.id === watch.id);
  const name = player && esc(player.name);
  if (!watch || !settings.watch) {
    return `
    <section class="hand done">
      <p data-who="${me.id}">${result}</p>
      ${watch ? `<button class="btn" data-do="watch">Watch ${name}’s turn</button>` : ''}
    </section>`;
  }
  const { groups, loose, picked = [] } = watch.layout ?? sortedOut(watch.hand, round, player.bot);
  const row = (cards) => cards.map((c) => cardHtml(c, round, `${c === watch.drawn ? 'fresh' : ''} ${picked.includes(c) ? 'on' : ''}`)).join('');
  return `
  <section class="hand watching" data-watching="${watch.id}" aria-label="${name}’s hand">
    <div class="tools">
      <h3>${name}’s hand</h3>
      <button class="btn small" data-do="watch">Stop watching</button>
    </div>
    <div class="cards">
      ${groups.length ? `<div class="groups">${groups.map((g) => `
        <div class="group ${isMeld(g, round) ? 'good' : ''}"><div class="fan-row">${row(g)}</div><span class="label">${groupLabel(g, round)}</span></div>`).join('')}</div>` : ''}
      <div class="loose">${row(loose)}</div>
    </div>
    <p class="hint">${result}</p>
    <i data-who="${me.id}"></i>
  </section>`;
}

/** A hand nobody has arranged: a computer player's in the sets it has in mind, or anyone else's by number. */
function sortedOut(cards, round, bot) {
  const hand = new Hand();
  hand.sync('', cards);
  if (bot) hand.useBest(round);
  else hand.sortLoose('rank', round);
  return hand;
}

let nudgeCache = {};
/** With the helper on: the discard that would let this player go out, if any. */
export function wayOut(view) {
  if (!view.options.helper || view.turn !== view.you || view.step !== 'discard' || view.outBy) return null;
  const key = `${view.game}/${view.round}/${view.hand.join()}`;
  if (nudgeCache.key !== key) {
    const best = bestDiscard(view.hand, view.round);
    nudgeCache = { key, plan: best.points === 0 ? best : null };
  }
  return nudgeCache.plan;
}

function actionBar(view, hand, ui) {
  const sel = [...ui.selected];
  const { round } = view;
  const buttons = [];
  const discarding = view.turn === view.you && view.step === 'discard';
  if (discarding && sel.length === 1) {
    const [card] = sel;
    const plan = hand.planFor(card, round, view.options.helper);
    if (view.outBy) {
      buttons.push(`<button class="btn primary" data-do="discard">Discard ${chip(card)} and score ${plan.points}</button>`);
    } else if (plan.points === 0) {
      buttons.push(`<button class="btn primary" data-do="goOut">Go out</button>`);
      buttons.push(`<button class="btn" data-do="discard">Just discard ${chip(card)}</button>`);
    } else {
      buttons.push(`<button class="btn primary" data-do="discard">Discard ${chip(card)}</button>`);
    }
  }
  if (sel.length > 1) {
    const whole = hand.groups.some((g) => g.length === sel.length && sel.every((c) => g.includes(c)));
    const label = isBook(sel, round) ? 'Make a book' : isRun(sel, round) ? 'Make a run' : 'Group together';
    if (!whole) buttons.push(`<button class="btn ${isMeld(sel, round) ? 'primary' : ''}" data-do="group">${label}</button>`);
  }
  if (sel.some((c) => hand.groupOf(c) >= 0)) buttons.push('<button class="btn" data-do="ungroup">Ungroup</button>');
  if (!sel.length && wayOut(view)) {
    buttons.push('<span class="hint strong">You can go out!</span><button class="btn primary" data-do="showOut">Show me</button>');
  }
  if (!buttons.length) {
    const hint = discarding
      ? 'Tap a card to discard it, or tap several to group them.'
      : 'Tap or drag cards to group them.';
    buttons.push(`<span class="hint">${hint}</span>`);
  }
  return `<div class="actions">${buttons.join('')}</div>`;
}

/* ---------- Results and scores ---------- */

export function resultsView(view, choosing) {
  const over = view.phase === 'gameOver';
  const host = view.host === view.you;
  const hostName = esc(view.players.find((p) => p.id === view.host)?.name ?? 'the host');
  const name = (id) => (id === view.you ? 'You' : esc(view.players.find((p) => p.id === id).name));
  const present = view.players.filter((p) => !p.gone);
  const { stopped } = view;
  const laid = stopped ? [] : present.filter((p) => p.laid);
  const title = stopped ? 'Game paused' : over
    ? (view.winners.length > 1
      ? `${listNames(view.winners.map(name))} tie!`
      : `${name(view.winners[0])} ${view.winners[0] === view.you ? 'win' : 'wins'}!`)
    : `${name(view.outBy)} went out`;
  const sub = stopped
    ? 'There aren’t enough players left. It picks up right where it stopped when someone comes back.'
    : over
    ? `Lowest score: ${Math.min(...present.map((p) => p.total))} points.`
    : `${roundTitle(view.round)} is done. ${rankPlural(view.round + 1)} are wild next.`;
  const next = stopped
    ? { type: 'playAgain', label: 'Start a new game instead', wait: 'Waiting for someone to come back.' }
    : over
    ? { type: 'playAgain', label: 'Play again', wait: `Waiting for ${hostName} to start another game.` }
    : { type: 'nextRound', label: `Deal round ${view.round - FIRST_ROUND + 2}`, wait: `Waiting for ${hostName} to deal.` };
  return `
  <main class="results ${over ? 'over' : ''} ${stopped ? 'stopped' : ''}">
    <div class="corner">${chat(choosing)}${gear()}</div>
    <header>
      ${over && !stopped ? `<div class="crown" aria-hidden="true">${suitIcon('X')}</div>` : ''}
      <h1>${title}</h1><p class="lede">${sub}</p>
      ${host ? `<button class="btn ${stopped ? '' : 'primary'}" data-do="act" data-type="${next.type}">${next.label}</button>` : `<p class="wait">${next.wait}</p>`}
    </header>
    ${laid.length ? `<section class="reveal">${laid.map((p) => `
      <div><h3><span data-who="${p.id}">${name(p.id)} ${p.id === view.outBy ? wentOut : `<small>+${p.laid.points}</small>`}</span></h3>${setsRow(p.laid, view.round)}</div>`).join('')}
    </section>` : ''}
    <section class="pad-wrap">${scorePad(view)}</section>
  </main>`;
}

/** The paper score sheet: a column per player, a row per round. */
function scorePad(view) {
  const present = view.players.filter((p) => !p.gone);
  const played = Math.max(0, ...view.players.map((p) => p.rounds.length));
  const low = played ? Math.min(...present.map((p) => p.total)) : null;
  const rows = [];
  for (let r = FIRST_ROUND; r <= LAST_ROUND; r++) {
    const i = r - FIRST_ROUND;
    rows.push(`<tr class="${i >= played ? 'todo' : ''}"><th scope="row">${rankPlural(r).replace('Jacks', 'J').replace('Queens', 'Q').replace('Kings', 'K').replace('s', '')}</th>${
      view.players.map((p) => {
        const cell = p.rounds[i];
        return `<td class="${cell?.out ? 'out' : ''} ${cell?.missed ? 'missed' : ''}">${cell ? cell.points : ''}${cell?.out ? '<span class="sr">, went out</span>' : ''}</td>`;
      }).join('')}</tr>`);
  }
  return `
  <table class="pad">
    <thead><tr><th scope="col">Wild</th>${view.players.map((p) =>
      `<th scope="col" class="${p.gone ? 'gone' : ''}">${p.id === view.you ? 'You' : esc(p.name)}</th>`).join('')}</tr></thead>
    <tbody>${rows.join('')}</tbody>
    <tfoot><tr><th scope="row">Total</th>${view.players.map((p) =>
      `<td class="${!p.gone && p.total === low ? 'lead' : ''} ${p.gone ? 'gone' : ''}">${p.total}</td>`).join('')}</tr></tfoot>
  </table>
  <p class="key">Lowest total wins. Circled scores went out.${view.players.some((p) => p.rounds.some((r) => r?.missed)) ? ' Slanted scores are missed rounds, which count as the highest score that round.' : ''}</p>`;
}

/* ---------- Pop-up sheets ---------- */

const sheet = (title, body) => `
  <div class="sheet-head"><h2 id="sheet-title">${title}</h2><button class="btn small" data-do="close">Close</button></div>
  <div class="sheet-body">${body}</div>`;

const settingSwitch = (name, title, what) => `
    <label class="switch">
      <input type="checkbox" data-change="${name}" ${settings[name] ? 'checked' : ''}>
      <span><b>${title}</b> ${what}</span>
    </label>`;

function settingsSheet(open, view) {
  const sure = confirming(open, 'leave');
  return sheet('Settings', `
    ${themePicker('Colors')}
    ${deckPicker()}
    ${settingSwitch('animations', 'Animations', 'Cards shuffle, deal and move around the table, and the seasons drift by.')}
    ${canBuzz ? settingSwitch('buzz', 'Buzz', 'Your phone buzzes when it’s your turn.') : ''}
    ${canDing ? settingSwitch('ding', 'Ding', 'A soft sound when it’s your turn, unless you’re on silent.') : ''}
    ${settingSwitch('emojis', 'Emojis', 'Send them to everyone at the table, and see theirs.')}
    <p class="saved">Saved on this device.</p>
    ${view ? `<h3>Room ${view.code}</h3>
    <div class="stack">
      <button class="btn" data-do="home">Main menu</button>
      <p class="saved">Going to the main menu keeps your seat. The game will be in your list.</p>
      <button class="btn" data-do="sheet" data-sheet="rules">How to play</button>
      <button class="btn" data-do="share">Share invite link</button>
      ${sure && view.phase !== 'lobby' ? '<p class="saved">You won’t be able to come back to this game. To take a break, use Main menu instead.</p>' : ''}
      <button class="btn danger" data-do="${sure ? 'act' : 'confirm'}" data-type="leave">${sure ? 'Yes, leave for good' : 'Leave game'}</button>
    </div>` : ''}`);
}

export function sheetView(open, view) {
  if (open.name === 'rules') return sheet('How to play', rulesText());
  if (open.name === 'settings') return settingsSheet(open, view);
  if (!view) return null;
  if (open.name === 'scores') return sheet('Scores', scorePad(view));
  if (open.name === 'player') {
    const p = view.players.find((x) => x.id === open.id && here(x));
    if (!p) return null;
    const host = view.host === view.you;
    const sure = confirming(open, 'remove');
    return sheet(esc(p.name), `
      <p>${p.id === view.outBy ? `${wentOut} ` : ''}${p.bot ? 'Computer player. ' : ''}${plural(p.total, 'point')} so far${view.dealer === p.id ? ', dealt this round' : ''}. ${p.connected ? '' : 'They’re away right now, and their seat is saved.'}</p>
      ${p.laid ? setsRow(p.laid, view.round) : ''}
      ${host ? `<div class="stack">
        ${view.turn === p.id && !p.bot ? `<button class="btn" data-do="act" data-type="autoPlay" data-id="${p.id}">Play this turn for ${esc(p.name)}</button>` : ''}
        ${sure && !p.bot ? '<p class="saved">Everyone else will play on. They can rejoin later, but any round they miss counts as that round’s highest score.</p>' : ''}
        <button class="btn danger" data-do="${sure ? 'act' : 'confirm'}" data-type="remove" data-id="${p.id}">${
          sure ? `Yes, remove ${esc(p.name)}` : `Remove ${esc(p.name)} from the game`}</button>
      </div>` : ''}`);
  }
  return null;
}

const confirming = (open, what) => open.confirm === what;

const example = (cards, round) => `<div class="sets"><span class="set">${cards.map((c) => cardHtml(c, round)).join('')}</span></div>`;

const rulesText = () => `
  <p><b>Lowest score after eleven rounds wins.</b> Get every card in your hand into books and runs before anyone else does.</p>
  <h3>The cards</h3>
  <p>Two decks with five suits (${Object.values(suitNames()).join(', ')}), 3 up to King, plus six Jokers. There are no aces or twos.</p>
  <h3>Rounds and wild cards</h3>
  <p>You get 3 cards in round one, 4 in round two, and so on up to 13. The number of cards is also what’s wild: 3s, then 4s, all the way to Kings. Jokers are always wild. Wild cards look gold.</p>
  <h3>Your turn</h3>
  <p>Draw one card, from the deck or the top of the discard pile. Then discard one.</p>
  <h3>Books</h3>
  <p>Three or more cards of the same number, in any suits.</p>
  ${example(['H8a', 'S8a', 'T8a'], 5)}
  <h3>Runs</h3>
  <p>Three or more in a row, all the same suit. Wild cards can fill in for anything, and you can use as many as you like. Here a wild 5 stands in for the 9.</p>
  ${example(['C8a', 'D5a', 'C10a'], 5)}
  <h3>Going out</h3>
  <p>When all your cards but one are in books and runs, discard the last one and go out. You score zero. Everyone else gets one more turn, then lays down what they can. You can’t add to other people’s sets.</p>
  <h3>Scoring</h3>
  <p>Cards you couldn’t use count against you:</p>
  <table class="points"><tbody>
    <tr><th>3 to 10</th><td>face value</td></tr>
    <tr><th>Jack, Queen, King</th><td>11, 12, 13</td></tr>
    <tr><th>This round’s wild card</th><td>20</td></tr>
    <tr><th>Joker</th><td>50</td></tr>
  </tbody></table>
  <h3>On this screen</h3>
  <p>Tap cards to pick them, then use the buttons at the bottom to group or discard. You can also drag cards around, or drag one onto the discard pile. Tap a player to see what they laid down.</p>`;
