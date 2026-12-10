import { createHash, randomBytes } from "node:crypto";
import {
  DEFAULT_SETTINGS,
  MIN_PLAYERS,
  MAX_PLAYERS,
  ROOM_CODE_LENGTH
} from "../shared/wordData.js";
import { clamp, normalizeRoomCode, sanitizePlayerName } from "../shared/rules.js";
import { OnlineGame, defaultLobbySettings, playerPalette } from "./gameEngine.js";

const CODE_ALPHABET = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
const EMPTY_ROOM_TTL_MS = 10 * 60 * 1000;

function randomCode(length = ROOM_CODE_LENGTH) {
  const bytes = randomBytes(length);
  let code = "";
  for (let index = 0; index < length; index += 1) {
    code += CODE_ALPHABET[bytes[index] % CODE_ALPHABET.length];
  }
  return code;
}

function makeToken() {
  return randomBytes(24).toString("base64url");
}

function fingerprint(token) {
  return createHash("sha256").update(String(token)).digest("hex").slice(0, 12);
}

export class Room {
  constructor(manager, code) {
    this.manager = manager;
    this.io = manager.io;
    this.code = code;
    this.state = "lobby";
    this.hostToken = null;
    this.players = [];
    this.maxPlayers = MAX_PLAYERS;
    this.difficulty = "easy";
    this.settings = defaultLobbySettings();
    this.game = null;
    this.createdAt = Date.now();
    this.lastActivity = Date.now();
    this.emptySince = null;
  }

  /* ----------------------------- helpers ----------------------------- */
  get hostPlayer() {
    return this.players.find((player) => player.token === this.hostToken) || null;
  }

  findPlayerByToken(token) {
    return this.players.find((player) => player.token === token) || null;
  }

  findPlayerBySocket(socketId) {
    return this.players.find((player) => player.socketId === socketId) || null;
  }

  publicPlayer(player) {
    return {
      id: player.id,
      name: player.name,
      color: player.color,
      soft: player.soft,
      connected: player.connected,
      left: Boolean(player.left),
      isHost: player.token === this.hostToken,
      score: player.score,
      roundWins: player.roundWins,
      distanceSum: player.distanceSum,
      roundPoints: player.roundPoints,
      active: player.active,
      eliminated: player.eliminated,
      skips: player.skips
    };
  }

  statePayload(viewerToken = null) {
    const host = this.hostPlayer;
    const viewer = viewerToken ? this.findPlayerByToken(viewerToken) : null;
    return {
      code: this.code,
      state: this.state,
      hostId: host ? host.id : null,
      yourPlayerId: viewer ? viewer.id : null,
      minPlayers: MIN_PLAYERS,
      maxPlayers: this.maxPlayers,
      difficulty: this.difficulty,
      settings: this.settings,
      players: this.players.map((player) => this.publicPlayer(player)),
      game: this.game ? this.game.snapshot() : null,
      invitePath: `/?room=${this.code}`,
      createdAt: this.createdAt
    };
  }

  broadcastState() {
    this.lastActivity = Date.now();
    // Seats are reindexed when lobby players leave, so each socket gets its
    // own viewer id instead of relying on the id captured when it joined.
    const socketIds = this.io.sockets.adapter.rooms.get(this.code);
    if (!socketIds) return;
    for (const socketId of socketIds) {
      const socket = this.io.sockets.sockets.get(socketId);
      if (!socket) continue;
      socket.emit("room:state", this.statePayload(socket.data.playerToken));
    }
  }

  broadcastTick() {
    if (!this.game) return;
    const tick = this.game.tickSnapshot();
    if (tick) this.io.to(this.code).emit("room:tick", tick);
  }

  broadcastEvent(name, payload) {
    this.io.to(this.code).emit(name, payload);
  }

  toast(message, tone = "") {
    this.broadcastEvent("room:toast", { message, tone });
  }

  attach(socket) {
    socket.join(this.code);
    socket.data.roomCode = this.code;
  }

  nextSeat() {
    for (let index = 0; index < this.maxPlayers; index += 1) {
      if (!this.players.some((player) => player.id === index)) return index;
    }
    return this.players.length;
  }

