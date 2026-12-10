/* Small Web Audio synthesizer. No external audio files. */
export function createAudio(getSettings) {
  let context = null;

  function init() {
    if (!getSettings().sound) return null;
    if (!context) {
      const Ctx = window.AudioContext || window.webkitAudioContext;
      if (!Ctx) return null;
      context = new Ctx();
    }
    if (context.state === "suspended") context.resume().catch(() => {});
    return context;
  }

  function tone({ freq = 440, duration = 0.1, type = "sine", volume = 0.05, delay = 0, slideTo = null }) {
    const ctx = init();
    if (!ctx) return;
    const start = ctx.currentTime + delay;
    const oscillator = ctx.createOscillator();
    const gain = ctx.createGain();
    oscillator.type = type;
    oscillator.frequency.setValueAtTime(freq, start);
    if (slideTo) oscillator.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), start + duration);
    gain.gain.setValueAtTime(0.0001, start);
    gain.gain.exponentialRampToValueAtTime(volume, start + 0.012);
    gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
    oscillator.connect(gain);
    gain.connect(ctx.destination);
    oscillator.start(start);
    oscillator.stop(start + duration + 0.03);
  }

  function tick(urgent = false) {
    const settings = getSettings();
    if (!settings.sound || !settings.ticking) return;
    tone({ freq: urgent ? 980 : 720, duration: 0.045, type: "square", volume: urgent ? 0.045 : 0.022 });
  }

  const valid = () => {
    tone({ freq: 880, duration: 0.1, type: "sine", volume: 0.07 });
    tone({ freq: 1320, duration: 0.16, type: "sine", volume: 0.06, delay: 0.09 });
  };

  const error = () => tone({ freq: 180, duration: 0.13, type: "sawtooth", volume: 0.045, slideTo: 120 });

  const buzzer = () => {
    tone({ freq: 135, duration: 0.55, type: "sawtooth", volume: 0.09, slideTo: 70 });
    tone({ freq: 92, duration: 0.58, type: "square", volume: 0.045, delay: 0.04, slideTo: 55 });
  };

  const challengeAlarm = () => {
    tone({ freq: 740, duration: 0.09, type: "square", volume: 0.05 });
    tone({ freq: 990, duration: 0.09, type: "square", volume: 0.05, delay: 0.12 });
  };

  const pass = () => {
    tone({ freq: 420, duration: 0.08, type: "sine", volume: 0.035 });
    tone({ freq: 560, duration: 0.1, type: "sine", volume: 0.035, delay: 0.07 });
  };

  const victory = () => {
    [523.25, 659.25, 783.99, 1046.5, 1318.5].forEach((freq, index) => {
      tone({ freq, duration: 0.28, type: "triangle", volume: 0.075, delay: index * 0.13 });
    });
  };

  const blip = () => tone({ freq: 660, duration: 0.09, type: "sine", volume: 0.045 });

  return { init, tone, tick, valid, error, buzzer, challengeAlarm, pass, victory, blip };
}
