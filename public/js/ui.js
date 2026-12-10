import { esc } from "./utils.js";

export const $ = (id) => document.getElementById(id);

export const refs = {
  /* home */
  homeScreen: $("homeScreen"),
  homeSoundBtn: $("homeSoundBtn"),
  homeRulesBtn: $("homeRulesBtn"),
  homeSettingsBtn: $("homeSettingsBtn"),
  modeLocalBtn: $("modeLocalBtn"),
  modeOnlineBtn: $("modeOnlineBtn"),
  localSetup: $("localSetup"),
  onlineSetup: $("onlineSetup"),
  setupForm: $("setupForm"),
  playerCountControl: $("playerCountControl"),
  nameFields: $("nameFields"),
  difficultyControl: $("difficultyControl"),
  startSeriesBtn: $("startSeriesBtn"),
  onlineName: $("onlineName"),
  onlineCreateBtn: $("onlineCreateBtn"),
  onlineCode: $("onlineCode"),
  onlineJoinBtn: $("onlineJoinBtn"),
  onlineStatus: $("onlineStatus"),

  /* lobby */
  lobbyScreen: $("lobbyScreen"),
  lobbyCode: $("lobbyCode"),
  lobbyCount: $("lobbyCount"),
  lobbyPlayers: $("lobbyPlayers"),
  lobbyDifficultyControl: $("lobbyDifficultyControl"),
  lobbyRoundRange: $("lobbyRoundRange"),
  lobbyTurnRange: $("lobbyTurnRange"),
  lobbyChallengeRange: $("lobbyChallengeRange"),
  lobbyStepsRange: $("lobbyStepsRange"),
  lobbyRoundOut: $("lobbyRoundOut"),
  lobbyTurnOut: $("lobbyTurnOut"),
  lobbyChallengeOut: $("lobbyChallengeOut"),
  lobbyStepsOut: $("lobbyStepsOut"),
  lobbySettingsNote: $("lobbySettingsNote"),
  inviteLink: $("inviteLink"),
  copyCodeBtn: $("copyCodeBtn"),
  copyLinkBtn: $("copyLinkBtn"),
  lobbyStartBtn: $("lobbyStartBtn"),
  lobbyHint: $("lobbyHint"),
  lobbyLeaveBtn: $("lobbyLeaveBtn"),
  lobbySoundBtn: $("lobbySoundBtn"),
  lobbyRulesBtn: $("lobbyRulesBtn"),
  lobbySettingsBtn: $("lobbySettingsBtn"),
  lobbyConnectionBadge: $("lobbyConnectionBadge"),
  lobbyHostNote: $("lobbyHostNote"),

  /* game */
  gameScreen: $("gameScreen"),
  gameHomeBtn: $("gameHomeBtn"),
  gameRulesBtn: $("gameRulesBtn"),
  gameSoundBtn: $("gameSoundBtn"),
  gameSettingsBtn: $("gameSettingsBtn"),
  connectionBadge: $("connectionBadge"),
  onlineRoomChip: $("onlineRoomChip"),
  roundNum: $("roundNum"),
  roundTotal: $("roundTotal"),
  scoreStrip: $("scoreStrip"),
  difficultyBadge: $("difficultyBadge"),
  boardStart: $("boardStart"),
  boardTarget: $("boardTarget"),
  stepCount: $("stepCount"),
  stepDots: $("stepDots"),
  ladderScroll: $("ladderScroll"),
  ladderList: $("ladderList"),
  targetWord: $("targetWord"),
  hardRuleNote: $("hardRuleNote"),
  turnBanner: $("turnBanner"),
  turnPlayerBadge: $("turnPlayerBadge"),
  turnKicker: $("turnKicker"),
  turnPlayerName: $("turnPlayerName"),
  turnSub: $("turnSub"),
  turnTarget: $("turnTarget"),
  roundTimerCard: $("roundTimerCard"),
  roundTimerText: $("roundTimerText"),
  roundTimerBar: $("roundTimerBar"),
  turnTimerCard: $("turnTimerCard"),
  turnTimerText: $("turnTimerText"),
  turnTimerBar: $("turnTimerBar"),
  challengePanel: $("challengePanel"),
  challengeName: $("challengeName"),
  challengeSub: $("challengeSub"),
  challengeTimerText: $("challengeTimerText"),
  challengeBar: $("challengeBar"),
  challengeBtn: $("challengeBtn"),
  wordForm: $("wordForm"),
  wordInput: $("wordInput"),
  submitBtn: $("submitBtn"),
  diffPreview: $("diffPreview"),
  inputHint: $("inputHint"),
  hardRuleHint: $("hardRuleHint"),
  errorMsg: $("errorMsg"),
  prevWord: $("prevWord"),
  roster: $("roster"),
  soloNote: $("soloNote"),

  /* overlays */
  flashLayer: $("flashLayer"),
  pulseLayer: $("pulseLayer"),
  confettiLayer: $("confettiLayer"),
  toastLayer: $("toastLayer"),
  modalOverlay: $("modalOverlay"),
  modalCard: $("modalCard")
};