  addPlayer(socket, name) {
    const id = this.nextSeat();
    const palette = playerPalette(id);
    const token = makeToken();
    const player = {
      id,
      token,
      socketId: socket.id,
      connected: true,
      left: false,
      name: sanitizePlayerName(name, id),
      color: palette.color,
      soft: palette.soft,
      score: 0,
      roundWins: 0,
      distanceSum: 0,
      roundPoints: 0,
      roundDistance: Infinity,
      active: true,
      eliminated: false,
      skips: 0
    };
    this.players.push(player);
    if (!this.hostToken) this.hostToken = token;
    this.attach(socket);
    socket.data.playerToken = token;
    this.broadcastState();
    return player;
  }

  reindexSeats() {
    this.players.forEach((player, index) => {
      player.id = index;
      const palette = playerPalette(index);
      player.color = palette.color;
      player.soft = palette.soft;
    });
  }

  removeFromLobby(player) {
    const index = this.players.findIndex((item) => item.token === player.token);
    if (index < 0) return;
    this.players.splice(index, 1);
    this.reindexSeats();
    if (this.hostToken === player.token) {
      const nextHost = this.players.find((item) => item.connected) || this.players[0];
      this.hostToken = nextHost ? nextHost.token : null;
    }
  }

  pruneAbsentPlayers() {
    const before = this.players.length;
    this.players = this.players.filter((player) => player.connected && !player.left);
    if (this.players.length !== before) this.reindexSeats();
    if (!this.players.some((player) => player.token === this.hostToken)) {
      const nextHost = this.players.find((player) => player.connected) || this.players[0];
      this.hostToken = nextHost ? nextHost.token : null;
    }
  }

  assertHost(token) {
    return this.hostToken === token;
  }

  /* ----------------------------- messages ----------------------------- */
  updateSettings(token, payload = {}) {
    if (this.state !== "lobby") {
      return { ok: false, message: "Settings can only change in the lobby." };
    }
    if (!this.assertHost(token)) {
      return { ok: false, message: "Only the host can change room settings." };
    }
    if (payload.difficulty && ["easy", "medium", "hard"].includes(payload.difficulty)) {
      this.difficulty = payload.difficulty;
    }
    const incoming = payload.settings || {};
    this.settings = {
      roundSeconds: clamp(
        Number(incoming.roundSeconds) || DEFAULT_SETTINGS.roundSeconds,
        30,
        180
      ),
      turnSeconds: clamp(
        Number(incoming.turnSeconds) || DEFAULT_SETTINGS.turnSeconds,
        10,
        60
      ),
      challengeSeconds: clamp(
        Number(incoming.challengeSeconds) || DEFAULT_SETTINGS.challengeSeconds,
        3,
        20
      ),
      maxSteps: clamp(
        Number(incoming.maxSteps) || DEFAULT_SETTINGS.maxSteps,
        5,
        15
      )
    };
    this.broadcastState();
    return { ok: true };
  }

  start(token) {
    if (this.state !== "lobby") {
      return { ok: false, message: "The game is already running." };
    }
    if (!this.assertHost(token)) {
      return { ok: false, message: "Only the host can start the game." };
    }
    if (this.players.length < MIN_PLAYERS) {
      return { ok: false, message: `At least ${MIN_PLAYERS} players are needed.` };
    }
    if (this.players.filter((player) => player.connected).length < MIN_PLAYERS) {
      return { ok: false, message: "Wait for at least two connected players." };
    }
    // Disconnected seats are removed before the first turn so nobody stalls the game.
    this.pruneAbsentPlayers();
    const host = this.hostPlayer;
    if (!host) return { ok: false, message: "The host seat is missing." };
    this.state = "playing";
    this.game = new OnlineGame(this);
    this.game.start();
    this.broadcastState();
    return { ok: true };
  }

  submit(token, word) {
    if (this.state !== "playing" || !this.game) {
      return { ok: false, message: "The game is not running." };
    }
    const player = this.findPlayerByToken(token);
    if (!player) return { ok: false, message: "You are not seated in this room." };
    return this.game.submit(player.id, word);
  }

  challenge(token) {
    if (this.state !== "playing" || !this.game) {
      return { ok: false, message: "There is nothing to challenge." };
    }
    const player = this.findPlayerByToken(token);
    if (!player) return { ok: false, message: "You are not seated in this room." };
    return this.game.challenge(player.id);
  }

