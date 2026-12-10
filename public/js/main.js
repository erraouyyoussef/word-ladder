import {
  DEFAULT_SETTINGS,
  DICTIONARY,
  SETTINGS_KEY
} from "../../shared/wordData.js";
import { sanitizePlayerName } from "../../shared/rules.js";
import { createAudio } from "./audio.js";
import { createLocalGame } from "./localGame.js";
import {
  createOnlineGame,
  readProfileName,
  saveProfileName
} from "./onlineGame.js";
import {
  $,
  bindGlobalUI,
  closeModal,
  forceCloseModal,
  refs,
  showModal,
  showScreen,
  showToast,
  syncSoundButtons
} from "./ui.js";
import { clamp, esc, normalizeCode } from "./utils.js";

/* ----------------------------- settings ----------------------------- */
function loadSettings() {
  let raw = {};
  try {
    raw = JSON.parse(localStorage.getItem(SETTINGS_KEY) || "{}") || {};
  } catch (error) {
    raw = {};
  }
  return {
    roundSeconds: clamp(Number(raw.roundSeconds) || DEFAULT_SETTINGS.roundSeconds, 30, 180),
    turnSeconds: clamp(Number(raw.turnSeconds) || DEFAULT_SETTINGS.turnSeconds, 10, 60),
    challengeSeconds: clamp(Number(raw.challengeSeconds) || DEFAULT_SETTINGS.challengeSeconds, 3, 20),
    maxSteps: clamp(Number(raw.maxSteps) || DEFAULT_SETTINGS.maxSteps, 5, 15),
    sound: raw.sound !== false,
    ticking: raw.ticking !== false
  };
}

function saveSettings() {
  try {
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
  } catch (error) {
    /* storage may be unavailable */
  }
}

const settings = loadSettings();
const audio = createAudio(() => settings);

/* ------------------------------ state ------------------------------ */
const setup = {
  count: 2,
  difficulty: "easy",
  names: [readProfileName() || "Player 1", "Player 2", "Player 3", "Player 4"]
};

let mode = "local";

const local = createLocalGame({
  settings,
  audio,
  onHome: showHome
});

const online = createOnlineGame({
  settings,
  audio,
  onHome: showHome
});

/* ------------------------------ screens ------------------------------ */
function showHome() {
  forceCloseModal();
  document.body.classList.remove("screen-critical");
  refs.wordInput.value = "";
  refs.errorMsg.textContent = "";
  syncSoundButtons(settings.sound);
  showScreen("home");
}

function setMode(next) {
  mode = next;
  const isLocal = next === "local";
  refs.modeLocalBtn.classList.toggle("is-selected", isLocal);
  refs.modeOnlineBtn.classList.toggle("is-selected", !isLocal);
  refs.modeLocalBtn.setAttribute("aria-selected", String(isLocal));
  refs.modeOnlineBtn.setAttribute("aria-selected", String(!isLocal));
  refs.localSetup.hidden = !isLocal;
  refs.onlineSetup.hidden = isLocal;
  if (isLocal) refs.onlineStatus.textContent = "";
}

function setOnlineStatus(message, tone = "") {
  refs.onlineStatus.textContent = message || "";
  refs.onlineStatus.className = `online-status ${tone ? `is-${tone}` : ""}`.trim();
}

/* --------------------------- local setup --------------------------- */
function renderNameFields() {
  let html = "";
  for (let index = 0; index < setup.count; index += 1) {
    const color = ["#2563eb", "#e63946", "#15803d", "#7c3aed"][index];
    const name = setup.names[index] || `Player ${index + 1}`;
    html += `
      <label class="name-field" style="--pc:${color}">
        <span class="name-tag" aria-hidden="true">P${index + 1}</span>
        <input type="text" maxlength="16" value="${esc(name)}" data-name-index="${index}" aria-label="Player ${index + 1} name" placeholder="Player ${index + 1}">
      </label>`;
  }
  refs.nameFields.innerHTML = html;
}

