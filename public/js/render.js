import { DIFFICULTIES } from "../../shared/wordData.js";
import { changedIndex, hamming } from "../../shared/rules.js";
import { refs } from "./ui.js";
import { clamp, esc } from "./utils.js";

export function getPreviousWord(view) {
  const round = view && view.round;
  if (!round) return "";
  return round.history.length ? round.history[round.history.length - 1].word : round.start;
}

function isChallengePhase(round) {
  return round.phase === "challenge" || round.phase === "challengeCheck";
}

export function renderAll(view) {
  if (!view || !view.round || !view.series) return;
  renderChrome(view);
  renderLadder(view);
  renderStepProgress(view);
  renderTurn(view);
  renderTimers(view);
  renderChallenge(view);
  renderRoster(view);
  updateInputPreview(view);
}

export function renderChrome(view) {
  const { series, round } = view;
  const difficulty = DIFFICULTIES[series.difficulty] || DIFFICULTIES.easy;
  refs.roundNum.textContent = String(series.roundNumber);
  refs.roundTotal.textContent = String(series.totalRounds);
  refs.difficultyBadge.textContent = difficulty.label;
  refs.difficultyBadge.style.setProperty("--diff-color", difficulty.color);
  refs.difficultyBadge.style.background = difficulty.color;
  refs.boardStart.textContent = round.start;
  refs.boardTarget.textContent = round.target;
  refs.targetWord.textContent = round.target;
  refs.turnTarget.textContent = round.target;
  refs.hardRuleNote.hidden = series.difficulty !== "hard";
  refs.wordInput.maxLength = round.target.length;
  renderScoreStrip(view);

  if (view.online) {
    if (refs.onlineRoomChip) {
      refs.onlineRoomChip.hidden = false;
      refs.onlineRoomChip.textContent = `ROOM ${view.roomCode || ""}`;
    }
    if (refs.connectionBadge) {
      refs.connectionBadge.hidden = false;
      const state = view.connection || "online";
      refs.connectionBadge.textContent =
        state === "online" ? "● ONLINE" : state === "reconnecting" ? "● RECONNECTING" : "● OFFLINE";
      refs.connectionBadge.className = `connection-badge is-${state}`;
    }
  } else {
    if (refs.onlineRoomChip) refs.onlineRoomChip.hidden = true;
    if (refs.connectionBadge) refs.connectionBadge.hidden = true;
  }
}

export function renderScoreStrip(view) {
  const { series } = view;
  refs.scoreStrip.innerHTML = series.players.map((player) => `
    <span class="score-chip ${view.online && player.id === view.myPlayerId ? "is-you" : ""}"
      style="--pc:${player.color}" title="${esc(player.name)} · ${player.score} points">
      <span class="score-dot">P${player.id + 1}</span>
      <span>${esc(player.name)}</span>
      <b>${player.score}</b>
    </span>`).join("");
}

export function renderLadder(view) {
  const { series, round } = view;
  const entries = round.history;
  let html = `
    <div class="ladder-row start-row">
      <div class="step-marker">START</div>
      <div class="word-block">
        <span class="board-word start-word">${esc(round.start)}</span>
        <span class="word-author">opening word</span>
      </div>
      <span class="word-side">OPEN</span>
    </div>`;

  if (entries.length === 0) {
    html += `<div class="empty-ladder">No moves yet. Change exactly one letter from ${esc(round.start)}.</div>`;
  } else {
    entries.forEach((entry, index) => {
      const player = series.players[entry.playerId];
      const pending = isChallengePhase(round);
      const isLast = index === entries.length - 1;
      const spot = entry.changedIndex >= 0 ? `SPOT ${entry.changedIndex + 1}` : "ONE LETTER";
      html += `
        <div class="ladder-row ${isLast ? "is-last" : ""} ${isLast && pending ? "is-pending" : ""}">
          <div class="step-marker">${index + 1}</div>
          <div class="word-block">
            <span class="board-word" style="--pc:${player ? player.color : "#2563eb"}">${esc(entry.word)}</span>
            <span class="word-author"><span class="score-dot" style="--pc:${player ? player.color : "#2563eb"}">P${entry.playerId + 1}</span>${esc(player ? player.name : "Player")}</span>
          </div>
          <span class="word-side">${isLast && pending ? "CHECK?" : spot}</span>
        </div>`;
    });
  }
  refs.ladderList.innerHTML = html;
  requestAnimationFrame(() => {
    refs.ladderScroll.scrollTop = refs.ladderScroll.scrollHeight;
  });
}

export function renderStepProgress(view) {
  const { round } = view;
  refs.stepCount.textContent = `${round.history.length} / ${round.maxSteps}`;
  let html = "";
  for (let index = 0; index < round.maxSteps; index += 1) {
    const filled = index < round.history.length;
    const isLast = filled && index === round.history.length - 1;
    const near = !filled && index >= round.maxSteps - 2;
    html += `<span class="step-dot ${filled ? "is-filled" : ""} ${isLast ? "is-last" : ""} ${near ? "is-near" : ""}"></span>`;
  }
  refs.stepDots.innerHTML = html;
}

