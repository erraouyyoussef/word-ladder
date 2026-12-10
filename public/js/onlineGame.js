import { validateMove } from "../../shared/rules.js";
import {
  closeModal,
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
  renderChallenge,
  renderChrome,
  renderTimers,
  updateInputPreview
} from "./render.js";
import { copyText, esc, normalizeCode } from "./utils.js";

const SESSION_KEY = "wordLadderRoom.v1";
const PROFILE_KEY = "wordLadderProfile.v1";

function readSession() {
  try {
    const parsed = JSON.parse(sessionStorage.getItem(SESSION_KEY) || "null");
    if (parsed && parsed.code && parsed.token) return parsed;
  } catch (error) {
    /* ignore corrupt storage */
  }
  return null;
}

function writeSession(session) {
  try {
    if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
    else sessionStorage.removeItem(SESSION_KEY);
  } catch (error) {
    /* ignore storage failures */
  }
}

export function readProfileName() {
  try {
    return localStorage.getItem(PROFILE_KEY) || "";
  } catch (error) {
    return "";
  }
}

export function saveProfileName(name) {
  try {
    if (name) localStorage.setItem(PROFILE_KEY, name);
  } catch (error) {
    /* ignore storage failures */
  }
}

export function createOnlineGame({ settings, audio, onHome }) {
  const socket = window.io({
    transports: ["websocket", "polling"],
    reconnection: true,
    reconnectionDelayMax: 4000
  });

  let roomState = null;
  let identity = { code: null, token: null, playerId: null };
  let view = null;
  let previousView = null;
  let currentNoticeId = 0;
  let lastNoticeHost = null;
  let lastTurnSec = null;
  let lastChallengeSec = null;
  let submitting = false;
  let settingsTimer = null;

  /* ------------------------------ helpers ------------------------------ */
  function myPlayer() {
    if (!roomState) return null;
    return roomState.players.find((player) => player.id === identity.playerId) || null;
  }

  function isHost() {
    const me = myPlayer();
    return Boolean(me && me.isHost);
  }

  function setIdentity(result) {
    const player = result.room.players.find((item) => item.id === result.playerId);
    identity = { code: result.code, token: result.token, playerId: result.playerId };
    writeSession({ code: result.code, token: result.token, name: player ? player.name : "" });
    if (player) saveProfileName(player.name);
  }

  function clearIdentity() {
    identity = { code: null, token: null, playerId: null };
    writeSession(null);
  }

  function inviteUrl() {
    if (!roomState) return "";
    const url = new URL(window.location.href);
    url.search = "";
    url.hash = "";
    url.searchParams.set("room", roomState.code);
    return url.toString();
  }

  function buildView() {
    if (!roomState || !roomState.game || !roomState.game.round) return null;
    const game = roomState.game;
    return {
      series: {
        difficulty: roomState.difficulty,
        roundNumber: game.roundNumber,
        totalRounds: game.totalRounds,
        players: roomState.players.map((player) => ({ ...player }))
      },
      round: {
        ...game.round,
        remaining: { ...game.round.remaining },
        history: game.round.history.map((entry) => ({ ...entry }))
      },
      online: true,
      myPlayerId: identity.playerId,
      roomCode: roomState.code,
      connection: socket.connected ? "online" : "reconnecting"
    };
  }

  /* ------------------------------ effects ------------------------------ */
  function detectEffects(oldView, nextView) {
    if (!oldView || !nextView || !oldView.round || !nextView.round) return;
    const oldRound = oldView.round;
    const round = nextView.round;
    if (
      round.history.length > oldRound.history.length &&
      round.phase !== "roundEnd" &&
      round.phase !== "final"
    ) {
      audio.valid();
      flashScreen("green");
    }
    if (round.phase === "challenge" && oldRound.phase !== "challenge") {
      audio.challengeAlarm();
      flashScreen("gold");
    }
    if (round.number !== oldRound.number) {
      showToast(`Round ${round.number} · Turn ${round.start} into ${round.target}`, "good");
    }
    if (
      round.phase === "playing" &&
      oldRound.phase !== "playing" &&
      round.currentPlayer === identity.playerId
    ) {
      audio.pass();
      focusInput();
    }
  }

  function focusInput() {
    if (!view || view.round.phase !== "playing") return;
    if (view.myPlayerId !== view.round.currentPlayer) return;
    if (!window.matchMedia("(pointer: fine)").matches) return;
    setTimeout(() => {
      if (view && view.round.phase === "playing" && view.myPlayerId === view.round.currentPlayer) {
        refs.wordInput.focus({ preventScroll: true });
      }
    }, 80);
  }

  /* ------------------------------- notices ------------------------------- */
  function countdownFooter() {
    const round = roomState && roomState.game ? roomState.game.round : null;
    if (!round) return "";
    if (round.phase === "challengeCheck") return "";
    if (!["timeout", "challengeResult", "roundEnd"].includes(round.phase)) return "";
    const seconds = Math.max(0, Math.ceil((round.remaining.pauseMs || 0) / 1000));
    return `<p class="modal-note online-countdown-note">Continuing automatically in <b id="onlineCountdown">${seconds}</b>s.</p>`;
  }

  function roundEndBody(result) {
    const players = roomState.players;
    const winner = result.winnerId !== null ? players[result.winnerId] : null;
    const first = result.rankings[0];
    const headline = winner
      ? `<div class="big-mark gold">
          <div class="big-mark-icon" aria-hidden="true">👑</div>
          <div class="big-mark-copy">
            <strong>${esc(winner.name)} wins Round ${result.roundNumber} and takes +2 points.</strong>
            <span>${esc(
              first && first.distance === 0
                ? `${result.target} was nailed exactly.`
                : `${first && first.word ? first.word : "—"} was ${first ? first.distance : "?"} letter${first && first.distance === 1 ? "" : "s"} from ${result.target}.`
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

    const rankingHtml = result.rankings.map((row, index) => {
      const player = players[row.playerId];
      const distance = row.distance === null ? "no word" : `${row.distance} away`;
      return `<div class="ranking-row ${index === 0 && result.winnerId !== null ? "is-first" : ""} ${index === 1 && result.secondId !== null ? "is-second" : ""}">
        <span class="rank-number">${index + 1}</span>
        <span class="rank-person">
          <span class="score-dot" style="--pc:${player ? player.color : "#2563eb"}">P${row.playerId + 1}</span>
          <span class="rank-text">
            <span class="rank-name">${esc(row.name)}</span>
            <span class="rank-word">${esc(row.word || "—")}</span>
          </span>
        </span>
        <span class="rank-distance">${esc(distance)}</span>
        <span class="rank-pts ${row.points === 0 ? "zero" : ""}">${row.points > 0 ? `+${row.points}` : "—"}</span>
      </div>`;
    }).join("");

    const totals = players.map((player) => `
      <span class="total-chip" style="--pc:${player.color}">
        <span class="score-dot">P${player.id + 1}</span>
        ${esc(player.name)} <b>${player.score}</b>
      </span>`).join("");

    return `${headline}
      <div class="ranking">${rankingHtml}</div>
      <div class="series-scoreboard">${totals}</div>
      <p class="modal-note">1st place +2 points · 2nd place +1 point. Close-distance ties go to whoever reached that distance first.</p>
      ${countdownFooter()}`;
  }

  function noticeTitle(notice) {
    if (notice.type === "roundEnd") {
      const reason = notice.result.reason;
      const winner = notice.result.winnerId !== null ? roomState.players[notice.result.winnerId] : null;
      if (reason === "target" && winner) return `${winner.name} HITS THE TARGET!`;
      if (reason === "time" && winner) return "TIME'S UP — CLOSEST WINS!";
      if (reason === "steps" && winner) return "STEP LIMIT — CLOSEST WINS!";
      if (reason === "timeout" && winner) return "LAST WORD WINS!";
      return "NO WORDS LANDED";
    }
    if (notice.type === "final") return "SERIES COMPLETE!";
    if (notice.type === "timeout") return "TIME OUT!";
    if (notice.type === "challengeCheck") return "ROLLING THE DICTIONARY…";
    if (notice.type === "challengeResult") return notice.valid ? "IT'S A REAL WORD!" : "BLUFF ERASED!";
    return "WORD LADDER";
  }

  function showOnlineNotice(notice) {
    if (notice.type === "challengeCheck") {
      showModal({
        kind: "modal-danger",
        eyebrow: "CHALLENGE FILED",
        title: noticeTitle(notice),
        body: `<div class="big-mark gold">
          <div class="big-mark-icon" aria-hidden="true">?</div>
          <div class="big-mark-copy">
            <strong>${esc(notice.challengerName)} smells a bluff.</strong>
            <span>Timers are frozen while the word is checked.</span>
          </div>
        </div>`,
        actions: [],
        dismissible: false,
        onlineNotice: true
      });
      return;
    }

    if (notice.type === "challengeResult") {
      const body = notice.valid
        ? `<div class="big-mark good">
             <div class="big-mark-icon" aria-hidden="true">✓</div>
             <div class="big-mark-copy">
               <strong>${esc(notice.word)} is in the Word Ladder dictionary.</strong>
               <span>${esc(notice.challengerName)} loses the challenge and skips their next turn. ${esc(notice.word)} stays on the ladder.</span>
             </div>
           </div>
           <p class="modal-note">The next active player will keep the ladder moving after the skipped turn.</p>
           ${countdownFooter()}`
        : `<div class="big-mark">
             <div class="big-mark-icon" aria-hidden="true">✕</div>
             <div class="big-mark-copy">
               <strong>${esc(notice.word)} isn't in the dictionary.</strong>
               <span>The word is erased from the ladder. ${esc(notice.authorName)} skips their next turn.</span>
             </div>
           </div>
           <p class="modal-note">The previous word is back in play. The challenge cost ${esc(notice.authorName)} their next turn.</p>
           ${countdownFooter()}`;
      showModal({
        kind: notice.valid ? "modal-danger" : "modal-win",
        eyebrow: notice.valid ? "CHALLENGE FAILED" : "CHALLENGE SUCCESSFUL",
        title: noticeTitle(notice),
        body,
        actions: [{ label: "GOT IT", style: "btn-primary" }],
        dismissible: false,
        onlineNotice: true
      });
      return;
    }

    if (notice.type === "timeout") {
      showModal({
        kind: "modal-danger",
        eyebrow: "TURN TIMER · 0 SECONDS",
        title: noticeTitle(notice),
        body: `<div class="big-mark">
            <div class="big-mark-icon" aria-hidden="true">✕</div>
            <div class="big-mark-copy">
              <strong>${esc(notice.playerName)} is out for this round.</strong>
              <span>The ladder keeps moving without them — but their words still count at the finish.</span>
            </div>
          </div>
          <div class="forfeit-card"><p>${esc(notice.forfeit)}</p></div>
          <p class="modal-note">Round clock is paused while the forfeit is served.</p>
          ${countdownFooter()}`,
        actions: [{ label: "GOT IT", style: "btn-primary" }],
        dismissible: false,
        onlineNotice: true
      });
      return;
    }

    if (notice.type === "roundEnd") {
      const host = isHost();
      const last = notice.result.roundNumber >= roomState.game.totalRounds;
      showModal({
        kind: "modal-win",
        eyebrow: `ROUND ${notice.result.roundNumber} COMPLETE · ${
          notice.result.reason === "target" ? "TARGET REACHED"
            : notice.result.reason === "time" ? "ROUND CLOCK EXPIRED"
              : notice.result.reason === "steps" ? "STEP LIMIT REACHED" : "ELIMINATIONS"
        }`,
        title: noticeTitle(notice),
        body: roundEndBody(notice.result),
        actions: host
          ? [{
              label: last ? "CROWN THE CHAMPION" : "NEXT ROUND",
              style: "btn-primary",
              onClick: () => continueRound()
            }]
          : [{ label: "WAITING FOR HOST", style: "btn-ghost" }],
        dismissible: false,
        onlineNotice: true
      });
      return;
    }

    if (notice.type === "final") {
      const standings = notice.standings;
      const champion = standings[0];
      const host = isHost();
      const podium = standings.map((player) => `
        <div class="podium-row ${player.rank === 1 ? "first" : ""}">
          <span class="podium-rank">${player.rank === 1 ? "👑" : player.rank}</span>
          <span class="podium-person">
            <span class="score-dot" style="--pc:${player.color}">P${player.playerId + 1}</span>
            <span class="podium-name">${esc(player.name)}</span>
          </span>
          <span class="podium-score">${player.score} <small>PTS · ${player.roundWins} WIN${player.roundWins === 1 ? "" : "S"}</small></span>
        </div>`).join("");
      showModal({
        kind: "modal-win",
        eyebrow: "THREE ROUNDS · ONE CHAMPION",
        title: noticeTitle(notice),
        body: `<div class="champion-banner">
            <span class="champion-crown" aria-hidden="true">👑</span>
            <small>GRAND CHAMPION</small>
            <span class="champion-name">${esc(champion.name)}</span>
            <small>${champion.score} POINTS · ${champion.roundWins} ROUND WIN${champion.roundWins === 1 ? "" : "S"}</small>
          </div>
          <div class="podium">${podium}</div>
          <p class="modal-note">Final standings are ordered by points, then round wins, then closest total distance.</p>`,
        actions: host
          ? [
              { label: "REMATCH", style: "btn-primary", onClick: () => rematch() },
              { label: "BACK TO LOBBY", style: "btn-ghost", onClick: () => backToLobby() }
            ]
          : [{ label: "WAITING FOR HOST", style: "btn-ghost" }],
        dismissible: false,
        onlineNotice: true
      });
    }
  }

  function handleNotice() {
    const notice = roomState && roomState.game ? roomState.game.notice : null;
    if (!notice) {
      currentNoticeId = 0;
      lastNoticeHost = null;
      if (refs.modalCard.dataset.onlineNotice === "1") forceCloseModal();
      return;
    }
    if (notice.id === currentNoticeId) {
      // The host seat can move while everyone waits on a result card.
      if ((notice.type === "roundEnd" || notice.type === "final") && lastNoticeHost !== isHost()) {
        lastNoticeHost = isHost();
        showOnlineNotice(notice);
      }
      return;
    }
    currentNoticeId = notice.id;
    lastNoticeHost = isHost();

    if (notice.type === "timeout") {
      audio.buzzer();
      flashScreen("red");
    } else if (notice.type === "challengeResult") {
      if (notice.valid) audio.error();
      else audio.buzzer();
      flashScreen("red");
    } else if (notice.type === "roundEnd") {
      if (notice.result.reason === "target") {
        audio.victory();
        flashScreen("green");
      } else if (notice.result.reason === "steps" || notice.result.reason === "time") {
        flashScreen("red");
      }
    } else if (notice.type === "final") {
      audio.victory();
      flashScreen("gold");
      launchConfetti();
    }
    showOnlineNotice(notice);
  }

  /* -------------------------------- lobby -------------------------------- */
  function renderLobby() {
    if (!roomState) return;
    const me = myPlayer();
    const host = Boolean(me && me.isHost);
    refs.lobbyCode.textContent = roomState.code;
    refs.lobbyCount.textContent = `${roomState.players.length}/${roomState.maxPlayers}`;
    refs.inviteLink.value = inviteUrl();
    refs.lobbyHostNote.textContent = host
      ? "You are the host. Settings sync to everyone instantly."
      : "The host controls difficulty and timers.";

    refs.lobbyPlayers.innerHTML = roomState.players.map((player) => {
      const you = player.id === identity.playerId;
      return `<div class="lobby-player ${you ? "is-you" : ""} ${player.connected ? "" : "is-offline"}">
        <span class="score-dot" style="--pc:${player.color}">P${player.id + 1}</span>
        <span class="lobby-player-info">
          <strong>${esc(player.name)}${you ? ' <span class="you-tag">YOU</span>' : ""}</strong>
          <small>${player.isHost ? "HOST" : "PLAYER"}${player.connected ? "" : " · OFFLINE"}</small>
        </span>
        <span class="lobby-ready">${player.connected ? "READY" : "OFFLINE"}</span>
      </div>`;
    }).join("");

    refs.lobbyDifficultyControl.querySelectorAll("[data-difficulty]").forEach((button) => {
      const selected = button.dataset.difficulty === roomState.difficulty;
      button.classList.toggle("is-selected", selected);
      button.setAttribute("aria-pressed", String(selected));
      button.disabled = !host;
    });

    const ranges = [
      [refs.lobbyRoundRange, refs.lobbyRoundOut, roomState.settings.roundSeconds, "s"],
      [refs.lobbyTurnRange, refs.lobbyTurnOut, roomState.settings.turnSeconds, "s"],
      [refs.lobbyChallengeRange, refs.lobbyChallengeOut, roomState.settings.challengeSeconds, "s"],
      [refs.lobbyStepsRange, refs.lobbyStepsOut, roomState.settings.maxSteps, " steps"]
    ];
    ranges.forEach(([input, output, value, suffix]) => {
      if (!input) return;
      input.disabled = !host;
      if (document.activeElement !== input) input.value = value;
      if (output) output.textContent = `${value}${suffix}`;
    });
    refs.lobbySettingsNote.textContent = host
      ? "Changes apply when the game starts."
      : "Only the host can change these settings.";

    const connected = roomState.players.filter((player) => player.connected).length;
    const enough = roomState.players.length >= roomState.minPlayers && connected >= roomState.minPlayers;
    if (host) {
      refs.lobbyStartBtn.disabled = !enough;
      refs.lobbyStartBtn.textContent = enough ? "START THE GAME →" : "WAITING FOR PLAYERS…";
      refs.lobbyHint.textContent = enough
        ? "Share the invite link, or start when everyone is in."
        : `Share the code — at least ${roomState.minPlayers} players are needed.`;
    } else {
      refs.lobbyStartBtn.disabled = true;
      refs.lobbyStartBtn.textContent = "WAITING FOR HOST…";
      refs.lobbyHint.textContent = enough
        ? "Everyone is here. The host can start the game."
        : `Waiting for ${roomState.minPlayers - roomState.players.length} more player${roomState.minPlayers - roomState.players.length === 1 ? "" : "s"}.`;
    }

    syncConnectionBadge(refs.lobbyConnectionBadge);
  }

  function syncConnectionBadge(element) {
    if (!element) return;
    const state = socket.connected ? "online" : "reconnecting";
    element.hidden = false;
    element.className = `connection-badge is-${state}`;
    element.textContent = state === "online" ? "● ONLINE" : "● RECONNECTING";
  }

  /* ------------------------------- state -------------------------------- */
  function applyRoomState(nextState) {
    roomState = nextState;
    if (typeof roomState.yourPlayerId === "number") {
      identity.playerId = roomState.yourPlayerId;
    }
    syncConnectionBadge(refs.lobbyConnectionBadge);
    if (roomState.state === "lobby") {
      view = null;
      previousView = null;
      lastTurnSec = null;
      lastChallengeSec = null;
      renderLobby();
      showScreen("lobby");
      handleNotice();
      return;
    }
    const oldView = view;
    view = buildView();
    if (!view) {
      renderLobby();
      showScreen("lobby");
      return;
    }
    view.connection = socket.connected ? "online" : "reconnecting";
    showScreen("game");
    renderAll(view);
    detectEffects(oldView, view);
    previousView = oldView;
    handleNotice();
    if (oldView && oldView.round && oldView.round.phase !== view.round.phase) {
      lastTurnSec = null;
      lastChallengeSec = null;
    }
  }

  /* ------------------------------ actions ------------------------------- */
  function createRoom(name) {
    saveProfileName(name);
    return new Promise((resolve) => {
      socket.emit("room:create", { name }, (result) => {
        if (result && result.ok) {
          setIdentity(result);
          applyRoomState(result.room);
        }
        resolve(result || { ok: false, message: "No response from the server." });
      });
    });
  }

  function joinRoom(name, code, token = null) {
    saveProfileName(name);
    return new Promise((resolve) => {
      socket.emit("room:join", { name, code: normalizeCode(code), token }, (result) => {
        if (result && result.ok) {
          setIdentity(result);
          applyRoomState(result.room);
        }
        resolve(result || { ok: false, message: "No response from the server." });
      });
    });
  }

  function resumeSession(code) {
    const saved = readSession();
    if (!saved || (code && saved.code !== normalizeCode(code))) {
      return Promise.resolve({ ok: false, message: "No saved session." });
    }
    return new Promise((resolve) => {
      const attempt = () => {
        socket.emit("room:resume", { code: saved.code, token: saved.token }, (result) => {
          if (result && result.ok) {
            setIdentity(result);
            applyRoomState(result.room);
          } else {
            clearIdentity();
          }
          resolve(result || { ok: false, message: "No response from the server." });
        });
      };
      if (socket.connected) attempt();
      else socket.once("connect", attempt);
    });
  }

  function leaveRoom() {
    const finish = () => {
      clearIdentity();
      roomState = null;
      view = null;
      previousView = null;
      currentNoticeId = 0;
      forceCloseModal();
      document.body.classList.remove("screen-critical");
      const url = new URL(window.location.href);
      if (url.searchParams.has("room")) {
        url.searchParams.delete("room");
        history.replaceState(null, "", url.pathname + url.search + url.hash);
      }
      showScreen("home");
      if (typeof onHome === "function") onHome();
    };
    if (!socket.connected) {
      finish();
      return;
    }
    socket.emit("room:leave", {}, () => finish());
  }

  function startGame() {
    socket.emit("game:start", {}, (result) => {
      if (!result || !result.ok) showToast(result ? result.message : "Could not start.", "danger");
    });
  }

  function submit(word) {
    if (submitting) return;
    const current = view;
    if (!current || current.round.phase !== "playing") return;
    if (current.myPlayerId !== current.round.currentPlayer) {
      showToast("It is not your turn.", "danger");
      return;
    }
    const clean = String(word || "").toUpperCase().trim();
    const validation = validateMove({
      word: clean,
      previousWord: getPreviousWord(current),
      startWord: current.round.start,
      history: current.round.history,
      difficulty: current.series.difficulty,
      lastChangedIndex: current.round.lastChangedIndex
    });
    if (!validation.ok) {
      refs.errorMsg.textContent = validation.message;
      shakeInput();
      audio.error();
      return;
    }
    submitting = true;
    refs.submitBtn.disabled = true;
    socket.emit("game:submit", { word: clean }, (result) => {
      submitting = false;
      if (view && view.round.phase === "playing") {
        refs.submitBtn.disabled = view.myPlayerId !== view.round.currentPlayer;
      }
      if (!result || !result.ok) {
        refs.errorMsg.textContent = result ? result.message : "Could not submit that word.";
        shakeInput();
        audio.error();
      } else {
        refs.wordInput.value = "";
        refs.errorMsg.textContent = "";
        updateInputPreview(view);
      }
    });
  }

  function handleSubmit(event) {
    if (event) event.preventDefault();
    if (!isActive()) return;
    audio.init();
    submit(refs.wordInput.value);
  }

  function handleInput() {
    if (!view) return;
    const length = view.round.target.length;
    const clean = refs.wordInput.value.replace(/[^a-zA-Z]/g, "").toUpperCase().slice(0, length);
    if (refs.wordInput.value !== clean) refs.wordInput.value = clean;
    refs.errorMsg.textContent = "";
    updateInputPreview(view);
  }

  function handleChallenge() {
    if (!view || view.round.phase !== "challenge") return;
    if (view.myPlayerId !== view.round.challengerId) return;
    audio.init();
    socket.emit("game:challenge", {}, (result) => {
      if (!result || !result.ok) {
        showToast(result ? result.message : "Could not challenge.", "danger");
      }
    });
  }

  function continueRound() {
    socket.emit("game:continue", {}, (result) => {
      if (!result || !result.ok) showToast(result ? result.message : "Could not continue.", "danger");
    });
  }

  function rematch() {
    socket.emit("game:rematch", {}, (result) => {
      if (!result || !result.ok) showToast(result ? result.message : "Could not rematch.", "danger");
    });
  }

  function backToLobby() {
    socket.emit("game:lobby", {}, (result) => {
      if (!result || !result.ok) showToast(result ? result.message : "Could not return to the lobby.", "danger");
    });
  }

  function openQuitConfirm() {
    if (!roomState) return;
    if (roomState.state === "lobby") {
      leaveRoom();
      return;
    }
    showModal({
      kind: "modal-danger",
      eyebrow: "LEAVING THE TABLE",
      title: "LEAVE THE ROOM?",
      body: `<p>You will leave this online series. Your seat stays on the scoreboard, but you can no longer submit words.</p>
        <div class="big-mark">
          <div class="big-mark-icon" aria-hidden="true">!</div>
          <div class="big-mark-copy">
            <strong>The room keeps playing.</strong>
            <span>Rejoin with the invite link before the series ends if you change your mind.</span>
          </div>
        </div>`,
      actions: [
        { label: "KEEP PLAYING", style: "btn-primary" },
        { label: "LEAVE ROOM", style: "btn-danger", onClick: () => leaveRoom() }
      ],
      dismissible: true
    });
  }

  /* ------------------------------ settings ------------------------------ */
  function sendLobbySettings(overrides = {}) {
    if (!roomState || roomState.state !== "lobby" || !isHost()) return;
    clearTimeout(settingsTimer);
    settingsTimer = setTimeout(() => {
      const settings = {
        roundSeconds: Number(refs.lobbyRoundRange.value),
        turnSeconds: Number(refs.lobbyTurnRange.value),
        challengeSeconds: Number(refs.lobbyChallengeRange.value),
        maxSteps: Number(refs.lobbyStepsRange.value),
        ...overrides.settings
      };
      socket.emit(
        "lobby:settings",
        { difficulty: overrides.difficulty || roomState.difficulty, settings },
        (result) => {
          if (!result || !result.ok) showToast(result ? result.message : "Could not save settings.", "danger");
        }
      );
    }, 90);
  }

  /* ----------------------------- socket wiring ----------------------------- */
  socket.on("room:state", (state) => {
    applyRoomState(state);
  });

  socket.on("room:tick", (tick) => {
    if (!view || !view.round) return;
    view.round.remaining = tick.remaining;
    view.round.phase = tick.phase;
    renderTimers(view);
    if (tick.phase === "challenge" || tick.phase === "challengeCheck") {
      renderChallenge(view);
    }
    const countdown = document.getElementById("onlineCountdown");
    if (countdown) {
      countdown.textContent = String(Math.max(0, Math.ceil((tick.remaining.pauseMs || 0) / 1000)));
    }
    if (tick.phase === "playing") {
      const seconds = Math.ceil((tick.remaining.turnMs || 0) / 1000);
      if (seconds !== lastTurnSec) {
        lastTurnSec = seconds;
        if (seconds > 0 && seconds <= 5) audio.tick(seconds <= 2);
      }
      lastChallengeSec = null;
    } else if (tick.phase === "challenge") {
      const seconds = Math.ceil((tick.remaining.challengeMs || 0) / 1000);
      if (seconds !== lastChallengeSec) {
        lastChallengeSec = seconds;
        if (seconds > 0 && seconds <= 3) audio.tick(true);
      }
      lastTurnSec = null;
    } else {
      lastTurnSec = null;
      lastChallengeSec = null;
    }
  });

  socket.on("room:toast", (payload) => {
    if (payload && payload.message) showToast(payload.message, payload.tone || "");
  });

  socket.on("room:turn", (payload) => {
    if (!payload || !view) return;
    if (!payload.challenge && payload.playerId === view.myPlayerId && view.round.phase === "playing") {
      audio.pass();
      focusInput();
    }
  });

  socket.on("connect", () => {
    if (identity.code && identity.token) {
      socket.emit("room:resume", { code: identity.code, token: identity.token }, (result) => {
        if (result && result.ok) {
          setIdentity(result);
          applyRoomState(result.room);
          showToast("Reconnected to the room.", "good");
        } else {
          clearIdentity();
          roomState = null;
          view = null;
          showScreen("home");
          showToast("The room is no longer available.", "danger");
        }
      });
    } else if (roomState) {
      applyRoomState(roomState);
    }
  });

  socket.on("disconnect", () => {
    if (view) {
      view.connection = "reconnecting";
      renderChrome(view);
    }
    syncConnectionBadge(refs.lobbyConnectionBadge);
    if (roomState) showToast("Connection lost — reconnecting…", "danger");
  });

  socket.on("connect_error", () => {
    syncConnectionBadge(refs.lobbyConnectionBadge);
  });

  /* ------------------------------ UI wiring ------------------------------ */
  refs.lobbyDifficultyControl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-difficulty]");
    if (!button || !isHost()) return;
    sendLobbySettings({ difficulty: button.dataset.difficulty });
  });

  const rangeBindings = [
    [refs.lobbyRoundRange, refs.lobbyRoundOut, "s"],
    [refs.lobbyTurnRange, refs.lobbyTurnOut, "s"],
    [refs.lobbyChallengeRange, refs.lobbyChallengeOut, "s"],
    [refs.lobbyStepsRange, refs.lobbyStepsOut, " steps"]
  ];
  rangeBindings.forEach(([input, output, suffix]) => {
    if (!input) return;
    input.addEventListener("input", () => {
      output.textContent = `${input.value}${suffix}`;
    });
    input.addEventListener("change", () => sendLobbySettings());
  });

  refs.copyCodeBtn.addEventListener("click", async () => {
    if (!roomState) return;
    const ok = await copyText(roomState.code);
    showToast(ok ? "Room code copied." : "Copy failed — select the code manually.", ok ? "good" : "danger");
  });

  refs.copyLinkBtn.addEventListener("click", async () => {
    const ok = await copyText(inviteUrl());
    showToast(ok ? "Invite link copied." : "Copy failed — select the link manually.", ok ? "good" : "danger");
  });

  refs.lobbyStartBtn.addEventListener("click", startGame);
  refs.lobbyLeaveBtn.addEventListener("click", leaveRoom);

  function isActive() {
    return Boolean(roomState);
  }

  function getView() {
    return view;
  }

  function destroy() {
    socket.disconnect();
  }

  return {
    socket,
    createRoom,
    joinRoom,
    resumeSession,
    leaveRoom,
    startGame,
    handleSubmit,
    handleInput,
    handleChallenge,
    continueRound,
    rematch,
    backToLobby,
    openQuitConfirm,
    isActive,
    isHost,
    getView,
    get roomState() {
      return roomState;
    },
    get identity() {
      return identity;
    },
    destroy
  };
}
