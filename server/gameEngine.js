import {
  DEFAULT_SETTINGS,
  DICTIONARY,
  FORFEITS,
  PAIR_BANK,
  PLAYER_COLORS,
  TOTAL_ROUNDS
} from "../shared/wordData.js";
import { changedIndex, hamming, validateMove } from "../shared/rules.js";

let entrySeq = 0;

function randomItem(items) {
  return items[Math.floor(Math.random() * items.length)];
}

/**
 * Server-authoritative Word Ladder game for one private room.
 * Every connected client receives the same snapshots and ticks.
 */
export class OnlineGame {
  constructor(room) {
    this.room = room;
    this.roundNumber = 1;
    this.totalRounds = TOTAL_ROUNDS;
    this.usedPairs = new Set();
    this.results = [];
    this.round = null;
    this.notice = null;
    this.noticeSeq = 0;
  }

  /* --------------------------- snapshots --------------------------- */
  snapshot() {
    return {
      roundNumber: this.roundNumber,
      totalRounds: this.totalRounds,
      results: this.results,
      notice: this.notice,
      round: this.round ? this.roundSnapshot() : null
    };
  }

  roundSnapshot() {
    const round = this.round;
    return {
      number: round.number,
      start: round.start,
      target: round.target,
      maxSteps: round.maxSteps,
      roundSeconds: round.roundSeconds,
      turnSeconds: round.turnSeconds,
      challengeSeconds: round.challengeSeconds,
      phase: round.phase,
      currentPlayer: round.currentPlayer,
      history: round.history,
      lastChangedIndex: round.lastChangedIndex,
      challengerId: round.challengerId,
      challengeEntry: round.challengeEntry,
      remaining: round.remaining,
      result: round.result,
      outcome: round.outcome
    };
  }

  tickSnapshot() {
    if (!this.round) return null;
    return {
      phase: this.round.phase,
      remaining: { ...this.round.remaining }
    };
  }

  /* ------------------------- notifications ------------------------- */
  pushNotice(notice) {
    this.noticeSeq += 1;
    this.notice = { id: this.noticeSeq, ...notice };
    this.room.broadcastState();
  }

  clearNotice() {
    if (!this.notice) return;
    this.notice = null;
    this.room.broadcastState();
  }

  /* ---------------------------- lifecycle --------------------------- */
  start() {
    this.roundNumber = 1;
    this.usedPairs.clear();
    this.results = [];
    this.room.players.forEach((player) => {
      player.score = 0;
      player.roundWins = 0;
      player.distanceSum = 0;
      player.roundPoints = 0;
      player.roundDistance = Infinity;
      player.active = true;
      player.eliminated = false;
      player.skips = 0;
    });
    this.startRound();
  }

  rematch() {
    this.start();
  }

  startRound() {
    this.room.players.forEach((player) => {
      player.active = true;
      player.eliminated = false;
      player.skips = 0;
      player.roundDistance = Infinity;
      player.roundPoints = 0;
    });
    const pair = this.pickPair();
    const settings = this.room.settings;
    this.round = {
      number: this.roundNumber,
      pair,
      start: pair.start,
      target: pair.target,
      maxSteps: settings.maxSteps,
      roundSeconds: settings.roundSeconds,
      turnSeconds: settings.turnSeconds,
      challengeSeconds: settings.challengeSeconds,
      phase: "playing",
      currentPlayer: 0,
      history: [],
      lastChangedIndex: null,
      challengerId: null,
      challengeEntry: null,
      outcome: null,
      result: null,
      remaining: {
        roundMs: settings.roundSeconds * 1000,
        turnMs: settings.turnSeconds * 1000,
        challengeMs: 0,
        checkMs: 0,
        pauseMs: 0
      }
    };
    this.notice = null;
    this.beginTurn(0, [], true);
    this.room.broadcastState();
  }

  pickPair() {
    const bank = PAIR_BANK[this.room.difficulty] || PAIR_BANK.easy;
    let available = bank.filter((pair) => !this.usedPairs.has(`${pair.start}>${pair.target}`));
    if (available.length === 0) {
      this.usedPairs.clear();
      available = bank.slice();
    }
    const pair = randomItem(available);
    this.usedPairs.add(`${pair.start}>${pair.target}`);
    return pair;
  }

  getActiveCount() {
    return this.room.players.filter((player) => player.active).length;
  }

  nextActiveIndex(fromIndex) {
    const count = this.room.players.length;
    for (let step = 1; step <= count; step += 1) {
      const index = (fromIndex + step) % count;
      if (this.room.players[index].active) return index;
    }
    return -1;
  }

  getPreviousWord() {
    if (!this.round) return "";
    return this.round.history.length
      ? this.round.history[this.round.history.length - 1].word
      : this.round.start;
  }