function syncSetupUI() {
  refs.playerCountControl.querySelectorAll("button").forEach((button) => {
    const selected = Number(button.dataset.count) === setup.count;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
  refs.difficultyControl.querySelectorAll(".difficulty-card").forEach((button) => {
    const selected = button.dataset.difficulty === setup.difficulty;
    button.classList.toggle("is-selected", selected);
    button.setAttribute("aria-pressed", String(selected));
  });
}

function startLocalSeries(event) {
  if (event) event.preventDefault();
  const names = [];
  for (let index = 0; index < setup.count; index += 1) {
    names.push(sanitizePlayerName(setup.names[index], index));
  }
  setup.names = names.concat(setup.names.slice(names.length));
  if (names[0] && !/^player \d$/i.test(names[0])) saveProfileName(names[0]);
  local.startSeries({ count: setup.count, difficulty: setup.difficulty, names });
}

/* --------------------------- online setup --------------------------- */
function requestedName() {
  return String(refs.onlineName.value || "").trim().slice(0, 16);
}

function setOnlineBusy(busy) {
  refs.onlineCreateBtn.disabled = busy;
  refs.onlineJoinBtn.disabled = busy;
  refs.onlineCreateBtn.classList.toggle("is-busy", busy);
  refs.onlineJoinBtn.classList.toggle("is-busy", busy);
}

function setRoomQuery(code) {
  if (!code) return;
  const url = new URL(window.location.href);
  url.searchParams.set("room", code);
  history.replaceState(null, "", url.pathname + url.search + url.hash);
}

async function handleCreateRoom() {
  audio.init();
  const name = requestedName();
  if (!name) {
    setOnlineStatus("Enter your name before creating a room.", "danger");
    refs.onlineName.focus();
    return;
  }
  saveProfileName(name);
  setOnlineBusy(true);
  setOnlineStatus("Creating your private room…");
  const result = await online.createRoom(name);
  setOnlineBusy(false);
  if (result.ok) {
    setOnlineStatus("");
    setRoomQuery(result.code);
  } else {
    setOnlineStatus(result.message || "Could not create the room.", "danger");
  }
}

async function handleJoinRoom() {
  audio.init();
  const name = requestedName();
  const code = normalizeCode(refs.onlineCode.value);
  if (code.length < 4) {
    setOnlineStatus("Enter the 4–6 character room code.", "danger");
    refs.onlineCode.focus();
    return;
  }
  if (!name) {
    setOnlineStatus("Enter your name before joining a room.", "danger");
    refs.onlineName.focus();
    return;
  }
  saveProfileName(name);
  setOnlineBusy(true);
  setOnlineStatus(`Joining room ${code}…`);
  const result = await online.joinRoom(name, code);
  setOnlineBusy(false);
  if (result.ok) {
    setOnlineStatus("");
    setRoomQuery(result.code);
  } else {
    setOnlineStatus(result.message || "Could not join that room.", "danger");
  }
}

async function handleInviteLink() {
  const invite = normalizeCode(new URLSearchParams(window.location.search).get("room"));
  if (!invite) return;
  setMode("online");
  refs.onlineCode.value = invite;
  const savedName = readProfileName();
  if (savedName) refs.onlineName.value = savedName;

  setOnlineStatus(`Checking room ${invite}…`);
  const resumed = await online.resumeSession(invite);
  if (resumed.ok) {
    setOnlineStatus("");
    setRoomQuery(invite);
    return;
  }

  if (savedName) {
    setOnlineStatus(`Joining room ${invite}…`);
    const result = await online.joinRoom(savedName, invite);
    if (result.ok) {
      setOnlineStatus("");
      setRoomQuery(invite);
    } else {
      setOnlineStatus(`${result.message || "Could not join."} Enter a name and try again.`, "danger");
      refs.onlineName.focus();
    }
  } else {
    setOnlineStatus(`Room ${invite} is waiting. Enter your name to join.`);
    refs.onlineName.focus();
  }
}

/* ----------------------------- settings modal ----------------------------- */
function settingsBody(full) {
  const currentRoundText = full && local.isActive()
    ? `This round keeps its ${local.round.roundSeconds}s round clock, ${local.round.turnSeconds}s turn timer and ${local.round.maxSteps}-step limit. New timings apply from the next round.`
    : full
      ? "These timings will be used when you start a new series."
      : "Room timings are controlled by the host in the waiting room.";

  return `
    <div class="settings-form">
      ${full ? `
      <div class="setting-row">
        <div class="setting-top">
          <label for="setRoundSeconds">Round clock</label>
          <output class="setting-value" id="outRoundSeconds">${settings.roundSeconds}s</output>
        </div>
        <span class="setting-help">Total play time per round. The clock pauses during challenges and result cards.</span>
        <input id="setRoundSeconds" type="range" min="30" max="180" step="5" value="${settings.roundSeconds}">
      </div>
      <div class="setting-row">
        <div class="setting-top">
          <label for="setTurnSeconds">Turn timer</label>
          <output class="setting-value" id="outTurnSeconds">${settings.turnSeconds}s</output>
        </div>
        <span class="setting-help">Time for one player to submit a word. Hit zero and they're out for the round.</span>
        <input id="setTurnSeconds" type="range" min="10" max="60" step="5" value="${settings.turnSeconds}">
      </div>
      <div class="setting-row">
        <div class="setting-top">
          <label for="setChallengeSeconds">Challenge window</label>
          <output class="setting-value" id="outChallengeSeconds">${settings.challengeSeconds}s</output>
        </div>
        <span class="setting-help">How long the next player has to challenge a submitted word.</span>
        <input id="setChallengeSeconds" type="range" min="3" max="20" step="1" value="${settings.challengeSeconds}">
      </div>
      <div class="setting-row">
        <div class="setting-top">
          <label for="setMaxSteps">Step limit</label>
          <output class="setting-value" id="outMaxSteps">${settings.maxSteps} steps</output>
        </div>
        <span class="setting-help">If nobody reaches the target by this many moves, closest word wins.</span>
        <input id="setMaxSteps" type="range" min="5" max="15" step="1" value="${settings.maxSteps}">
      </div>` : ""}
      <div class="setting-row toggle-row">
        <div class="setting-copy">
          <label for="setSound">Sound effects</label>
          <span class="setting-help">Bleeps, buzzers, ticking and the victory chime.</span>
        </div>
        <span class="switch"><input id="setSound" type="checkbox" ${settings.sound ? "checked" : ""}><span aria-hidden="true"></span></span>
      </div>
      <div class="setting-row toggle-row">
        <div class="setting-copy">
          <label for="setTicking">Ticking sounds</label>
          <span class="setting-help">A tiny tick for the final five seconds of each turn.</span>
        </div>
        <span class="switch"><input id="setTicking" type="checkbox" ${settings.ticking ? "checked" : ""}><span aria-hidden="true"></span></span>
      </div>
    </div>
    <p class="settings-footnote">${esc(currentRoundText)}</p>
    ${full ? '<button type="button" class="btn btn-ghost btn-small" id="resetSettingsBtn">RESET TO DEFAULTS</button>' : ""}`;
}

function openSettings() {
  const inLocalGame = mode === "local" && local.isActive();
  if (inLocalGame) local.pauseForModal();
  showModal({
    kind: "modal-settings",
    eyebrow: mode === "online" ? "PREFERENCES" : "TIMING DESK",
    title: "SETTINGS",
    body: settingsBody(mode === "local"),
    actions: [
      { label: mode === "local" ? "SAVE TIMING" : "SAVE", style: "btn-primary", onClick: applySettingsFromForm },
      { label: "CANCEL", style: "btn-ghost" }
    ],
    dismissible: true,
    onClose: inLocalGame ? local.resumeAfterModal : null
  });
  attachSettingsUI();
}

function attachSettingsUI() {
  const ranges = [
    { input: "setRoundSeconds", output: "outRoundSeconds", suffix: "s" },
    { input: "setTurnSeconds", output: "outTurnSeconds", suffix: "s" },
    { input: "setChallengeSeconds", output: "outChallengeSeconds", suffix: "s" },
    { input: "setMaxSteps", output: "outMaxSteps", suffix: " steps" }
  ];
  ranges.forEach(({ input, output, suffix }) => {
    const inputEl = $(input);
    const outputEl = $(output);
    if (!inputEl || !outputEl) return;
    const sync = () => {
      outputEl.textContent = `${inputEl.value}${suffix}`;
    };
    inputEl.addEventListener("input", sync);
    sync();
  });

  const reset = $("resetSettingsBtn");
  if (reset) {
    reset.addEventListener("click", () => {
      const values = {
        setRoundSeconds: DEFAULT_SETTINGS.roundSeconds,
        setTurnSeconds: DEFAULT_SETTINGS.turnSeconds,
        setChallengeSeconds: DEFAULT_SETTINGS.challengeSeconds,
        setMaxSteps: DEFAULT_SETTINGS.maxSteps
      };
      Object.entries(values).forEach(([id, value]) => {
        const el = $(id);
        if (el) {
          el.value = value;
          el.dispatchEvent(new Event("input", { bubbles: true }));
        }
      });
      const sound = $("setSound");
      const ticking = $("setTicking");
      if (sound) sound.checked = DEFAULT_SETTINGS.sound;
      if (ticking) ticking.checked = DEFAULT_SETTINGS.ticking;
    });
  }
}

function applySettingsFromForm() {
  const roundEl = $("setRoundSeconds");
  const turnEl = $("setTurnSeconds");
  const challengeEl = $("setChallengeSeconds");
  const stepsEl = $("setMaxSteps");
  const soundEl = $("setSound");
  const tickingEl = $("setTicking");
  if (roundEl) settings.roundSeconds = clamp(Number(roundEl.value) || DEFAULT_SETTINGS.roundSeconds, 30, 180);
  if (turnEl) settings.turnSeconds = clamp(Number(turnEl.value) || DEFAULT_SETTINGS.turnSeconds, 10, 60);
  if (challengeEl) settings.challengeSeconds = clamp(Number(challengeEl.value) || DEFAULT_SETTINGS.challengeSeconds, 3, 20);
  if (stepsEl) settings.maxSteps = clamp(Number(stepsEl.value) || DEFAULT_SETTINGS.maxSteps, 5, 15);
  if (soundEl) settings.sound = soundEl.checked;
  if (tickingEl) settings.ticking = tickingEl.checked;
  saveSettings();
  syncSoundButtons(settings.sound);
  if (settings.sound) {
    audio.init();
    audio.blip();
  }
  const inLocalGame = mode === "local" && local.isActive();
  showToast(inLocalGame ? "Timing saved — new values apply next round." : "Settings saved.", "good");
}

/* ------------------------------ rules modal ------------------------------ */
function openRules() {
  const inLocalGame = mode === "local" && local.isActive();
  if (inLocalGame) local.pauseForModal();
  showModal({
    kind: "modal-rules",
    eyebrow: "HOW TO PLAY",
    title: "THE RULES",
    body: `<div class="rules-body">
      <h3>1. Build the ladder</h3>
      <p>Change <strong>exactly one letter</strong> of the previous word to make a new word. Keep the same word length. Rearranging the letters doesn't count, and no word can be played twice.</p>
      <h3>2. Bluffing is allowed</h3>
      <p>Words are <strong>not checked automatically</strong>. Submit any one-letter variation. The next player then gets a short challenge window.</p>
      <ul>
        <li><strong>Challenge is right:</strong> the fake word is erased, and its writer skips their next turn.</li>
        <li><strong>Challenge is wrong:</strong> the word stays, and the challenger skips their next turn.</li>
        <li>If nobody challenges, the word stays and play passes on.</li>
      </ul>
      <h3>3. Beat the clock</h3>
      <p>The round clock starts at <strong>${settings.roundSeconds} seconds</strong>. Each turn gets <strong>${settings.turnSeconds} seconds</strong>. A player who hits zero is out for that round. Challenge windows and result cards pause the clocks.</p>
      <h3>4. Win the round</h3>
      <p>Reach the target word and the round ends immediately. If the round clock expires or the <strong>${settings.maxSteps}-step limit</strong> is reached first, the player whose submitted word is closest to the target — the smallest Hamming distance, meaning the most matching letters in the right spots — wins the round.</p>
      <h3>5. Score the series</h3>
      <p>The round winner earns <strong>+2 points</strong>. The next-closest player earns <strong>+1</strong>. Play three rounds; the highest total is the Grand Champion. Ties are broken by round wins, then by closest total distance.</p>
      <div class="rule-note"><strong>Hard mode:</strong> you can't change the same letter position twice in a row. The game tells you which spot is off-limits before your turn.</div>
      <div class="rule-note"><strong>Online rooms:</strong> the host chooses difficulty and timers in the waiting room. Every move, challenge and clock is synchronized by the server.</div>
      <div class="rule-note"><strong>Dictionary:</strong> the built-in Word Ladder dictionary contains ${DICTIONARY.size.toLocaleString()} common four- and five-letter words.</div>
    </div>`,
    actions: [{ label: "GOT IT", style: "btn-primary" }],
    dismissible: true,
    onClose: inLocalGame ? local.resumeAfterModal : null
  });
}

/* ------------------------------- sound ------------------------------- */
function toggleSound() {
  settings.sound = !settings.sound;
  saveSettings();
  syncSoundButtons(settings.sound);
  if (settings.sound) {
    audio.init();
    audio.blip();
    showToast("Sound on.", "good");
  } else {
    showToast("Sound off.");
  }
}

/* ------------------------------- wiring ------------------------------- */
function bindHomeSetup() {
  refs.modeLocalBtn.addEventListener("click", () => setMode("local"));
  refs.modeOnlineBtn.addEventListener("click", () => setMode("online"));

  refs.playerCountControl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-count]");
    if (!button) return;
    setup.count = clamp(Number(button.dataset.count) || 2, 2, 4);
    syncSetupUI();
    renderNameFields();
  });

  refs.nameFields.addEventListener("input", (event) => {
    const input = event.target.closest("[data-name-index]");
    if (!input) return;
    setup.names[Number(input.dataset.nameIndex)] = input.value;
  });

  refs.difficultyControl.addEventListener("click", (event) => {
    const button = event.target.closest("[data-difficulty]");
    if (!button) return;
    setup.difficulty = button.dataset.difficulty;
    syncSetupUI();
  });

  refs.setupForm.addEventListener("submit", startLocalSeries);

  refs.onlineCreateBtn.addEventListener("click", handleCreateRoom);
  refs.onlineJoinBtn.addEventListener("click", handleJoinRoom);
  refs.onlineCode.addEventListener("input", () => {
    const clean = normalizeCode(refs.onlineCode.value);
    if (refs.onlineCode.value !== clean) refs.onlineCode.value = clean;
  });
  refs.onlineCode.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      handleJoinRoom();
    }
  });
  refs.onlineName.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      if (normalizeCode(refs.onlineCode.value).length >= 4) handleJoinRoom();
      else handleCreateRoom();
    }
  });
}

