// Cloudflare Worker: serves /public and hands each room to its own Durable
// Object, which holds that room's game and everyone's live connections.

import { DurableObject } from 'cloudflare:workers';
import { chooseMove } from './bot.js';
import {
  act, botToPlay, claim, claimable, createGame, GameError, hostOf, join, present, summaryFor, viewFor,
} from './game.js';

const CODE_LETTERS = 'BCDFGHJKLMNPQRSTVWXZ'; // no vowels, so no accidental words
const KEEP_DAYS = 30;
const DAY = 24 * 60 * 60 * 1000;
const BOT_PAUSE = 1100; // ms before each bot draw or discard, so people can follow along
const MAX_LISTED = 12; // games one browser can ask about at once
const PING_LIMIT = 100_000; // ms without a ping before a player shows as away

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

    const room = pathname.match(/^\/api\/rooms\/([A-Z]{4})\/ws$/);
    if (room) {
      if (request.headers.get('Upgrade') !== 'websocket') return new Response('Expected a WebSocket', { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(room[1])).fetch(request);
    }

    return new Response('Not found', { status: 404 });
  },
};

/**
 * How the games someone has played in are getting on. The browser remembers which
 * rooms those are; there is deliberately no list of every room.
 */
async function listGames(request, env) {
  const { token, codes } = await request.json().catch(() => ({}));
  if (typeof token !== 'string' || token.length < 16 || !Array.isArray(codes)) return new Response('Bad request', { status: 400 });
  const wanted = [...new Set(codes)].filter((c) => typeof c === 'string' && /^[A-Z]{4}$/.test(c)).slice(0, MAX_LISTED);
  const found = await Promise.allSettled(wanted.map((code) => env.ROOMS.get(env.ROOMS.idFromName(code)).summary(token)));
  return Response.json({
    games: found.flatMap((r) => r.value ?? []),
    expired: wanted.filter((_, i) => found[i].status === 'fulfilled' && !found[i].value),
  });
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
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
    await this.ctx.storage.put('game', this.game);
    const expiry = Date.now() + KEEP_DAYS * DAY;
    if (expiry - this.alarmSet > DAY) {
      this.alarmSet = expiry;
      await this.ctx.storage.setAlarm(expiry);
    }
  }

  /** Nobody has played for a month: forget the room. */
  async alarm() {
    for (const ws of this.ctx.getWebSockets()) ws.close(1000, 'Room expired');
    await this.ctx.storage.deleteAll();
    this.game = null;
    this.alarmSet = 0;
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

  connected(except) {
    const cutoff = Date.now() - PING_LIMIT;
    return new Set(
      this.sockets(except)
        .filter(({ ws, since }) => (this.ctx.getWebSocketAutoResponseTimestamp(ws)?.getTime() ?? since) > cutoff)
        .map(({ playerId }) => playerId),
    );
  }

  /** People waiting for the host to let them into someone's seat from a new device. */
  asking(except) {
    return this.ctx.getWebSockets()
      .filter((ws) => ws !== except && ws.readyState === WebSocket.OPEN)
      .map((ws) => ({ ws, ...ws.deserializeAttachment()?.ask }))
      .filter(({ id }) => id);
  }

  stopAsking(ws, type) {
    ws.serializeAttachment({ playerId: null, since: Date.now() });
    send(ws, { type });
  }

  broadcast(except) {
    const connected = this.connected(except);
    const host = this.game && hostOf(this.game, connected);
    const seat = (id) => this.game?.players.find((p) => p.id === id);
    const asks = [];
    for (const { ws, id, seat: wanted } of this.asking(except)) {
      const { name } = seat(wanted) ?? {};
      if (!claimable(seat(wanted), connected) || this.game.phase === 'lobby') this.stopAsking(ws, 'refused');
      else {
        asks.push({ id, name });
        send(ws, { type: 'asking', name, host: connected.has(host) ? seat(host).name : null });
      }
    }
    for (const { ws, playerId } of this.sockets(except)) {
      const seated = this.game?.players.some((p) => p.id === playerId && present(p));
      if (seated) send(ws, { type: 'state', view: { ...viewFor(this.game, playerId, connected), asks: playerId === host ? asks : [] } });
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
    const justDealt = this.game.log.at(-1)?.what === 'dealt'; // wait for the dealing animation
    this.botTimer = setTimeout(async () => {
      this.botTimer = null;
      const id = botToPlay(this.game);
      if (!id) return;
      const connected = this.connected();
      act(this.game, id, chooseMove(viewFor(this.game, id, connected)), { connected, random });
      await this.save();
      this.broadcast();
    }, justDealt ? pause * 3 : pause);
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
      if (message.type === 'hello') return await this.hello(ws, message);
      const { playerId } = ws.deserializeAttachment() ?? {};
      if (!playerId) return send(ws, { type: 'error', message: 'Join the room first.' });
      if (message.type === 'answer') return await this.answer(playerId, message);
      if (message.type === 'act') {
        act(this.game, playerId, message.action, { connected: this.connected(), random });
        await this.save();
        this.broadcast();
      }
    } catch (error) {
      if (!(error instanceof GameError)) throw error;
      send(ws, { type: 'error', message: error.message });
    }
  }

  /**
   * First message on every connection. The token is a secret the browser made up
   * and keeps, so refreshing or reconnecting puts a player back in their seat. Without
   * it, taking a seat needs the host's say-so: a room code alone must never show
   * anyone another player's cards.
   */
  async hello(ws, { token, name, seat }) {
    if (typeof token !== 'string' || token.length < 16) return;
    const { game } = this;
    let player = game.players.find((p) => p.token === token && present(p));
    if (!player && seat) {
      const connected = this.connected();
      const wanted = game.players.find((p) => p.id === seat);
      if (wanted?.token === token) player = claim(game, seat, token, connected, random);
      else if (game.phase !== 'lobby' && claimable(wanted, connected)) {
        ws.serializeAttachment({ playerId: null, since: Date.now(), ask: { id: crypto.randomUUID().slice(0, 8), seat, token } });
        return this.broadcast();
      }
    }
    if (!player && game.phase !== 'lobby') {
      const connected = this.connected();
      const seats = game.players.filter((p) => claimable(p, connected));
      return send(ws, { type: 'started', seats: seats.map((p) => ({ id: p.id, name: p.name, yours: p.token === token })) });
    }
    if (!player) {
      if (!name) return send(ws, { type: 'needName', players: game.players.map((p) => p.name) });
      const id = crypto.randomUUID().slice(0, 8);
      join(game, { id, token, name });
      player = game.players.at(-1);
    }
    ws.serializeAttachment({ playerId: player.id, since: Date.now() });
    await this.save();
    this.broadcast();
  }

  /** The host's answer to someone asking for a seat. */
  async answer(playerId, { id, yes }) {
    const connected = this.connected();
    if (playerId !== hostOf(this.game, connected)) throw new GameError('Only the host can do that.');
    const ask = this.asking().find((a) => a.id === id);
    if (!ask) return this.broadcast(); // They gave up waiting.
    if (yes) {
      const player = claim(this.game, ask.seat, ask.token, connected, random);
      ask.ws.serializeAttachment({ playerId: player.id, since: Date.now() });
      await this.save();
    } else this.stopAsking(ask.ws, 'refused');
    this.broadcast();
  }

  async webSocketClose(ws, code) {
    try {
      ws.close(code === 1005 || code === 1006 ? 1000 : code);
    } catch {
      // Already closed.
    }
    if (this.game) this.broadcast(ws);
  }

  async webSocketError(ws) {
    if (this.game) this.broadcast(ws);
  }
}

function send(ws, message) {
  try {
    ws.send(JSON.stringify(message));
  } catch {
    // The socket closed underneath us; its player will reconnect.
  }
}