  /* ----------------------------- turns ------------------------------ */
  beginTurn(index, skippedNames = [], firstTurn = false) {
    if (!this.round) return;
    let target = index;
    const player = this.room.players[target];
    if (!player || !player.active) {
      target = this.nextActiveIndex(Number.isInteger(index) ? index : 0);
      if (target < 0) {
        this.endRound("timeout");
        return;
      }
    }
    this.round.currentPlayer = target;
    this.round.phase = "playing";
    this.round.challengeEntry = null;
    this.round.challengerId = null;
    this.round.remaining.turnMs = this.round.turnSeconds * 1000;
    this.round.remaining.challengeMs = 0;
    this.round.remaining.checkMs = 0;
    this.round.remaining.pauseMs = 0;
    if (skippedNames.length > 0) {
      this.room.toast(`${skippedNames.join(" & ")} skipped a turn.`, "danger");
    }
    this.room.broadcastState();
    if (!firstTurn) this.room.broadcastEvent("room:turn", { playerId: target });
  }

  advanceTurn() {
    if (!this.round) return;
    if (this.round.phase === "roundEnd" || this.round.phase === "final") return;
    const activeCount = this.getActiveCount();
    if (activeCount === 0) {
      this.endRound("timeout");
      return;
    }
    if (activeCount === 1) {
      const only = this.room.players.findIndex((player) => player.active);
      if (only < 0) {
        this.endRound("timeout");
        return;
      }
      this.room.players[only].skips = 0;
      this.beginTurn(only);
      return;
    }

    const skipped = [];
    let candidate = this.round.currentPlayer;
    let started = false;
    const maxAttempts = this.room.players.length * 3;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      candidate = this.nextActiveIndex(candidate);
      if (candidate < 0) break;
      const player = this.room.players[candidate];
      if (player.skips > 0) {
        player.skips -= 1;
        skipped.push(player.name);
        continue;
      }
      this.beginTurn(candidate, skipped);
      started = true;
      break;
    }
    if (!started) {
      const fallback = this.nextActiveIndex(this.round.currentPlayer);
      if (fallback < 0) {
        this.endRound("timeout");
      } else {
        this.room.players[fallback].skips = 0;
        this.beginTurn(fallback, skipped);
      }
    }
  }

  /* -------------------------- submissions -------------------------- */
  submit(playerId, rawWord) {
    if (!this.round || this.round.phase !== "playing") {
      return { ok: false, message: "The ladder is not accepting words right now." };
    }
    if (this.round.currentPlayer !== playerId) {
      return { ok: false, message: "It is not your turn." };
    }
    const player = this.room.players[playerId];
    if (!player || !player.active) {
      return { ok: false, message: "You are out of this round." };
    }

    const word = String(rawWord || "").toUpperCase().trim();
    const previous = this.getPreviousWord();
    const validation = validateMove({
      word,
      previousWord: previous,
      startWord: this.round.start,
      history: this.round.history,
      difficulty: this.room.difficulty,
      lastChangedIndex: this.round.lastChangedIndex
    });
    if (!validation.ok) return validation;

    const index = changedIndex(previous, word);
    entrySeq += 1;
    const entry = {
      id: `e${Date.now().toString(36)}${entrySeq}`,
      word,
      playerId,
      changedIndex: index,
      step: this.round.history.length + 1
    };
    this.round.history.push(entry);
    this.round.lastChangedIndex = index;

    if (word === this.round.target) {
      this.endRound("target", playerId);
      return { ok: true };
    }

    if (this.getActiveCount() < 2) {
      this.room.toast("No challengers left — keep climbing!", "good");
      this.room.broadcastState();
      if (this.round.history.length >= this.round.maxSteps) {
        this.endRound("steps");
      } else {
        this.advanceTurn();
      }
      return { ok: true };
    }

    this.startChallengeWindow(entry);
    return { ok: true };
  }

  /* --------------------------- challenges --------------------------- */
  startChallengeWindow(entry) {
    if (!this.round) return;
    const challengerId = this.nextActiveIndex(this.round.currentPlayer);
    if (challengerId < 0 || this.getActiveCount() < 2) {
      this.advanceTurn();
      return;
    }
    this.round.phase = "challenge";
    this.round.challengeEntry = entry;
    this.round.challengerId = challengerId;
    this.round.remaining.challengeMs = this.round.challengeSeconds * 1000;
    this.round.remaining.pauseMs = 0;
    this.room.broadcastState();
    this.room.broadcastEvent("room:turn", { playerId: challengerId, challenge: true });
  }

  challenge(playerId) {
    if (!this.round || this.round.phase !== "challenge") {
      return { ok: false, message: "The challenge window is closed." };
    }
    if (this.round.challengerId !== playerId) {
      return { ok: false, message: "Only the next player can challenge this word." };
    }
    const entry = this.round.challengeEntry;
    if (!entry) return { ok: false, message: "There is nothing to challenge." };
    this.round.phase = "challengeCheck";
    this.round.remaining.checkMs = 900;
    this.room.broadcastState();
    this.pushNotice({
      type: "challengeCheck",
      word: entry.word,
      challengerName: this.room.players[playerId].name
    });
    return { ok: true };
  }

  resolveChallenge() {
    if (!this.round || this.round.phase !== "challengeCheck") return;
    const round = this.round;
    const entry = round.challengeEntry;
    if (!entry) {
      round.phase = "challenge";
      return;
    }
    const author = this.room.players[entry.playerId];
    const challenger = this.room.players[round.challengerId];
    const valid = DICTIONARY.has(entry.word.toLowerCase());

    if (valid) {
      challenger.skips += 1;
    } else {
      const index = round.history.findIndex((item) => item.id === entry.id);
      if (index >= 0) round.history.splice(index, 1);
      round.lastChangedIndex = round.history.length
        ? round.history[round.history.length - 1].changedIndex
        : null;
      author.skips += 1;
    }

    round.phase = "challengeResult";
    round.outcome = {
      valid,
      word: entry.word,
      authorName: author.name,
      authorId: author.id,
      challengerName: challenger.name,
      challengerId: challenger.id
    };
    round.challengeEntry = null;
    round.challengerId = null;
    round.remaining.challengeMs = 0;
    round.remaining.checkMs = 0;
    round.remaining.pauseMs = 5000;

    this.pushNotice({
      type: "challengeResult",
      ...round.outcome
    });
  }

  expireChallenge() {
    if (!this.round || this.round.phase !== "challenge") return;
    const challenger = this.room.players[this.round.challengerId];
    this.round.challengeEntry = null;
    this.round.challengerId = null;
    this.round.remaining.challengeMs = 0;
    this.room.broadcastState();
    this.room.toast(
      `No challenge — ${challenger ? challenger.name : "next player"}'s turn.`,
      "good"
    );
    if (this.round.history.length >= this.round.maxSteps) {
      this.endRound("steps");
    } else {
      this.advanceTurn();
    }
  }

  /* ---------------------------- timeouts ---------------------------- */
  handleTurnTimeout() {
    if (!this.round || this.round.phase !== "playing") return;
    const round = this.round;
    round.phase = "timeout";
    round.remaining.turnMs = 0;
    round.remaining.challengeMs = 0;
    round.remaining.pauseMs = 6000;
    const player = this.room.players[round.currentPlayer];
    player.active = false;
    player.eliminated = true;
    player.skips = 0;
    const forfeit = randomItem(FORFEITS);
    this.pushNotice({
      type: "timeout",
      playerName: player.name,
      playerId: player.id,
      forfeit,
      remaining: this.getActiveCount()
    });
  }

  continueFromTimeout() {
    if (!this.round) return;
    this.clearNotice();
    if (this.getActiveCount() === 0) {
      this.endRound("timeout");
    } else {
      this.advanceTurn();
    }
  }

  /* --------------------------- round endings --------------------------- */
  computeRankings() {
    const round = this.round;
    const rows = this.room.players.map((player) => {
      let best = null;
      round.history.forEach((entry) => {
        if (entry.playerId !== player.id) return;
        const distance = hamming(entry.word, round.target);
        if (
          !best ||
          distance < best.distance ||
          (distance === best.distance && entry.step < best.entry.step)
        ) {
          best = { distance, entry };
        }
      });
      return {
        player,
        entry: best ? best.entry : null,
        distance: best ? best.distance : Infinity,
        achievedStep: best ? best.entry.step : Infinity
      };
    });
    rows.sort(
      (a, b) =>
        a.distance - b.distance ||
        a.achievedStep - b.achievedStep ||
        a.player.id - b.player.id
    );
    return rows;
  }

  endRound(reason, winnerId = null) {
    if (!this.round) return;
    if (this.round.phase === "roundEnd" || this.round.phase === "final") return;
    const round = this.round;
    round.phase = "roundEnd";
    round.remaining.turnMs = 0;
    round.remaining.challengeMs = 0;
    round.remaining.checkMs = 0;
    round.remaining.pauseMs = 12000;
    round.challengeEntry = null;
    round.challengerId = null;

    const rankings = this.computeRankings();
    if (reason === "target" && winnerId !== null) {
      const winnerIndex = rankings.findIndex((row) => row.player.id === winnerId);
      if (winnerIndex > 0) {
        const [winnerRow] = rankings.splice(winnerIndex, 1);
        rankings.unshift(winnerRow);
      }
    }

    const first = rankings[0];
    const second = rankings[1];
    const firstHasWord = first && Number.isFinite(first.distance);
    const secondHasWord = second && Number.isFinite(second.distance);

    this.room.players.forEach((player) => {
      player.roundPoints = 0;
      const row = rankings.find((item) => item.player.id === player.id);
      player.roundDistance =
        row && Number.isFinite(row.distance) ? row.distance : round.target.length + 1;
      player.distanceSum += player.roundDistance;
    });

    if (firstHasWord && first) {
      first.player.roundPoints = 2;
      first.player.score += 2;
      first.player.roundWins += 1;
    }
    if (secondHasWord && second) {
      second.player.roundPoints = 1;
      second.player.score += 1;
    }

    const result = {
      reason,
      roundNumber: this.roundNumber,
      start: round.start,
      target: round.target,
      winnerId: firstHasWord && first ? first.player.id : null,
      secondId: secondHasWord && second ? second.player.id : null,
      rankings: rankings.map((row) => ({
        playerId: row.player.id,
        name: row.player.name,
        word: row.entry ? row.entry.word : null,
        distance: Number.isFinite(row.distance) ? row.distance : null,
        points: row.player.roundPoints
      }))
    };
    round.result = result;
    this.results.push(result);

    this.pushNotice({ type: "roundEnd", result });
  }

  continueFromRoundEnd() {
    if (!this.round || this.round.phase !== "roundEnd") return;
    this.clearNotice();
    if (this.roundNumber >= this.totalRounds) {
      this.showFinal();
    } else {
      this.roundNumber += 1;
      this.startRound();
    }
  }

  showFinal() {
    if (!this.round) return;
    this.round.phase = "final";
    this.round.remaining.pauseMs = 0;
    const standings = this.computeStandings();
    this.pushNotice({ type: "final", standings });
  }

  computeStandings() {
    return this.room.players
      .slice()
      .sort(
        (a, b) =>
          b.score - a.score ||
          b.roundWins - a.roundWins ||
          a.distanceSum - b.distanceSum ||
          a.id - b.id
      )
      .map((player, index) => ({
        rank: index + 1,
        playerId: player.id,
        name: player.name,
        color: player.color,
        score: player.score,
        roundWins: player.roundWins,
        distanceSum: player.distanceSum
      }));
  }

  returnToLobby() {
    this.round = null;
    this.notice = null;
    this.results = [];
    this.usedPairs.clear();
  }

  /* ------------------------------ clock ------------------------------ */
  tick(delta) {
    if (!this.round) return;
    const round = this.round;
    if (round.phase === "playing") {
      round.remaining.roundMs = Math.max(0, round.remaining.roundMs - delta);
      round.remaining.turnMs = Math.max(0, round.remaining.turnMs - delta);
      if (round.remaining.roundMs <= 0) {
        this.endRound("time");
      } else if (round.remaining.turnMs <= 0) {
        this.handleTurnTimeout();
      }
    } else if (round.phase === "challenge") {
      round.remaining.challengeMs = Math.max(0, round.remaining.challengeMs - delta);
      if (round.remaining.challengeMs <= 0) this.expireChallenge();
    } else if (round.phase === "challengeCheck") {
      round.remaining.checkMs = Math.max(0, round.remaining.checkMs - delta);
      if (round.remaining.checkMs <= 0) this.resolveChallenge();
    } else if (round.phase === "challengeResult" || round.phase === "timeout") {
      round.remaining.pauseMs = Math.max(0, round.remaining.pauseMs - delta);
      if (round.remaining.pauseMs <= 0) {
        if (round.phase === "timeout") this.continueFromTimeout();
        else {
          this.clearNotice();
          if (round.history.length >= round.maxSteps) this.endRound("steps");
          else this.advanceTurn();
        }
      }
    } else if (round.phase === "roundEnd") {
      round.remaining.pauseMs = Math.max(0, round.remaining.pauseMs - delta);
      if (round.remaining.pauseMs <= 0) this.continueFromRoundEnd();
    }
  }
}

export function defaultLobbySettings() {
  return {
    roundSeconds: DEFAULT_SETTINGS.roundSeconds,
    turnSeconds: DEFAULT_SETTINGS.turnSeconds,
    challengeSeconds: DEFAULT_SETTINGS.challengeSeconds,
    maxSteps: DEFAULT_SETTINGS.maxSteps
  };
}

export function playerPalette(index) {
  const palette = PLAYER_COLORS[index % PLAYER_COLORS.length];
  return { color: palette.ink, soft: palette.soft };
}