function bindGameControls() {
  refs.homeSoundBtn.addEventListener("click", toggleSound);
  refs.gameSoundBtn.addEventListener("click", toggleSound);
  refs.lobbySoundBtn.addEventListener("click", toggleSound);

  refs.homeRulesBtn.addEventListener("click", openRules);
  refs.gameRulesBtn.addEventListener("click", openRules);
  refs.lobbyRulesBtn.addEventListener("click", openRules);

  refs.homeSettingsBtn.addEventListener("click", openSettings);
  refs.gameSettingsBtn.addEventListener("click", openSettings);
  refs.lobbySettingsBtn.addEventListener("click", openSettings);

  refs.gameHomeBtn.addEventListener("click", () => {
    if (mode === "online" && online.isActive()) online.openQuitConfirm();
    else if (mode === "local") local.openQuitConfirm();
    else showHome();
  });

  refs.wordForm.addEventListener("submit", (event) => {
    if (mode === "local") local.handleSubmit(event);
    else online.handleSubmit(event);
  });

  refs.wordInput.addEventListener("input", () => {
    if (mode === "local") local.handleInput();
    else online.handleInput();
  });

  refs.challengeBtn.addEventListener("click", () => {
    if (mode === "local") local.handleChallenge();
    else online.handleChallenge();
  });

  document.addEventListener("pointerdown", () => {
    if (settings.sound) audio.init();
  }, { once: true });
}

/* -------------------------------- boot -------------------------------- */
bindGlobalUI();
bindHomeSetup();
bindGameControls();
renderNameFields();
syncSetupUI();
refs.onlineName.value = readProfileName();
syncSoundButtons(settings.sound);
showScreen("home");
setMode("local");
handleInviteLink();

window.addEventListener("pagehide", () => {
  // Leaving the tab keeps the room seat resumable; no explicit leave is sent.
  saveSettings();
});