export function renderTurn(view) {
  const { series, round } = view;
  const phase = round.phase;
  const challengePhase = isChallengePhase(round);
  const shownPlayer = challengePhase && round.challengerId !== null
    ? series.players[round.challengerId]
    : series.players[round.currentPlayer];
  if (!shownPlayer) return;

  const isOnline = Boolean(view.online);
  const myTurn = !isOnline || view.myPlayerId === round.currentPlayer;
  const isMyChallenge = !isOnline || view.myPlayerId === round.challengerId;

  refs.turnBanner.style.setProperty("--pc", shownPlayer.color);
  refs.turnBanner.style.setProperty("--pcs", shownPlayer.soft);
  refs.turnPlayerBadge.style.background = shownPlayer.color;
  refs.turnPlayerBadge.textContent = `P${shownPlayer.id + 1}`;
  refs.turnPlayerBadge.style.opacity = shownPlayer.eliminated ? ".5" : "1";
  refs.turnPlayerName.textContent = shownPlayer.name;
  refs.turnTarget.textContent = round.target;

  let kicker = "ON THE MARKER";
  let sub = `Change one letter from ${getPreviousWord(view)}`;
  if (challengePhase) {
    kicker = isMyChallenge ? "CHALLENGE OR PASS" : "CHALLENGE WINDOW";
    sub = isMyChallenge
      ? `P${shownPlayer.id + 1}, is the last word real?`
      : `Waiting for ${shownPlayer.name} to challenge.`;
  } else if (phase === "challengeCheck") {
    kicker = "CHECKING THE WORD";
    sub = "The dictionary is deciding.";
  } else if (phase === "challengeResult") {
    kicker = "CHALLENGE SETTLED";
    sub = "Check the result card.";
  } else if (phase === "timeout") {
    kicker = "TIME OUT";
    sub = "This player is out for the round.";
  } else if (phase === "roundEnd") {
    kicker = "ROUND COMPLETE";
    sub = "Check the scorecard.";
  } else if (phase === "final") {
    kicker = "SERIES COMPLETE";
    sub = "The champ has been decided.";
  } else if (!myTurn) {
    kicker = "ON THE MARKER";
    sub = `Waiting for ${shownPlayer.name} to submit a word.`;
  } else if (isOnline) {
    kicker = "YOUR TURN";
  }
  if (phase === "playing" && shownPlayer.skips > 0) {
    kicker = "SKIP BANKED";
    sub = "Their next turn will be skipped.";
  }
  refs.turnKicker.textContent = kicker;
  refs.turnSub.textContent = sub;

  const playing = phase === "playing";
  const canType = playing && (!isOnline || view.myPlayerId === round.currentPlayer);
  refs.wordForm.hidden = !playing;
  refs.challengePanel.hidden = !challengePhase;
  refs.wordInput.disabled = !canType;
  refs.submitBtn.disabled = !canType;
  refs.wordInput.placeholder = canType ? "TYPE WORD" : playing ? "WAITING…" : "PAUSED";
  refs.inputHint.textContent = `${round.target.length} letters · exactly one letter different`;

  if (series.difficulty === "hard") {
    refs.hardRuleHint.hidden = false;
    refs.hardRuleHint.textContent = round.lastChangedIndex === null
      ? "Any letter spot is fair game."
      : `Next move: not spot ${round.lastChangedIndex + 1}`;
  } else {
    refs.hardRuleHint.hidden = true;
  }
  refs.prevWord.textContent = getPreviousWord(view);
}

export function updateInputPreview(view) {
  const { series, round } = view;
  if (!round) return;
  const previous = getPreviousWord(view);
  const value = (refs.wordInput.value || "").toUpperCase();
  const length = round.target.length;
  let html = "";
  for (let index = 0; index < length; index += 1) {
    const char = value[index] || "·";
    const changed = Boolean(value[index]) && previous[index] && value[index] !== previous[index];
    html += `<span class="diff-letter ${changed ? "is-changed" : ""} ${value[index] ? "" : "is-spacer"}">${esc(char)}</span>`;
  }
  refs.diffPreview.innerHTML = html;

  if (!value) {
    refs.inputHint.textContent = `${length} letters · exactly one letter different`;
    return;
  }
  const distance = hamming(value, previous);
  if (value.length !== length) {
    refs.inputHint.textContent = `${value.length}/${length} letters · keep going`;
  } else if (value === previous) {
    refs.inputHint.textContent = "That's the same word — change one letter.";
  } else if (distance === 1) {
    if (series.difficulty === "hard" && round.lastChangedIndex !== null) {
      const spot = changedIndex(previous, value);
      if (spot === round.lastChangedIndex) {
        refs.inputHint.textContent = `Hard rule: spot ${spot + 1} was used last turn.`;
      } else {
        refs.inputHint.textContent = "One letter changed · ready to submit.";
      }
    } else {
      refs.inputHint.textContent = "One letter changed · ready to submit.";
    }
  } else {
    refs.inputHint.textContent = `Change exactly one letter · ${distance} are different.`;
  }
}

