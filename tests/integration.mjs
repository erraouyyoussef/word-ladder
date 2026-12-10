import assert from "node:assert/strict";
import { io } from "socket.io-client";
import { DICTIONARY } from "../shared/wordData.js";
import { hamming } from "../shared/rules.js";

const URL = "http://localhost:3000";
const sockets = [];

function connect(name) {
  const socket = io(URL, { transports: ["websocket"], forceNew: true, reconnection: false });
  sockets.push(socket);
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${name} connect timeout`)), 5000);
    socket.once("connect", () => {
      clearTimeout(timer);
      resolve(socket);
    });
    socket.once("connect_error", (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

function ack(socket, event, payload = {}) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`${event} ack timeout`)), 5000);
    socket.emit(event, payload, (result) => {
      clearTimeout(timer);
      resolve(result);
    });
  });
}

function tracker(socket) {
  const state = { current: null, waiters: [], toasts: [] };
  socket.on("room:state", (next) => {
    state.current = next;
    for (const waiter of state.waiters.slice()) {
      if (!waiter.predicate(next)) continue;
      clearTimeout(waiter.timer);
      state.waiters.splice(state.waiters.indexOf(waiter), 1);
      waiter.resolve(next);
    }
  });
  socket.on("room:toast", (toast) => state.toasts.push(toast));
  state.wait = (predicate, timeout = 12000, label = "state") => {
    if (state.current && predicate(state.current)) return Promise.resolve(state.current);
    return new Promise((resolve, reject) => {
      const waiter = {
        predicate,
        resolve,
        timer: setTimeout(() => {
          state.waiters.splice(state.waiters.indexOf(waiter), 1);
          reject(new Error(`Timed out waiting for ${label}`));
        }, timeout)
      };
      state.waiters.push(waiter);
    });
  };
  return state;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function roundOf(state) {
  return state && state.game && state.game.round ? state.game.round : null;
}

function validNeighbour(word, blocked, target) {
  for (const candidateRaw of DICTIONARY) {
    const candidate = candidateRaw.toUpperCase();
    if (candidate.length !== word.length) continue;
    if (candidate === word || blocked.has(candidate) || candidate === target) continue;
    if (hamming(candidate, word) === 1) return candidate;
  }
  return null;
}

function fakeNeighbour(word, blocked, target) {
  for (let index = 0; index < word.length; index += 1) {
    for (const letter of "ZQXJKVBPY") {
      if (letter === word[index]) continue;
      const candidate = word.slice(0, index) + letter + word.slice(index + 1);
      if (blocked.has(candidate) || candidate === target) continue;
      return candidate;
    }
  }
  throw new Error("Could not build a fake move");
}

function blockedWords(round) {
  return new Set([round.start, ...round.history.map((entry) => entry.word)]);
}

async function main() {
  console.log("1. connecting host, temp and guest");
  const hostSocket = await connect("host");
  const tempSocket = await connect("temp");
  const guestSocket = await connect("guest");
  const host = tracker(hostSocket);
  const guest = tracker(guestSocket);
  const temp = tracker(tempSocket);

  console.log("2. creating a private room");
  const created = await ack(hostSocket, "room:create", { name: "Host" });
  assert.equal(created.ok, true, JSON.stringify(created));
  assert.match(created.code, /^[A-HJ-NP-Z2-9]{5}$/);
  assert.equal(created.room.yourPlayerId, 0, "creator knows their seat");
  const code = created.code;
  const hostToken = created.token;

  const missing = await ack(guestSocket, "room:join", { name: "Guest", code: "ZZZZZ" });
  assert.equal(missing.ok, false);
  console.log("   unknown room rejected:", missing.message);

  console.log("3. joining the room", code);
  const tempJoin = await ack(tempSocket, "room:join", { name: "Temp", code });
  assert.equal(tempJoin.ok, true, JSON.stringify(tempJoin));
  await temp.wait((s) => s.players.length === 2, 5000, "temp seat");

  const joined = await ack(guestSocket, "room:join", { name: "Guest", code });
  assert.equal(joined.ok, true, JSON.stringify(joined));
  assert.equal(joined.room.yourPlayerId, 2, "third player knows their seat");
  const guestToken = joined.token;

  console.log("4. a lobby departure reindexes the remaining seats");
  const tempLeft = await ack(tempSocket, "room:leave");
  assert.equal(tempLeft.ok, true, JSON.stringify(tempLeft));
  let state = await guest.wait(
    (s) => s.players.length === 2 && s.yourPlayerId === 1,
    5000,
    "reindexed guest state"
  );
  assert.equal(state.players[1].name, "Guest");
  assert.equal(state.players[0].yourPlayerId, undefined, "viewer id is private");
  state = await host.wait((s) => s.players.length === 2, 5000, "host sees two players");
  assert.equal(state.state, "lobby");
  assert.equal(state.players[0].isHost, true);
  assert.equal(state.yourPlayerId, 0, "host seat is stable");
  assert.equal(state.players[1].isHost, false);

  console.log("5. host updates lobby settings");
  const settingsResult = await ack(hostSocket, "lobby:settings", {
    difficulty: "easy",
    settings: { roundSeconds: 60, turnSeconds: 10, challengeSeconds: 3, maxSteps: 5 }
  });
  assert.equal(settingsResult.ok, true, JSON.stringify(settingsResult));
  await guest.wait((s) => s.settings.maxSteps === 5 && s.settings.challengeSeconds === 3, 5000, "settings sync");

  const guestSettings = await ack(guestSocket, "lobby:settings", {
    difficulty: "hard",
    settings: { maxSteps: 15 }
  });
  assert.equal(guestSettings.ok, false);
  console.log("   non-host settings rejected:", guestSettings.message);

  console.log("6. starting the series");
  const started = await ack(hostSocket, "game:start");
  assert.equal(started.ok, true, JSON.stringify(started));
  state = await host.wait((s) => roundOf(s) && roundOf(s).phase === "playing", 5000, "round start");
  let round = roundOf(state);
  assert.equal(round.number, 1);
  assert.equal(round.currentPlayer, 0);
  assert.equal(round.maxSteps, 5);
  await guest.wait((s) => roundOf(s) && roundOf(s).phase === "playing", 5000, "guest round start");

  console.log("7. valid submission + successful challenge");
  const firstWord = validNeighbour(round.start, blockedWords(round), round.target);
  assert.ok(firstWord, "dictionary neighbour exists");
  const submitted = await ack(hostSocket, "game:submit", { word: firstWord });
  assert.equal(submitted.ok, true, JSON.stringify(submitted));
  state = await guest.wait((s) => roundOf(s)?.phase === "challenge", 5000, "challenge window");
  round = roundOf(state);
  assert.equal(round.challengerId, 1);
  assert.equal(round.challengeEntry.word, firstWord);

  const challenged = await ack(guestSocket, "game:challenge");
  assert.equal(challenged.ok, true, JSON.stringify(challenged));
  state = await host.wait(
    (s) => roundOf(s)?.phase === "challengeResult" && s.game.notice?.type === "challengeResult",
    5000,
    "challenge result"
  );
  assert.equal(state.game.notice.valid, true);
  assert.equal(roundOf(state).history.length, 1);
  console.log("   real word kept, challenger will skip");

  state = await host.wait(
    (s) => roundOf(s)?.phase === "playing" && roundOf(s).currentPlayer === 0,
    9000,
    "turn after valid challenge"
  );
  round = roundOf(state);
  assert.equal(state.players[1].skips, 0);

  console.log("8. bluff submission + successful challenge erases it");
  const fakeWord = fakeNeighbour(firstWord, blockedWords(round), round.target);
  const bluffSubmit = await ack(hostSocket, "game:submit", { word: fakeWord });
  assert.equal(bluffSubmit.ok, true, JSON.stringify(bluffSubmit));
  await guest.wait((s) => roundOf(s)?.phase === "challenge", 5000, "second challenge window");
  const secondChallenge = await ack(guestSocket, "game:challenge");
  assert.equal(secondChallenge.ok, true);
  state = await host.wait(
    (s) => roundOf(s)?.phase === "challengeResult" && s.game.notice?.type === "challengeResult",
    5000,
    "second challenge result"
  );
  assert.equal(state.game.notice.valid, false);
  assert.equal(roundOf(state).history.length, 1);
  console.log("   fake word erased, author will skip");

  state = await host.wait(
    (s) => roundOf(s)?.phase === "playing" && roundOf(s).currentPlayer === 1,
    9000,
    "guest turn after bluff"
  );

  console.log("9. turn timeout eliminates the guest");
  state = await host.wait((s) => roundOf(s)?.phase === "timeout", 14000, "turn timeout");
  assert.equal(state.game.notice.type, "timeout");
  assert.equal(state.game.notice.playerName, "Guest");
  assert.equal(state.players[1].eliminated, true);
  assert.equal(state.players[1].active, false);
  console.log("   forfeit:", state.game.notice.forfeit);

  state = await host.wait(
    (s) => roundOf(s)?.phase === "playing" && s.players.filter((p) => p.active).length === 1,
    10000,
    "lone survivor turn"
  );
  assert.equal(roundOf(state).currentPlayer, 0);

  console.log("10. climbing to the step limit with no challengers");
  let guard = 0;
  while (roundOf(host.current)?.phase === "playing" && guard < 8) {
    guard += 1;
    const currentRound = roundOf(host.current);
    const move = fakeNeighbour(currentRound.history.at(-1)?.word || currentRound.start, blockedWords(currentRound), currentRound.target);
    const result = await ack(hostSocket, "game:submit", { word: move });
    assert.equal(result.ok, true, JSON.stringify(result));
    if (roundOf(host.current)?.history.length >= 5) break;
    await sleep(80);
  }
  state = await host.wait((s) => roundOf(s)?.phase === "roundEnd", 5000, "round end");
  assert.equal(state.game.notice.type, "roundEnd");
  assert.equal(state.game.notice.result.reason, "steps");
  assert.equal(state.game.notice.result.winnerId, 0);
  assert.equal(state.players[0].score, 2);
  assert.equal(state.players[1].score, 0);
  console.log("   round 1 ended by step limit, host scored +2");

  console.log("11. host advances to round 2");
  const advanced = await ack(hostSocket, "game:continue");
  assert.equal(advanced.ok, true, JSON.stringify(advanced));
  state = await host.wait(
    (s) => roundOf(s)?.number === 2 && roundOf(s)?.phase === "playing",
    6000,
    "round 2"
  );
  assert.equal(state.game.roundNumber, 2);

  console.log("12. reconnecting the guest seat");
  guestSocket.disconnect();
  state = await host.wait(
    (s) => s.players[1].connected === false,
    5000,
    "guest disconnect"
  );
  const guestAgain = await connect("guest-again");
  const guestTracker = tracker(guestAgain);
  const resumed = await ack(guestAgain, "room:resume", { code, token: guestToken });
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(resumed.playerId, 1);
  state = await guestTracker.wait(
    (s) => s.players[1].connected === true && s.game?.round?.number === 2,
    5000,
    "resumed guest state"
  );
  assert.equal(state.players[1].name, "Guest");
  console.log("   seat resumed with the same identity");

  console.log("13. non-host cannot advance rounds");
  const denied = await ack(guestAgain, "game:continue");
  assert.equal(denied.ok, false);
  console.log("   rejection:", denied.message);

  console.log("14. leaving the room");
  const left = await ack(guestAgain, "room:leave");
  assert.equal(left.ok, true, JSON.stringify(left));
  await host.wait((s) => s.players[1].left === true, 5000, "guest left");

  const hostLeft = await ack(hostSocket, "room:leave");
  assert.equal(hostLeft.ok, true);
  assert.equal(hostToken.length > 10, true);

  console.log("\nAll integration assertions passed.");
}

main()
  .catch((error) => {
    console.error("\nINTEGRATION TEST FAILED:", error);
    process.exitCode = 1;
  })
  .finally(() => {
    for (const socket of sockets) socket.disconnect();
    setTimeout(() => process.exit(process.exitCode || 0), 250);
  });
