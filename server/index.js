import { createServer } from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";
import express from "express";
import { Server } from "socket.io";
import { RoomManager } from "./roomManager.js";
import { normalizeRoomCode } from "../shared/rules.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(__dirname, "..");
const PUBLIC_DIR = path.join(ROOT, "public");
const SHARED_DIR = path.join(ROOT, "shared");
const PORT = Number(process.env.PORT) || 3000;

const app = express();
app.disable("x-powered-by");
app.use(express.json({ limit: "32kb" }));
app.use(express.static(PUBLIC_DIR, { extensions: ["html"] }));
app.use("/shared", express.static(SHARED_DIR, { maxAge: "1h" }));

app.get("/health", (request, response) => {
  response.json({ ok: true, rooms: manager.rooms.size });
});

app.get("/r/:code", (request, response) => {
  const code = normalizeRoomCode(request.params.code);
  response.redirect(302, `/?room=${encodeURIComponent(code)}`);
});

app.get("/", (request, response) => {
  response.sendFile(path.join(PUBLIC_DIR, "index.html"));
});

const httpServer = createServer(app);
const io = new Server(httpServer, {
  maxHttpBufferSize: 64 * 1024,
  cors: { origin: false }
});

const manager = new RoomManager(io);
const roomRequestWindows = new Map();
const ROOM_REQUEST_WINDOW_MS = 60_000;

function allowRoomRequest(socket, action, limit) {
  const now = Date.now();
  const address = socket.handshake.address || "unknown";
  const key = `${address}:${action}`;
  let window = roomRequestWindows.get(key);

  if (!window && roomRequestWindows.size >= 5000) {
    for (const [entryKey, entry] of roomRequestWindows) {
      if (now - entry.startedAt >= ROOM_REQUEST_WINDOW_MS) roomRequestWindows.delete(entryKey);
    }
    if (roomRequestWindows.size >= 5000) return false;
  }

  if (!window || now - window.startedAt >= ROOM_REQUEST_WINDOW_MS) {
    window = { startedAt: now, count: 0 };
    roomRequestWindows.set(key, window);
  }

  if (window.count >= limit) return false;
  window.count += 1;

  return true;
}

function reply(ack, payload) {
  if (typeof ack === "function") ack(payload);
}

io.on("connection", (socket) => {
  socket.data.roomCode = null;
  socket.data.playerToken = null;

  socket.on("room:create", (payload, ack) => {
    if (!allowRoomRequest(socket, "create", 5)) {
      return reply(ack, { ok: false, message: "Too many room requests. Please wait a minute and try again." });
    }
    try {
      reply(ack, manager.createRoom(socket, payload || {}));
    } catch (error) {
      console.error("room:create failed", error);
      reply(ack, { ok: false, message: "Could not create the room." });
    }
  });

  socket.on("room:join", (payload, ack) => {
    if (!allowRoomRequest(socket, "join", 30)) {
      return reply(ack, { ok: false, message: "Too many room requests. Please wait a minute and try again." });
    }
    try {
      reply(ack, manager.joinRoom(socket, payload || {}));
    } catch (error) {
      console.error("room:join failed", error);
      reply(ack, { ok: false, message: "Could not join that room." });
    }
  });

  socket.on("room:resume", (payload, ack) => {
    try {
      reply(ack, manager.resumeRoom(socket, payload || {}));
    } catch (error) {
      console.error("room:resume failed", error);
      reply(ack, { ok: false, message: "Could not restore that session." });
    }
  });

  socket.on("room:leave", (payload, ack) => {
    try {
      reply(ack, manager.leaveRoom(socket));
    } catch (error) {
      console.error("room:leave failed", error);
      reply(ack, { ok: false, message: "Could not leave the room." });
    }
  });

  socket.on("lobby:settings", (payload, ack) => {
    try {
      const room = manager.getRoom(socket.data.roomCode);
      if (!room) return reply(ack, { ok: false, message: "Room not found." });
      reply(ack, room.updateSettings(socket.data.playerToken, payload || {}));
    } catch (error) {
      console.error("lobby:settings failed", error);
      reply(ack, { ok: false, message: "Could not update the settings." });
    }
  });

  socket.on("game:start", (payload, ack) => {
    try {
      const room = manager.getRoom(socket.data.roomCode);
      if (!room) return reply(ack, { ok: false, message: "Room not found." });
      reply(ack, room.start(socket.data.playerToken));
    } catch (error) {
      console.error("game:start failed", error);
      reply(ack, { ok: false, message: "Could not start the game." });
    }
  });

  socket.on("game:submit", (payload, ack) => {
    try {
      const room = manager.getRoom(socket.data.roomCode);
      if (!room) return reply(ack, { ok: false, message: "Room not found." });
      reply(ack, room.submit(socket.data.playerToken, payload?.word));
    } catch (error) {
      console.error("game:submit failed", error);
      reply(ack, { ok: false, message: "Could not submit that word." });
    }
  });

  socket.on("game:challenge", (payload, ack) => {
    try {
      const room = manager.getRoom(socket.data.roomCode);
      if (!room) return reply(ack, { ok: false, message: "Room not found." });
      reply(ack, room.challenge(socket.data.playerToken));
    } catch (error) {
      console.error("game:challenge failed", error);
      reply(ack, { ok: false, message: "Could not file the challenge." });
    }
  });

  socket.on("game:continue", (payload, ack) => {
    try {
      const room = manager.getRoom(socket.data.roomCode);
      if (!room) return reply(ack, { ok: false, message: "Room not found." });
      reply(ack, room.continueRound(socket.data.playerToken));
    } catch (error) {
      console.error("game:continue failed", error);
      reply(ack, { ok: false, message: "Could not continue the round." });
    }
  });

  socket.on("game:rematch", (payload, ack) => {
    try {
      const room = manager.getRoom(socket.data.roomCode);
      if (!room) return reply(ack, { ok: false, message: "Room not found." });
      reply(ack, room.rematch(socket.data.playerToken));
    } catch (error) {
      console.error("game:rematch failed", error);
      reply(ack, { ok: false, message: "Could not start a rematch." });
    }
  });

  socket.on("game:lobby", (payload, ack) => {
    try {
      const room = manager.getRoom(socket.data.roomCode);
      if (!room) return reply(ack, { ok: false, message: "Room not found." });
      reply(ack, room.backToLobby(socket.data.playerToken));
    } catch (error) {
      console.error("game:lobby failed", error);
      reply(ack, { ok: false, message: "Could not return to the lobby." });
    }
  });

  socket.on("disconnect", () => {
    manager.disconnectSocket(socket);
  });
});

httpServer.listen(PORT, () => {
  console.log(`Word Ladder listening on http://localhost:${PORT}`);
});

function shutdown() {
  io.close();
  httpServer.close(() => process.exit(0));
  setTimeout(() => process.exit(0), 1500).unref();
}

process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