let toastTimer = null;
let flashTimer = null;
let confettiTimer = null;
let modalOpen = false;
let modalLastFocus = null;
let modalOnClose = null;
let modalDismissible = false;

/* ----------------------------- screens ----------------------------- */
let currentScreen = null;

export function showScreen(name) {
  if (currentScreen === name) return;
  currentScreen = name;
  refs.homeScreen.hidden = name !== "home";
  refs.lobbyScreen.hidden = name !== "lobby";
  refs.gameScreen.hidden = name !== "game";
  document.body.classList.toggle("in-game", name === "game");
  document.body.classList.toggle("in-lobby", name === "lobby");
  if (name !== "game") document.body.classList.remove("screen-critical");
  window.scrollTo({ top: 0, behavior: "instant" });
}

export function syncSoundButtons(soundOn) {
  [refs.homeSoundBtn, refs.gameSoundBtn, refs.lobbySoundBtn].forEach((button) => {
    if (!button) return;
    button.textContent = soundOn ? "🔊" : "🔇";
    if (button.hasAttribute("aria-pressed")) {
      button.setAttribute("aria-pressed", String(soundOn));
    }
  });
}

/* ---------------------------- effects ---------------------------- */
export function showToast(message, type = "") {
  if (!refs.toastLayer) return;
  clearTimeout(toastTimer);
  refs.toastLayer.innerHTML = `<div class="toast ${
    type === "danger" ? "toast-danger" : type === "good" ? "toast-good" : ""
  }">${esc(message)}</div>`;
  toastTimer = setTimeout(() => {
    refs.toastLayer.innerHTML = "";
  }, 2800);
}

export function flashScreen(type) {
  if (!refs.flashLayer) return;
  clearTimeout(flashTimer);
  refs.flashLayer.className = "flash-layer";
  void refs.flashLayer.offsetWidth;
  refs.flashLayer.classList.add(`flash-${type}`);
  flashTimer = setTimeout(() => {
    refs.flashLayer.className = "flash-layer";
  }, 560);
}

export function shakeInput() {
  if (!refs.wordInput) return;
  refs.wordInput.classList.remove("is-shaking");
  void refs.wordInput.offsetWidth;
  refs.wordInput.classList.add("is-shaking");
  setTimeout(() => refs.wordInput.classList.remove("is-shaking"), 340);
}

export function launchConfetti() {
  if (!refs.confettiLayer) return;
  refs.confettiLayer.innerHTML = "";
  const colors = ["#f5c542", "#e63946", "#2563eb", "#1d9a57", "#7c3aed", "#fff9e8"];
  for (let index = 0; index < 100; index += 1) {
    const piece = document.createElement("span");
    piece.className = "confetti";
    piece.style.left = `${Math.random() * 100}%`;
    piece.style.background = colors[index % colors.length];
    piece.style.setProperty("--drift", `${(Math.random() - 0.5) * 260}px`);
    piece.style.animationDuration = `${2.4 + Math.random() * 2.4}s`;
    piece.style.animationDelay = `${Math.random() * 0.7}s`;
    piece.style.width = `${5 + Math.random() * 7}px`;
    piece.style.height = `${9 + Math.random() * 11}px`;
    piece.style.borderRadius = Math.random() > 0.75 ? "50%" : "1px";
    piece.style.transform = `rotate(${Math.random() * 180}deg)`;
    refs.confettiLayer.appendChild(piece);
  }
  clearTimeout(confettiTimer);
  confettiTimer = setTimeout(() => {
    refs.confettiLayer.innerHTML = "";
  }, 6200);
}

