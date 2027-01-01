// Cloudflare Worker: serves /public and hands each room to its own Durable
// Object, which holds that room's game and everyone's live connections.

import { DurableObject } from 'cloudflare:workers';
import { EMOJIS } from '../public/emojis.js';
import { chooseMove } from './bot.js';
import {
  act, botToPlay, createGame, GameError, join, present, rejoin, seatOf, setClock, setLayout, summaryFor, timeUp, viewFor,
} from './game.js';

const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so no accidental words
const DAY = 24 * 60 * 60 * 1000;
const KEEP = 30 * DAY; // how long an unused room lasts
const BOT_PAUSE = 1100; // ms before each bot draw or discard, so people can follow along
const MAX_LISTED = 12; // games one browser can ask about at once
const PING_LIMIT = 100_000; // ms without a ping before a player shows as away
const TIMER_PING_LIMIT = 45_000; // the same, for whether anyone is there for a turn timer to run
const EMOJI_GAP = 500; // ms between one player's emojis. Any that come faster are dropped.

function random() {
  return crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
}

function newCode() {
  return Array.from({ length: 4 }, () => CODE_LETTERS[Math.floor(random() * CODE_LETTERS.length)]).join('');
}

export default {
  async fetch(request, env) {
    const { pathname } = new URL(request.url);

    if (pathname === '/api/rooms' && request.method === 'POST') {
      for (let tries = 0; tries < 10; tries++) {
        const code = newCode();
        if (await env.ROOMS.get(env.ROOMS.idFromName(code)).create(code)) return Response.json({ code });
      }
      return Response.json({ error: 'Couldn’t make a room. Try again.' }, { status: 503 });
    }

    if (pathname === '/api/games' && request.method === 'POST') return listGames(request, env);
    if (pathname === '/api/me') return spareCopy(request);

    const room = pathname.match(/^\/api\/rooms\/([A-Z]{4})\/ws$/);
    if (room) {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(room[1])).fetch(request);
    }

    return new Response('Not found', { status: 404 });
  },
};

const bodyOf = async (request) => (await request.json().catch(() => null)) ?? {};
const isToken = (token) => typeof token === 'string' && token.length >= 16;
const roomCodes = (codes) => [...new Set(codes)].filter((c) => typeof c === 'string' && /^[A-Z]{4}$/.test(c)).slice(0, MAX_LISTED);

/**
 * How the games someone has played in are getting on. The browser remembers which
 * rooms those are; there is deliberately no list of every room.
 */
async function listGames(request, env) {
  const { token, codes } = await bodyOf(request);
  if (!isToken(token) || !Array.isArray(codes)) return new Response('Bad request', { status: 400 });
  const wanted = roomCodes(codes);
  const found = await Promise.allSettled(wanted.map((code) => env.ROOMS.get(env.ROOMS.idFromName(code)).summary(token)));
  return Response.json({
    games: found.flatMap((r) => r.value ?? []),
    expired: wanted.filter((_, i) => found[i].status === 'fulfilled' && !found[i].value),
  });
}

/**
 * A spare copy, in a cookie, of who a browser is and which rooms it has played in. Safari
 * can clear what a page has saved by itself after a week without a visit, and nobody can
 * get back into a seat without its token. See identity.js.
 */