export function renderTimers(view) {
  const { round } = view;
  if (!round || !round.remaining) return;
  const { roundMs = 0, turnMs = 0, challengeMs = 0 } = round.remaining;
  const roundPercent = clamp((roundMs / (round.roundSeconds * 1000)) * 100, 0, 100);
  const turnPercent = clamp((turnMs / (round.turnSeconds * 1000)) * 100, 0, 100);
  const roundSecondsLeft = Math.max(0, Math.ceil(roundMs / 1000));
  const turnSecondsLeft = Math.max(0, Math.ceil(turnMs / 1000));

  refs.roundTimerText.textContent = `${roundSecondsLeft}s`;
  refs.turnTimerText.textContent = `${turnSecondsLeft}s`;
  refs.roundTimerBar.style.width = `${roundPercent}%`;
  refs.turnTimerBar.style.width = `${turnPercent}%`;

  refs.roundTimerBar.classList.toggle("is-low", roundPercent <= 25);
  refs.turnTimerBar.classList.toggle("is-low", turnPercent <= 25);
  refs.roundTimerCard.classList.toggle("is-low", roundPercent <= 25);
  refs.turnTimerCard.classList.toggle("is-low", turnPercent <= 25);
  refs.turnTimerCard.classList.toggle("is-critical", round.phase === "playing" && turnMs <= 2000);
  refs.turnTimerCard.classList.toggle("is-paused", isChallengePhase(round));
  const critical = round.phase === "playing" && turnMs <= 2000;
  document.body.classList.toggle("screen-critical", critical);
  if (round.phase === "challenge") updateChallengeProgress(round, challengeMs);
}

export function renderChallenge(view) {
  const { round } = view;
  if (!round) return;
  const active = isChallengePhase(round);
  refs.challengePanel.hidden = !active;
  if (!active) {
    refs.challengeTimerText.textContent = String(round.challengeSeconds);
    refs.challengeBar.style.width = "100%";
    return;
  }
  const challenger = view.series.players[round.challengerId];
  const isOnline = Boolean(view.online);
  const isMine = !isOnline || view.myPlayerId === round.challengerId;
  refs.challengeName.textContent = challenger ? challenger.name : "Next player";
  if (refs.challengeSub) {
    refs.challengeSub.textContent = isMine
      ? "Hit the button if that's a bluff. No challenge? Play passes automatically."
      : `${challenger ? challenger.name : "The next player"} is deciding whether to challenge.`;
  }
  refs.challengeBtn.disabled = round.phase === "challengeCheck" || !isMine;
  if (round.phase === "challengeCheck") {
    refs.challengeBtn.textContent = "CHECKING…";
  } else if (!isMine) {
    refs.challengeBtn.textContent = "WAITING…";
  } else {
    refs.challengeBtn.textContent = "🚨 CHALLENGE WORD";
  }
  updateChallengeProgress(round, round.remaining.challengeMs);
}

export function updateChallengeProgress(round, remainingMs) {
  const total = Math.max(1, round.challengeSeconds * 1000);
  const percent = clamp((remainingMs / total) * 100, 0, 100);
  refs.challengeTimerText.textContent = String(Math.max(0, Math.ceil(remainingMs / 1000)));
  refs.challengeBar.style.width = `${percent}%`;
  refs.challengeTimerText.style.color = remainingMs <= 3000 ? "var(--red)" : "";
}

export function renderRoster(view) {
  const { series, round } = view;
  const activeCount = series.players.filter((player) => player.active).length;
  refs.soloNote.hidden = activeCount !== 1;
  const challengePhase = isChallengePhase(round);
  const isOnline = Boolean(view.online);
  refs.roster.innerHTML = series.players.map((player) => {
    const isCurrent = player.id === round.currentPlayer && round.phase === "playing";
    const isChallenger = challengePhase && player.id === round.challengerId;
    let status = "READY";
    if (player.left) status = "LEFT";
    else if (!isOnline ? false : player.connected === false) status = "OFFLINE";
    else if (player.eliminated) status = "ELIMINATED";
    else if (isCurrent) status = "ON THE MARKER";
    else if (isChallenger) status = "CHALLENGING";
    else if (player.skips > 0) status = "SKIP NEXT";
    const you = isOnline && player.id === view.myPlayerId;
    return `
      <div class="player-card ${isCurrent || isChallenger ? "is-active" : ""} ${player.eliminated || player.left ? "is-out" : ""} ${you ? "is-you" : ""}"
        style="--pc:${player.color};--pcs:${player.soft}"
        ${isCurrent ? 'aria-current="true"' : ""}>
        <span class="score-dot">P${player.id + 1}</span>
        <span class="player-info">
          <span class="player-name">${esc(player.name)}${you ? ' <span class="you-tag">YOU</span>' : ""}${player.isHost ? ' <span class="host-tag" title="Room host">★</span>' : ""}</span>
          <span class="player-status">${status}</span>
        </span>
        <span class="player-score">${player.score}<small> PTS</small></span>
        ${player.skips > 0 ? `<span class="skip-tag">Skip ×${player.skips}</span>` : ""}
      </div>`;
  }).join("");
}