/* ----------------------------- modals ----------------------------- */
export function isModalOpen() {
  return modalOpen;
}

export function showModal(config) {
  const {
    eyebrow = "",
    title = "",
    body = "",
    actions = [],
    dismissible = false,
    kind = "",
    onClose = null,
    footer = "",
    onlineNotice = false
  } = config;

  if (!modalOpen) {
    modalOpen = true;
    modalLastFocus = document.activeElement;
    refs.modalOverlay.hidden = false;
    document.body.classList.add("modal-open");
  }

  modalOnClose = onClose;
  modalDismissible = dismissible;
  refs.modalCard.dataset.onlineNotice = onlineNotice ? "1" : "0";
  refs.modalCard.className = `modal-card ${kind}`.trim();
  refs.modalCard.innerHTML = `
    ${dismissible ? '<button type="button" class="modal-close" aria-label="Close dialog">✕</button>' : ""}
    <p class="modal-eyebrow">${esc(eyebrow)}</p>
    <h2 id="modalTitle">${esc(title)}</h2>
    <div class="modal-body">${body}</div>
    ${footer ? `<div class="modal-footer">${footer}</div>` : ""}
    <div class="modal-actions">
      ${actions.map((action, index) => `
        <button type="button" class="btn ${action.style || "btn-primary"}" data-modal-action="${index}">
          ${esc(action.label)}
        </button>`).join("")}
    </div>`;
  refs.modalCard.tabIndex = -1;
  refs.modalCard.scrollTop = 0;

  const closeButton = refs.modalCard.querySelector(".modal-close");
  if (closeButton) closeButton.addEventListener("click", closeModal);

  const actionButtons = refs.modalCard.querySelectorAll("[data-modal-action]");
  actions.forEach((action, index) => {
    const button = actionButtons[index];
    if (!button) return;
    button.addEventListener("click", () => {
      closeModal();
      if (typeof action.onClick === "function") action.onClick();
    });
  });

  requestAnimationFrame(() => {
    const firstButton = refs.modalCard.querySelector(".modal-actions .btn");
    if (firstButton) firstButton.focus({ preventScroll: true });
    else refs.modalCard.focus({ preventScroll: true });
  });
}

export function closeModal() {
  if (!modalOpen) return;
  modalOpen = false;
  refs.modalOverlay.hidden = true;
  document.body.classList.remove("modal-open");
  modalDismissible = false;
  const callback = modalOnClose;
  modalOnClose = null;
  const previousFocus = modalLastFocus;
  modalLastFocus = null;
  if (previousFocus && document.contains(previousFocus) && !previousFocus.closest("[hidden]")) {
    try {
      previousFocus.focus({ preventScroll: true });
    } catch (error) {
      /* no-op */
    }
  }
  if (typeof callback === "function") callback();
}

export function forceCloseModal() {
  modalOnClose = null;
  if (modalOpen) closeModal();
}

export function bindGlobalUI() {
  refs.modalOverlay.addEventListener("click", (event) => {
    if (event.target === refs.modalOverlay && modalDismissible) closeModal();
  });

  document.addEventListener("keydown", (event) => {
    if (!modalOpen) return;
    if (event.key === "Escape" && modalDismissible) {
      event.preventDefault();
      closeModal();
      return;
    }
    if (event.key !== "Tab") return;
    const focusable = refs.modalCard.querySelectorAll(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    );
    if (focusable.length === 0) {
      event.preventDefault();
      refs.modalCard.focus();
      return;
    }
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    if (event.shiftKey && document.activeElement === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && document.activeElement === last) {
      event.preventDefault();
      first.focus();
    }
  });
}