  continueRound(token) {
    if (!this.game) return { ok: false, message: "There is no round to continue." };
    if (!this.assertHost(token)) {
      return { ok: false, message: "Only the host can advance the round." };
    }
    if (this.game.round && this.game.round.phase === "roundEnd") {
      this.game.continueFromRoundEnd();
      return { ok: true };
    }
    return { ok: false, message: "The round is still in progress." };
  }

  rematch(token) {
    if (!this.assertHost(token)) {
      return { ok: false, message: "Only the host can start a rematch." };
    }
    if (this.state !== "playing" || !this.game) {
      return { ok: false, message: "There is no finished series to rematch." };
    }
    if (!this.game.round || this.game.round.phase !== "final") {
      return { ok: false, message: "Finish the series first." };
    }
    this.pruneAbsentPlayers();
    if (this.players.length < MIN_PLAYERS) {
      return { ok: false, message: `At least ${MIN_PLAYERS} connected players are needed for a rematch.` };
    }
    this.game.rematch();
    this.broadcastState();
    return { ok: true };
  }

  backToLobby(token) {
    if (!this.assertHost(token)) {
      return { ok: false, message: "Only the host can return everyone to the lobby." };
    }
    this.pruneAbsentPlayers();
    this.game = null;
    this.state = "lobby";
    this.players.forEach((player) => {
      player.score = 0;
      player.roundWins = 0;
      player.distanceSum = 0;
      player.roundPoints = 0;
      player.roundDistance = Infinity;
      player.active = true;
      player.eliminated = false;
      player.skips = 0;
    });
    this.broadcastState();
    return { ok: true };
  }

  /* ---------------------------- presence ---------------------------- */
  disconnect(socketId) {
    const player = this.findPlayerBySocket(socketId);
    if (!player) return;
    player.socketId = null;
    player.connected = false;
    if (this.state === "lobby") {
      this.removeFromLobby(player);
    } else if (this.hostToken === player.token) {
      const nextHost = this.players.find((item) => item.connected && !item.left);
      if (nextHost) this.hostToken = nextHost.token;
    }
    this.broadcastState();
  }

  leave(token) {
    const player = this.findPlayerByToken(token);
    if (!player) return { ok: false, message: "You are not in this room." };
    player.connected = false;
    player.left = true;
    player.socketId = null;

    if (this.state === "lobby") {
      this.removeFromLobby(player);
      this.broadcastState();
    } else if (this.game && this.game.round) {
      const round = this.game.round;
      player.active = false;
      player.eliminated = true;
      player.skips = 0;
      if (this.hostToken === player.token) {
        const nextHost = this.players.find((item) => item.connected && !item.left);
        if (nextHost) this.hostToken = nextHost.token;
      }
      if (round.phase === "challenge" && round.challengerId === player.id) {
        this.game.expireChallenge();
      } else if (round.phase === "playing" && round.currentPlayer === player.id) {
        this.game.advanceTurn();
      } else {
        this.broadcastState();
      }
    } else {
      this.broadcastState();
    }
    return { ok: true };
  }

  resume(socket, token) {
    const player = this.findPlayerByToken(token);
    if (!player || player.left) return null;
    const previousSocketId = player.socketId;
    if (previousSocketId && previousSocketId !== socket.id) {
      const previousSocket = this.io.sockets.sockets.get(previousSocketId);
      if (previousSocket) {
        previousSocket.leave(this.code);
        if (previousSocket.data.roomCode === this.code && previousSocket.data.playerToken === token) {
          previousSocket.data.roomCode = null;
          previousSocket.data.playerToken = null;
        }
      }
    }
    player.socketId = socket.id;
    player.connected = true;
    socket.data.playerToken = player.token;
    this.attach(socket);
    if (!this.hostToken || !this.hostPlayer || !this.hostPlayer.connected) {
      if (this.hostToken === player.token || !this.hostToken) {
        this.hostToken = player.token;
      }
    }
    this.broadcastState();
    return player;
  }
}

export class RoomManager {
  constructor(io) {
    this.io = io;
    this.rooms = new Map();
    this.tickHandle = setInterval(() => this.tick(), 100);
    this.cleanupHandle = setInterval(() => this.cleanup(), 30000);
    this.tickHandle.unref?.();
    this.cleanupHandle.unref?.();
  }