async function spareCopy(request) {
  if (request.method === 'GET') {
    const saved = request.headers.get('Cookie')?.match(/(?:^|;\s*)wild-court=(\w{16,64})((?:\.[A-Z]{4})*)(?:;|$)/);
    return Response.json(
      { token: saved?.[1] ?? null, codes: saved?.[2].split('.').slice(1) ?? [] },
      { headers: { 'Cache-Control': 'no-store' } },
    );
  }
  // Only our own pages may change it, or another site could slip someone a token that it knows.
  if (request.headers.get('Origin') !== new URL(request.url).origin) return new Response('Forbidden', { status: 403 });
  const { token, codes } = await bodyOf(request);
  if (request.method !== 'POST' || !/^\w{16,64}$/.test(token) || !Array.isArray(codes)) return new Response('Bad request', { status: 400 });
  const cookie = [`wild-court=${[token, ...roomCodes(codes)].join('.')}`, 'Path=/api/me', `Max-Age=${(3 * KEEP) / 1000}`, 'HttpOnly', 'SameSite=Strict'];
  if (new URL(request.url).protocol === 'https:') cookie.push('Secure');
  return new Response(null, { status: 204, headers: { 'Set-Cookie': cookie.join('; ') } });
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.emojiAt = new Map(); // when each player last sent an emoji
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('ping', 'pong'));
    ctx.blockConcurrencyWhile(async () => {
      this.game = (await ctx.storage.get('game')) ?? null;
      this.alarmSet = (await ctx.storage.getAlarm()) ?? 0;
    });
  }

  async create(code) {
    if (this.game) return false;
    this.game = createGame(code);
    await this.save();
    return true;
  }

  /** Null if there's no such room. */
  async summary(token) {
    return this.game && summaryFor(this.game, token);
  }

  async save() {
    this.game.savedAt = Date.now();
    await this.ctx.storage.put('game', this.game);
    await this.setAlarm();
  }

  /** A room gets one alarm: for when the current turn runs out of time or, without a turn timer, for when the room expires. */
  async setAlarm() {
    const { clock, savedAt } = this.game;
    const expiry = savedAt + KEEP;
    if (clock ? this.alarmSet === clock.ends : this.alarmSet > expiry - DAY) return; // Expiring needn't be exact.
    this.alarmSet = clock?.ends ?? expiry;
    await this.ctx.storage.setAlarm(this.alarmSet);
  }

  async alarm() {
    this.alarmSet = 0;
    const { game } = this;
    const now = Date.now();
    // Rooms last saved before savedAt was added only ever set an alarm to expire.
    if (!game || now >= (game.savedAt ?? 0) + KEEP) return this.expire();
    if (!game.clock || now < game.clock.ends) return this.setAlarm(); // Put off since it was set.
    if (this.connected(null, TIMER_PING_LIMIT).size) timeUp(game, random);
    await this.changed();
  }

  /** Nobody has played for a month: forget the room. */
  async expire() {
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'Room expired');
    await this.ctx.storage.deleteAll();
    this.game = null;
  }

  async fetch() {
    const { 0: client, 1: server } = new WebSocketPair();
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ playerId: null, since: Date.now() });
    return new Response(null, { status: 101, webSocket: client });
  }

  /** Open sockets that belong to a player, paired with that player's id. */
  sockets(except) {
    const list = [];
    for (const ws of this.ctx.getWebSockets()) {
      if (ws === except || ws.readyState !== WebSocket.OPEN) continue;
      const { playerId, since } = ws.deserializeAttachment() ?? {};
      if (playerId) list.push({ ws, playerId, since });
    }
    return list;
  }

  /** Players with a live connection: one that has been heard from recently enough. */
  connected(except, limit = PING_LIMIT) {
    const cutoff = Date.now() - limit;
    return new Set(
      this.sockets(except)
        .filter(({ ws, since }) => Math.max(since, this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? 0) > cutoff)
        .map(({ playerId }) => playerId),
    );
  }

  /** After anything happens in the game: see to the turn timer, save, and show everyone. */
  async changed() {
    this.wind();
    await this.save();
    this.broadcast();
  }

  /** After someone comes or goes, which only needs saving if it starts or stops the turn timer. */
  async cameOrWent(except) {
    if (this.wind(except)) await this.save();
    this.broadcast(except);
  }

  wind(except) {
    return setClock(this.game, this.connected(except, TIMER_PING_LIMIT), Date.now());
  }

  broadcast(except) {
    const connected = this.connected(except);
    for (const { ws, playerId } of this.sockets(except)) {
      const seated = this.game?.players.some((p) => p.id === playerId && present(p));
      if (seated) send(ws, { type: 'state', view: viewFor(this.game, playerId, connected) });
      else {
        ws.serializeAttachment({ playerId: null, since: Date.now() });
        send(ws, { type: 'removed' });
      }
    }
    this.wakeBot();
  }

  /**
   * If it's a computer player's turn, play its next step after a short pause.
   * Called after every broadcast, so a room that restarted mid-turn picks up
   * again as soon as someone reconnects.
   */
  wakeBot() {
    if (this.botTimer || !botToPlay(this.game)) return;
    const pause = Number(this.env.BOT_PAUSE ?? BOT_PAUSE);
    const wait = { dealt: 3, out: 2 }[this.game.log.at(-1)?.what] ?? 1; // time to see the deal, or who went out
    this.botTimer = setTimeout(async () => {
      this.botTimer = null;
      const id = botToPlay(this.game);
      if (!id) return;
      const connected = this.connected();
      act(this.game, id, chooseMove(viewFor(this.game, id, connected)), { connected, random });
      await this.changed();
    }, pause * wait);
  }

  async webSocketMessage(ws, data) {
    if (typeof data !== 'string' || data.length > 4000) return;
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (!this.game) return send(ws, { type: 'noRoom' });

    try {
      if (message?.type === 'hello') return await this.hello(ws, message);
      const { playerId } = ws.deserializeAttachment() ?? {};
      if (!playerId) return send(ws, { type: 'error', message: 'Join the room first.' });
      if (message?.type === 'act') {
        act(this.game, playerId, message.action, { connected: this.connected(), random });
        await this.changed();
      } else if (message?.type === 'arrange') {
        if (!setLayout(this.game, playerId, message)) return;
        await this.save();
        this.showWatchers(playerId);
      } else if (message?.type === 'here') {
        // Back at a page that never lost its connection.
        ws.serializeAttachment({ playerId, since: Date.now() });
        await this.cameOrWent();
      } else if (message?.type === 'emoji') this.passOn(playerId, message.emoji);
    } catch (error) {
      if (!(error instanceof GameError)) throw error;
      send(ws, { type: 'error', message: error.message });
    }
  }

  /** Show everyone an emoji from one of the players. It isn't kept. */
  passOn(playerId, emoji) {
    const now = Date.now();
    if (!Object.keys(EMOJIS).includes(emoji) || now - (this.emojiAt.get(playerId) ?? 0) < EMOJI_GAP) return;
    this.emojiAt.set(playerId, now);
    for (const { ws } of this.sockets()) send(ws, { type: 'emoji', who: playerId, emoji });
  }

  /** Someone who is still playing rearranged their hand: show the players who are done and watching. */
  showWatchers(playerId) {
    const connected = this.connected();
    for (const { ws, playerId: id } of this.sockets()) {
      const { watch } = viewFor(this.game, id, connected);
      if (watch?.id === playerId) send(ws, { type: 'watch', watch });
    }
  }

  /**
   * First message on every connection. The token is a secret the browser made up and
   * keeps, so refreshing or reconnecting puts a player back in their seat. Nothing else
   * does: whoever has the room code can join a new game, but never sit in a taken seat.
   */
  async hello(ws, { token, name, seat }) {
    if (!isToken(token)) return;
    const { game } = this;
    let player = seatOf(game, token);
    if (player && !present(player)) {
      // The host removed them. They can come back, but only when they ask to.
      if (seat !== player.id) return send(ws, { type: 'started', seats: [{ id: player.id, name: player.name }] });
      rejoin(game, token, random);
    }
    if (!player) {
      if (game.phase !== 'lobby') return send(ws, { type: 'started', seats: [] });
      if (!name) return send(ws, { type: 'needName', players: game.players.map((p) => p.name) });
      const id = crypto.randomUUID().slice(0, 8);
      join(game, { id, token, name });
      player = game.players.at(-1);
    }
    ws.serializeAttachment({ playerId: player.id, since: Date.now() });
    await this.changed();
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
    if (this.game) await this.cameOrWent(ws);
  }

  async webSocketError(ws) {
    if (this.game) await this.cameOrWent(ws);
  }
}

function send(ws, message) {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // The socket closed underneath us; its player will reconnect.
  }
}
