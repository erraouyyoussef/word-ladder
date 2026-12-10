import {
  DICTIONARY,
  FORFEITS,
  PAIR_BANK,
  PLAYER_COLORS,
  TOTAL_ROUNDS
} from "../../shared/wordData.js";
import { changedIndex, hamming, validateMove } from "../../shared/rules.js";
import {
  flashScreen,
  forceCloseModal,
  launchConfetti,
  refs,
  shakeInput,
  showModal,
  showScreen,
  showToast
} from "./ui.js";
import {
  getPreviousWord,
  renderAll,
  renderTimers,
  updateInputPreview
} from "./render.js";
import { clamp, esc, randomItem } from "./utils.js";

/**
 * Local hot-seat controller. Owns its own game state and clock, while the
 * shared renderer draws exactly the same board as online play.
 */
export function createLocalGame({ settings, audio, onHome }) {
  let series = null;
  let round = null;
  let view = null;
  let lastFrame = performance.now();
  let challengeCheckTimer = null;

  const loop = setInterval(() => {
    const now = performance.now();
    const delta = clamp(now - lastFrame, 0, 250);
    lastFrame = now;
    if (!round) return;
    if (round.phase === "playing") {
      round.remaining.roundMs = Math.max(0, round.remaining.roundMs - delta);
      round.remaining.turnMs = Math.max(0, round.remaining.turnMs - delta);
      handleCountdownTicks();
      renderTimers(view);
      if (round.remaining.roundMs <= 0) handleRoundTimeUp();
      else if (round.remaining.turnMs <= 0) handleTurnTimeout();
    } else if (round.phase === "challenge") {
      round.remaining.challengeMs = Math.max(0, round.remaining.challengeMs - delta);
      handleChallengeTicks();
      renderTimers(view);
      if (round.remaining.challengeMs <= 0) handleChallengeExpired();
    }
  }, 80);

  function isActive() {
    return Boolean(round);
  }

  function getView() {
    return view;
  }

  function buildView() {
    view = { series, round, online: false, myPlayerId: null, connection: "local" };
    return view;
  }

  function render() {
    renderAll(view);
  }

  /* ----------------------------- setup ----------------------------- */
  function startSeries(setup) {
    audio.init();
    const difficulty = setup.difficulty;
    const players = [];
    for (let index = 0; index < setup.count; index += 1) {
      const palette = PLAYER_COLORS[index];
      players.push({
        id: index,
        name: String(setup.names[index] || `Player ${index + 1}`).trim().slice(0, 16) || `Player ${index + 1}`,
        color: palette.ink,
        soft: palette.soft,
        score: 0,
        roundWins: 0,
        distanceSum: 0,
        active: true,
        eliminated: false,
        skips: 0,
        roundPoints: 0,
        connected: true,
        isHost: index === 0
      });
    }
    series = {
      difficulty,
      roundNumber: 1,
      totalRounds: TOTAL_ROUNDS,
      players,
      usedPairs: new Set(),
      results: []
    };
    buildView();
    showScreen("game");
    startRound();
  }

  function pickPair() {
    const bank = PAIR_BANK[series.difficulty] || PAIR_BANK.easy;
    let available = bank.filter((pair) => !series.usedPairs.has(`${pair.start}>${pair.target}`));
    if (available.length === 0) {
      series.usedPairs.clear();
      available = bank.slice();
    }
    const pair = randomItem(available);
    series.usedPairs.add(`${pair.start}>${pair.target}`);
    return pair;
  }

  function startRound() {
    if (!series) return;
    forceCloseModal();
    clearTimeout(challengeCheckTimer);
    series.players.forEach((player) => {
      player.active = true;
      player.eliminated = false;
      player.skips = 0;
      player.roundDistance = Infinity;
      player.roundPoints = 0;
    });
    const pair = pickPair();
    round = {
      number: series.roundNumber,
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
      remaining: {
        roundMs: settings.roundSeconds * 1000,
        turnMs: settings.turnSeconds * 1000,
        challengeMs: 0,
        checkMs: 0,
        pauseMs: 0
      },
      challengeEntry: null,
      challengerId: null,
      phaseBeforePause: null,
      lastTurnTickSec: null,
      lastChallengeTickSec: null,
      result: null
    };
    buildView();
    refs.wordInput.maxLength = round.target.length;
    refs.wordInput.value = "";
    refs.errorMsg.textContent = "";
    beginTurn(0);
    showToast(`Round ${series.roundNumber} · Turn ${round.start} into ${round.target}`, "good");
  }

  function goHome() {
    forceCloseModal();
    clearTimeout(challengeCheckTimer);
    series = null;
    round = null;
    view = null;
    document.body.classList.remove("in-game", "screen-critical");
    refs.flashLayer.className = "flash-layer";
    refs.confettiLayer.innerHTML = "";
    if (typeof onHome === "function") onHome();
  }

  /* ---------------------------- timer ticks ---------------------------- */
  function handleCountdownTicks() {
    const turnSecondsLeft = Math.ceil(round.remaining.turnMs / 1000);
    if (turnSecondsLeft !== round.lastTurnTickSec) {
      round.lastTurnTickSec = turnSecondsLeft;
      if (turnSecondsLeft > 0 && turnSecondsLeft <= 5) audio.tick(turnSecondsLeft <= 2);
    }
  }

  function handleChallengeTicks() {
    const challengeSecondsLeft = Math.ceil(round.remaining.challengeMs / 1000);
    if (challengeSecondsLeft !== round.lastChallengeTickSec) {
      round.lastChallengeTickSec = challengeSecondsLeft;
      if (challengeSecondsLeft > 0 && challengeSecondsLeft <= 3) audio.tick(true);
    }
  }

  function handleRoundTimeUp() {
    if (!round || round.phase !== "playing") return;
    audio.buzzer();
    flashScreen("red");
    endRound("time");
  }

  function handleTurnTimeout() {
    if (!round || round.phase !== "playing") return;
    round.phase = "timeout";
    round.remaining.turnMs = 0;
    const player = series.players[round.currentPlayer];
    player.active = false;
    player.eliminated = true;
    player.skips = 0;
    document.body.classList.remove("screen-critical");
    audio.buzzer();
    flashScreen("red");
    render();
    const forfeit = randomItem(FORFEITS);
    const remaining = getActiveCount();
    showModal({
      kind: "modal-danger",
      eyebrow: "TURN TIMER · 0 SECONDS",
      title: "TIME OUT!",
      body: `
        <div class="big-mark">
          <div class="big-mark-icon" aria-hidden="true">✕</div>
          <div class="big-mark-copy">
            <strong>${esc(player.name)} is out for this round.</strong>
            <span>The ladder keeps moving without them — but their words still count at the finish.</span>
          </div>
        </div>
        <div class="forfeit-card"><p>${esc(forfeit)}</p></div>
        <p class="modal-note">Round clock is paused while the forfeit is served.</p>`,
      actions: [{
        label: remaining > 0 ? "PASS THE MARKER" : "END THE ROUND",
        style: "btn-primary",
        onClick: () => {
          if (getActiveCount() === 0) endRound("timeout");
          else advanceTurn();
        }
      }],
      dismissible: false
    });
  }

  /* ----------------------------- turn flow ----------------------------- */
  function getActiveCount() {
    return series.players.filter((player) => player.active).length;
  }

  function nextActiveIndex(fromIndex) {
    const count = series.players.length;
    for (let step = 1; step <= count; step += 1) {
      const index = (fromIndex + step) % count;
      if (series.players[index].active) return index;
    }
    return -1;
  }

  function beginTurn(index, skippedNames = []) {
    if (!round || !series) return;
    const player = series.players[index];
    if (!player || !player.active) {
      const fallback = nextActiveIndex(Number.isInteger(index) ? index : 0);
      if (fallback < 0) {
        endRound("timeout");
        return;
      }
      index = fallback;
    }
    round.currentPlayer = index;
    round.phase = "playing";
    round.challengeEntry = null;
    round.challengerId = null;
    round.remaining.turnMs = round.turnSeconds * 1000;
    round.remaining.challengeMs = 0;
    round.remaining.checkMs = 0;
    round.lastTurnTickSec = null;
    round.lastChallengeTickSec = null;
    lastFrame = performance.now();
    refs.wordInput.value = "";
    refs.wordInput.disabled = false;
    refs.submitBtn.disabled = false;
    refs.errorMsg.textContent = "";
    refs.wordForm.hidden = false;
    refs.challengePanel.hidden = true;
    document.body.classList.remove("screen-critical");
    render();
    audio.pass();
    if (skippedNames.length > 0) showToast(`${skippedNames.join(" & ")} skipped a turn.`, "danger");
    if (window.matchMedia("(pointer: fine)").matches) {
      setTimeout(() => {
        if (round && round.phase === "playing") refs.wordInput.focus({ preventScroll: true });
      }, 60);
    }
  }

  function advanceTurn() {
    if (!round || !series) return;
    if (round.phase === "roundEnd" || round.phase === "final") return;
    const activeCount = getActiveCount();
    if (activeCount === 0) {
      endRound("timeout");
      return;
    }
    if (activeCount === 1) {
      const only = series.players.findIndex((player) => player.active);
      if (only < 0) {
        endRound("timeout");
        return;
      }
      series.players[only].skips = 0;
      beginTurn(only);
      return;
    }
    const skipped = [];
    let candidate = round.currentPlayer;
    let started = false;
    const maxAttempts = series.players.length * 3;
    for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
      candidate = nextActiveIndex(candidate);
      if (candidate < 0) break;
      const player = series.players[candidate];
      if (player.skips > 0) {
        player.skips -= 1;
        skipped.push(player.name);
        continue;
      }
      round.currentPlayer = candidate;
      beginTurn(candidate, skipped);
      started = true;
      break;
    }
    if (!started) {
      const fallback = nextActiveIndex(round.currentPlayer);
      if (fallback < 0) endRound("timeout");
      else {
        series.players[fallback].skips = 0;
        beginTurn(fallback, skipped);
      }
    }
  }

  /* --------------------------- submissions --------------------------- */
  function handleSubmit(event) {
    if (event) event.preventDefault();
    if (!round || round.phase !== "playing") return;
    audio.init();
    const word = String(refs.wordInput.value || "").toUpperCase().trim();
    const validation = validateMove({
      word,
      previousWord: getPreviousWord(view),
      startWord: round.start,
      history: round.history,
      difficulty: series.difficulty,
      lastChangedIndex: round.lastChangedIndex
    });
    if (!validation.ok) {
      refs.errorMsg.textContent = validation.message;
      shakeInput();
      audio.error();
      return;
    }

    const previous = getPreviousWord(view);
    const index = changedIndex(previous, word);
    const entry = {
      id: `${Date.now()}-${round.history.length}`,
      word,
      playerId: round.currentPlayer,
      changedIndex: index,
      step: round.history.length + 1
    };
    round.history.push(entry);
    round.lastChangedIndex = index;
    round.challengeEntry = entry;

    refs.errorMsg.textContent = "";
    refs.wordInput.value = "";
    updateInputPreview(view);
    render();
    audio.valid();
    flashScreen("green");

    if (word === round.target) {
      endRound("target", round.currentPlayer);
      return;
    }
    if (getActiveCount() < 2) {
      showToast("No challengers left — keep climbing!", "good");
      if (round.history.length >= round.maxSteps) endRound("steps");
      else advanceTurn();
      return;
    }
    startChallengeWindow(entry);
  }

  function handleInput() {
    if (!view || !round) return;
    const length = round ? round.target.length : 5;
    const clean = refs.wordInput.value.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, length);
    if (refs.wordInput.value !== clean) refs.wordInput.value = clean;
    refs.errorMsg.textContent = "";
    updateInputPreview(view);
  }

  /* ---------------------------- challenges ---------------------------- */
  function startChallengeWindow(entry) {
    if (!round || !series) return;
    const challengerId = nextActiveIndex(round.currentPlayer);
    if (challengerId < 0 || getActiveCount() < 2) {
      advanceTurn();
      return;
    }
    round.phase = "challenge";
    round.challengeEntry = entry;
    round.challengerId = challengerId;
    round.remaining.challengeMs = round.challengeSeconds * 1000;
    round.lastChallengeTickSec = null;
    lastFrame = performance.now();
    document.body.classList.remove("screen-critical");
    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    render();
    audio.challengeAlarm();
    flashScreen("gold");
  }

  function handleChallenge() {
    if (!round || round.phase !== "challenge") return;
    audio.init();
    round.phase = "challengeCheck";
    round.remaining.checkMs = 900;
    refs.challengeBtn.disabled = true;
    refs.challengeBtn.textContent = "CHECKING…";
    document.body.classList.remove("screen-critical");
    render();
    showModal({
      kind: "modal-danger",
      eyebrow: "CHALLENGE FILED",
      title: "ROLLING THE DICTIONARY…",
      body: `
        <div class="big-mark gold">
          <div class="big-mark-icon" aria-hidden="true">?</div>
          <div class="big-mark-copy">
            <strong>${esc(series.players[round.challengerId].name)} smells a bluff.</strong>
            <span>Timers are frozen while the word is checked.</span>
          </div>
        </div>`,
      actions: [],
      dismissible: false
    });
    clearTimeout(challengeCheckTimer);
    challengeCheckTimer = setTimeout(resolveChallenge, 620);
  }

  function resolveChallenge() {
    if (!round || round.phase !== "challengeCheck" || !round.challengeEntry) return;
    const entry = round.challengeEntry;
    const author = series.players[entry.playerId];
    const challenger = series.players[round.challengerId];
    const valid = DICTIONARY.has(entry.word.toLowerCase());

    if (valid) {
      challenger.skips += 1;
      flashScreen("red");
      audio.error();
    } else {
      const index = round.history.findIndex((item) => item.id === entry.id);
      if (index >= 0) round.history.splice(index, 1);
      round.lastChangedIndex = round.history.length
        ? round.history[round.history.length - 1].changedIndex
        : null;
      author.skips += 1;
      flashScreen("red");
      audio.buzzer();
    }

    round.challengeEntry = null;
    round.phase = "challengeResult";
    render();

    const title = valid ? "IT'S A REAL WORD!" : "BLUFF ERASED!";
    const eyebrow = valid ? "CHALLENGE FAILED" : "CHALLENGE SUCCESSFUL";
    const markIcon = valid ? "✓" : "✕";
    const body = valid
      ? `<div class="big-mark good">
           <div class="big-mark-icon" aria-hidden="true">${markIcon}</div>
           <div class="big-mark-copy">
             <strong>${esc(entry.word)} is in the Word Ladder dictionary.</strong>
             <span>${esc(challenger.name)} loses the challenge and skips their next turn. ${esc(entry.word)} stays on the ladder.</span>
           </div>
         </div>
         <p class="modal-note">The next active player will keep the ladder moving after the skipped turn.</p>`
      : `<div class="big-mark">
           <div class="big-mark-icon" aria-hidden="true">${markIcon}</div>
           <div class="big-mark-copy">
             <strong>${esc(entry.word)} isn't in the dictionary.</strong>
             <span>The word is erased from the ladder. ${esc(author.name)} skips their next turn.</span>
           </div>
         </div>
         <p class="modal-note">The previous word is back in play. The challenge cost ${esc(author.name)} their next turn.</p>`;

    showModal({
      kind: valid ? "modal-danger" : "modal-win",
      eyebrow,
      title,
      body,
      actions: [{
        label: "BACK TO THE LADDER",
        style: "btn-primary",
        onClick: () => {
          if (!round) return;
          if (round.history.length >= round.maxSteps) endRound("steps");
          else advanceTurn();
        }
      }],
      dismissible: false
    });
  }

  function handleChallengeExpired() {
    if (!round || round.phase !== "challenge") return;
    audio.pass();
    const challenger = series.players[round.challengerId];
    round.challengeEntry = null;
    round.challengerId = null;
    round.remaining.challengeMs = 0;
    render();
    showToast(`No challenge — ${challenger ? challenger.name : "next player"}'s turn.`, "good");
    if (round.history.length >= round.maxSteps) endRound("steps");
    else advanceTurn();
  }

  /* ------------------------------ scoring ------------------------------ */
  function computeRankings() {
    const rows = series.players.map((player) => {
      let best = null;
      round.history.forEach((entry) => {
        if (entry.playerId !== player.id) return;
        const distance = hamming(entry.word, round.target);
        if (!best || distance < best.distance || (distance === best.distance && entry.step < best.entry.step)) {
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
    rows.sort((a, b) =>
      a.distance - b.distance ||
      a.achievedStep - b.achievedStep ||
      a.player.id - b.player.id
    );
    return rows;
  }

  function computeStandings() {
    return series.players.slice().sort((a, b) =>
      b.score - a.score ||
      b.roundWins - a.roundWins ||
      a.distanceSum - b.distanceSum ||
      a.id - b.id
    );
  }

  function endRound(reason, winnerId = null) {
    if (!round || !series) return;
    if (round.phase === "roundEnd" || round.phase === "final") return;
    round.phase = "roundEnd";
    round.remaining.turnMs = 0;
    round.challengeEntry = null;
    round.challengerId = null;
    document.body.classList.remove("screen-critical");
    clearTimeout(challengeCheckTimer);

    const rankings = computeRankings();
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

    series.players.forEach((player) => {
      player.roundPoints = 0;
      const row = rankings.find((item) => item.player.id === player.id);
      player.roundDistance = row && Number.isFinite(row.distance) ? row.distance : round.target.length + 1;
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
      roundNumber: series.roundNumber,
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
    series.results.push(result);
    render();

    if (reason === "target") {
      audio.victory();
      flashScreen("green");
    } else if (reason === "steps") {
      flashScreen("red");
    }

    const roundWinner = firstHasWord && first ? first.player : null;
    let title = "NO WORDS LANDED";
    if (reason === "target" && roundWinner) title = `${roundWinner.name} HITS THE TARGET!`;
    else if (reason === "time" && roundWinner) title = "TIME'S UP — CLOSEST WINS!";
    else if (reason === "steps" && roundWinner) title = "STEP LIMIT — CLOSEST WINS!";
    else if (reason === "timeout" && roundWinner) title = "LAST WORD WINS!";

    const headline = roundWinner
      ? `<div class="big-mark gold">
          <div class="big-mark-icon" aria-hidden="true">👑</div>
          <div class="big-mark-copy">
            <strong>${esc(roundWinner.name)} wins Round ${series.roundNumber} and takes +2 points.</strong>
            <span>${esc(
              first.distance === 0
                ? `${round.target} was nailed exactly.`
                : `${first.entry ? first.entry.word : "—"} was ${first.distance} letter${first.distance === 1 ? "" : "s"} from ${round.target}.`
            )}</span>
          </div>
        </div>`
      : `<div class="big-mark">
          <div class="big-mark-icon" aria-hidden="true">—</div>
          <div class="big-mark-copy">
            <strong>No valid words on the board.</strong>
            <span>No points are awarded for this round.</span>
          </div>
        </div>`;

    const rankingHtml = rankings.map((row, index) => {
      const points = row.player.roundPoints;
      const distance = Number.isFinite(row.distance) ? `${row.distance} away` : "no word";
      return `<div class="ranking-row ${index === 0 && firstHasWord ? "is-first" : ""} ${index === 1 && secondHasWord ? "is-second" : ""}">
        <span class="rank-number">${index + 1}</span>
        <span class="rank-person">
          <span class="score-dot" style="--pc:${row.player.color}">P${row.player.id + 1}</span>
          <span class="rank-text">
            <span class="rank-name">${esc(row.player.name)}</span>
            <span class="rank-word">${esc(row.entry ? row.entry.word : "—")}</span>
          </span>
        </span>
        <span class="rank-distance">${esc(distance)}</span>
        <span class="rank-pts ${points === 0 ? "zero" : ""}">${points > 0 ? `+${points}` : "—"}</span>
      </div>`;
    }).join("");

    const totals = series.players.map((player) => `
      <span class="total-chip" style="--pc:${player.color}">
        <span class="score-dot">P${player.id + 1}</span>
        ${esc(player.name)} <b>${player.score}</b>
      </span>`).join("");

    const isLastRound = series.roundNumber >= series.totalRounds;
    showModal({
      kind: "modal-win",
      eyebrow: `ROUND ${series.roundNumber} COMPLETE · ${
        reason === "target" ? "TARGET REACHED" : reason === "time" ? "ROUND CLOCK EXPIRED" : reason === "steps" ? "STEP LIMIT REACHED" : "ELIMINATIONS"
      }`,
      title,
      body: `${headline}
        <div class="ranking">${rankingHtml}</div>
        <div class="series-scoreboard">${totals}</div>
        <p class="modal-note">1st place +2 points · 2nd place +1 point. Close-distance ties go to whoever reached that distance first.</p>`,
      actions: [
        {
          label: isLastRound ? "CROWN THE CHAMPION" : "NEXT ROUND",
          style: "btn-primary",
          onClick: () => {
            if (isLastRound) showFinal();
            else {
              series.roundNumber += 1;
              startRound();
            }
          }
        },
        { label: "QUIT TO HOME", style: "btn-ghost", onClick: () => goHome() }
      ],
      dismissible: false
    });
  }

  function showFinal() {
    if (!series || !round) return;
    round.phase = "final";
    document.body.classList.remove("screen-critical");
    render();
    const standings = computeStandings();
    const champion = standings[0];
    const tiedAtTop = standings.length > 1 &&
      standings[1].score === champion.score &&
      standings[1].roundWins === champion.roundWins;
    audio.victory();
    flashScreen("gold");
    launchConfetti();

    const podium = standings.map((player, index) => `
      <div class="podium-row ${index === 0 ? "first" : ""}">
        <span class="podium-rank">${index === 0 ? "👑" : index + 1}</span>
        <span class="podium-person">
          <span class="score-dot" style="--pc:${player.color}">P${player.id + 1}</span>
          <span class="podium-name">${esc(player.name)}</span>
        </span>
        <span class="podium-score">${player.score} <small>PTS · ${player.roundWins} WIN${player.roundWins === 1 ? "" : "S"}</small></span>
      </div>`).join("");

    showModal({
      kind: "modal-win",
      eyebrow: "THREE ROUNDS · ONE CHAMPION",
      title: "SERIES COMPLETE!",
      body: `
        <div class="champion-banner">
          <span class="champion-crown" aria-hidden="true">👑</span>
          <small>GRAND CHAMPION</small>
          <span class="champion-name">${esc(champion.name)}</span>
          <small>${champion.score} POINTS · ${champion.roundWins} ROUND WIN${champion.roundWins === 1 ? "" : "S"}</small>
        </div>
        <div class="podium">${podium}</div>
        ${tiedAtTop
          ? `<p class="modal-note"><strong>Tiebreaker applied:</strong> round wins, then closest total distance decided the crown.</p>`
          : `<p class="modal-note">Final standings are ordered by points, then round wins, then closest total distance.</p>`}`,
      actions: [
        {
          label: "REMATCH",
          style: "btn-primary",
          onClick: () => {
            series.players.forEach((player) => {
              player.score = 0;
              player.roundWins = 0;
              player.distanceSum = 0;
              player.roundPoints = 0;
              player.roundDistance = Infinity;
            });
            series.roundNumber = 1;
            series.results = [];
            series.usedPairs.clear();
            startRound();
          }
        },
        { label: "NEW SETUP", style: "btn-ghost", onClick: () => goHome() }
      ],
      dismissible: false
    });
  }

  /* ---------------------------- modal pausing ---------------------------- */
  function pauseForModal() {
    if (!round) return;
    if (round.phase === "playing" || round.phase === "challenge") {
      round.phaseBeforePause = round.phase;
      round.phase = "paused";
      lastFrame = performance.now();
      document.body.classList.remove("screen-critical");
      renderTimers(view);
    }
  }

  function resumeAfterModal() {
    if (!round || round.phase !== "paused" || !round.phaseBeforePause) return;
    round.phase = round.phaseBeforePause;
    round.phaseBeforePause = null;
    lastFrame = performance.now();
    render();
  }

  function openQuitConfirm() {
    if (!isActive()) return;
    pauseForModal();
    showModal({
      kind: "modal-danger",
      eyebrow: "LEAVING THE TABLE",
      title: "QUIT THE SERIES?",
      body: `<p>All scores, round progress and ladder history will be lost. The current round will not be saved.</p>
        <div class="big-mark">
          <div class="big-mark-icon" aria-hidden="true">!</div>
          <div class="big-mark-copy">
            <strong>The marker is still warm.</strong>
            <span>Stay if you want one more shot at the target.</span>
          </div>
        </div>`,
      actions: [
        { label: "KEEP PLAYING", style: "btn-primary" },
        { label: "QUIT TO HOME", style: "btn-danger", onClick: () => goHome() }
      ],
      dismissible: true,
      onClose: resumeAfterModal
    });
  }

  function destroy() {
    clearInterval(loop);
    clearTimeout(challengeCheckTimer);
  }

  return {
    startSeries,
    goHome,
    handleSubmit,
    handleInput,
    handleChallenge,
    pauseForModal,
    resumeAfterModal,
    openQuitConfirm,
    isActive,
    getView,
    render,
    destroy,
    get series() {
      return series;
    },
    get round() {
      return round;
    }
  };
}