  generateCode() {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const code = randomCode();
      if (!this.rooms.has(code)) return code;
    }
    return randomCode(6);
  }

  getRoom(code) {
    return this.rooms.get(normalizeRoomCode(code)) || null;
  }

  createRoom(socket, payload = {}) {
    if (socket.data.roomCode) {
      this.leaveRoom(socket);
    }
    const code = this.generateCode();
    const room = new Room(this, code);
    this.rooms.set(code, room);
    socket.data.roomCode = code;
    const player = room.addPlayer(socket, payload.name);
    socket.data.playerToken = player.token;
    room.broadcastState();
    return {
      ok: true,
      code,
      token: player.token,
      playerId: player.id,
      room: room.statePayload(player.token)
    };
  }

  joinRoom(socket, payload = {}) {
    const code = normalizeRoomCode(payload.code);
    const room = this.getRoom(code);
    if (!room) return { ok: false, message: "That room code does not exist." };

    if (payload.token) {
      const player = room.findPlayerByToken(payload.token);
      const resumed = player && !player.left
        ? this.resumeSeat(socket, room, player)
        : null;
      if (resumed) {
        return {
          ok: true,
          code: room.code,
          token: resumed.token,
          playerId: resumed.id,
          room: room.statePayload(resumed.token),
          resumed: true
        };
      }
    }

    if (room.state !== "lobby") {
      return { ok: false, message: "That game is already in progress." };
    }
    if (room.players.length >= room.maxPlayers) {
      return { ok: false, message: "That room is full (4 players max)." };
    }
    if (socket.data.roomCode && socket.data.roomCode !== room.code) {
      this.leaveRoom(socket);
    }
    socket.data.roomCode = room.code;
    const player = room.addPlayer(socket, payload.name);
    socket.data.playerToken = player.token;
    room.broadcastState();
    return {
      ok: true,
      code: room.code,
      token: player.token,
      playerId: player.id,
      room: room.statePayload(player.token)
    };
  }

  resumeRoom(socket, payload = {}) {
    const code = normalizeRoomCode(payload.code);
    const room = this.getRoom(code);
    if (!room) return { ok: false, message: "That room is no longer available." };
    if (!payload.token) return { ok: false, message: "No saved session." };
    const existingPlayer = room.findPlayerByToken(payload.token);
    if (!existingPlayer || existingPlayer.left) {
      return { ok: false, message: "That seat is no longer available." };
    }
    const player = this.resumeSeat(socket, room, existingPlayer);
    if (!player) return { ok: false, message: "That seat is no longer available." };
    return {
      ok: true,
      code: room.code,
      token: player.token,
      playerId: player.id,
      room: room.statePayload(player.token),
      resumed: true
    };
  }

  leaveRoom(socket) {
    const code = socket.data.roomCode;
    const token = socket.data.playerToken;
    socket.data.roomCode = null;
    socket.data.playerToken = null;
    if (!code) return { ok: true };
    const room = this.rooms.get(code);
    if (!room) return { ok: true };
    const result = token ? room.leave(token) : { ok: true };
    socket.leave(code);
    this.maybeDelete(room);
    return result;
  }

  resumeSeat(socket, room, player) {
    const sameSeat = socket.data.roomCode === room.code && socket.data.playerToken === player.token;
    if (socket.data.roomCode && !sameSeat) this.leaveRoom(socket);
    return room.resume(socket, player.token);
  }

  disconnectSocket(socket) {
    const code = socket.data.roomCode;
    if (!code) return;
    const room = this.rooms.get(code);
    if (!room) return;
    room.disconnect(socket.id);
    this.maybeDelete(room);
  }

  maybeDelete(room) {
    if (!room) return;
    if (room.players.every((player) => !player.connected && !player.left)) {
      // keep empty rooms briefly for reconnects
      room.emptySince = room.emptySince || Date.now();
    } else {
      room.emptySince = null;
    }
  }

  cleanup() {
    const now = Date.now();
    for (const [code, room] of this.rooms) {
      const noPlayers = room.players.every((player) => !player.connected);
      if (noPlayers && now - room.lastActivity > EMPTY_ROOM_TTL_MS) {
        this.rooms.delete(code);
      }
    }
  }

  tick() {
    const now = Date.now();
    for (const room of this.rooms.values()) {
      if (room.state !== "playing" || !room.game) continue;
      const delta = Math.min(250, Math.max(0, now - (room.lastTick || now)));
      room.lastTick = now;
      room.game.tick(delta);
      room.broadcastTick();
    }
  }
}

export { fingerprint };
