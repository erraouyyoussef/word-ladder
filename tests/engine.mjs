import assert from "node:assert/strict";
import { OnlineGame } from "../server/gameEngine.js";
import { DICTIONARY } from "../shared/wordData.js";
import { hamming } from "../shared/rules.js";

/* Fast, timer-free exercise of the three-round series and rematch flow. */
const PLAYER_COLORS = [
  { color: "#2563eb", soft: "rgba(37,99,235,.13)" },
  { color: "#e63946", soft: "rgba(230,57,70,.13)" }
];

function makeRoom() {
  const players = PLAYER_COLORS.map((palette, id) => ({
    id,
    name: `Player ${id + 1}`,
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
  }));
  return {
    players,
    difficulty: "easy",
    settings: {
      roundSeconds: 60,
      turnSeconds: 20,
      challengeSeconds: 5,
      maxSteps: 1
    },
    broadcastState() {},
    broadcastEvent() {},
    toast() {}
  };
}

function neighbour(word, target, blocked) {
  for (const candidateRaw of DICTIONARY) {
    const candidate = candidateRaw.toUpperCase();
    if (candidate.length !== word.length) continue;
    if (candidate === word || candidate === target || blocked.has(candidate)) continue;
    if (hamming(candidate, word) === 1) return candidate;
  }
  throw new Error(`No neighbour for ${word}`);
}

function playStep(game, playerId) {
  const round = game.round;
  const blocked = new Set([round.start, ...round.history.map((entry) => entry.word)]);
  const word = neighbour(game.getPreviousWord(), round.target, blocked);
  const result = game.submit(playerId, word);
  assert.equal(result.ok, true, JSON.stringify(result));
  assert.equal(game.round.phase, "challenge");
  game.expireChallenge();
  assert.equal(game.round.phase, "roundEnd");
  return word;
}

const room = makeRoom();
const game = new OnlineGame(room);
game.start();

console.log("1. round 1: player 1 wins by the step limit");
assert.equal(game.round.number, 1);
playStep(game, 0);
assert.equal(room.players[0].score, 2);
assert.equal(room.players[1].score, 0);
assert.equal(game.notice.type, "roundEnd");
assert.equal(game.notice.result.winnerId, 0);

console.log("2. round 2: player 2 answers with a win");
game.continueFromRoundEnd();
assert.equal(game.round.number, 2);
assert.equal(game.round.phase, "playing");
game.advanceTurn();
assert.equal(game.round.currentPlayer, 1);
playStep(game, 1);
assert.equal(room.players[0].score, 2);
assert.equal(room.players[1].score, 2);
assert.equal(game.notice.result.winnerId, 1);

console.log("3. round 3: player 1 takes the series");
game.continueFromRoundEnd();
assert.equal(game.round.number, 3);
playStep(game, 0);
assert.equal(room.players[0].score, 4);
assert.equal(room.players[1].score, 2);
assert.equal(room.players[0].roundWins, 2);

console.log("4. final standings crown the champion");
game.continueFromRoundEnd();
assert.equal(game.round.phase, "final");
assert.equal(game.notice.type, "final");
const standings = game.notice.standings;
assert.equal(standings[0].playerId, 0);
assert.equal(standings[0].score, 4);
assert.equal(standings[0].roundWins, 2);
assert.equal(standings[1].playerId, 1);
assert.equal(standings[1].score, 2);

console.log("5. rematch resets scores and restarts at round 1");
game.rematch();
assert.equal(game.roundNumber, 1);
assert.equal(game.round.number, 1);
assert.equal(game.round.phase, "playing");
assert.equal(game.round.currentPlayer, 0);
assert.equal(room.players[0].score, 0);
assert.equal(room.players[1].score, 0);
assert.equal(room.players[0].roundWins, 0);
assert.equal(room.players.every((player) => player.active && !player.eliminated), true);

console.log("\nAll engine assertions passed.");
