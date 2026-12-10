/* Shared game rules used by both the browser client and the Node server. */

export function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

export function hamming(a, b) {
  const length = Math.max(a.length, b.length);
  let distance = 0;
  for (let index = 0; index < length; index += 1) {
    if ((a[index] || "") !== (b[index] || "")) distance += 1;
  }
  return distance;
}

export function changedIndex(previous, next) {
  if (previous.length !== next.length) return -1;
  let spot = -1;
  for (let index = 0; index < previous.length; index += 1) {
    if (previous[index] !== next[index]) {
      if (spot >= 0) return -1;
      spot = index;
    }
  }
  return spot;
}

/**
 * Structural validation for a submitted ladder word.
 * Dictionary membership is intentionally NOT checked here: bluffs are legal
 * until an opponent challenges the word.
 */
export function validateMove({
  word,
  previousWord,
  startWord,
  history = [],
  difficulty = "easy",
  lastChangedIndex = null
}) {
  const length = previousWord.length;
  if (word.length !== length) {
    return {
      ok: false,
      message: `Use exactly ${length} letters. ${startWord} → ${previousWord} is a ${length}-letter ladder.`
    };
  }
  if (!/^[A-Z]+$/.test(word)) {
    return { ok: false, message: "Letters only, please. No spaces or punctuation." };
  }
  if (word === startWord || history.some((entry) => entry.word === word)) {
    return { ok: false, message: `${word} has already been played in this ladder.` };
  }
  const distance = hamming(previousWord, word);
  if (distance === 0) {
    return { ok: false, message: "That's the same word. Change exactly one letter." };
  }
  if (distance > 1) {
    const rearranged =
      word.split("").sort().join("") === previousWord.split("").sort().join("");
    return {
      ok: false,
      message: rearranged
        ? "Anagrams don't count. Keep the letters in place and change exactly one."
        : `Change exactly one letter — ${word} is ${distance} letters away from ${previousWord}.`
    };
  }
  const spot = changedIndex(previousWord, word);
  if (difficulty === "hard" && lastChangedIndex !== null && spot === lastChangedIndex) {
    return {
      ok: false,
      message: `Hard rule: spot ${spot + 1} was changed on the previous move. Pick a different letter.`
    };
  }
  return { ok: true, message: "" };
}

export function sanitizePlayerName(name, index = 0) {
  const cleaned = String(name || "")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 16);
  return cleaned || `Player ${index + 1}`;
}

export function normalizeRoomCode(value) {
  return String(value || "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 6);
}
