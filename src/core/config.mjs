/* SPDX-License-Identifier: GPL-3.0-only */
/** Shared runtime constants and persisted visualizer preferences. */
export const BAND_COUNT = 64;
// High-resolution measured log-frequency source bands; display density is user-selectable.
export const SPECTRUM_BIN_COUNT = 192;
export const SPECTRUM_BAR_OPTIONS = Object.freeze([48, 64, 96, 128, 160, 192, 256, 320]);
export const WAVE_COUNT = 128;
export const SETTINGS_KEY = "1812.visualizer.settings.v027";
export const LEGACY_SETTINGS_KEYS = [
  "1812.visualizer.settings.v026",
  "1812.visualizer.settings.v025",
  "1812.visualizer.settings.v024",
  "1812.visualizer.settings.v023",
  "1812.visualizer.settings.v022",
  "1812.visualizer.settings.v021",
  "1812.visualizer.settings.v020",
  "1812.visualizer.settings.v019"
];

export const DEFAULTS = Object.freeze({
  sensitivity: 1.35,
  spectrumBars: 64,
  beatImpact: 2.1,
  beatSensitivity: 1.25,
  smoothing: 0.3,
  quality: "balanced",
  reduceMotion: false,
  sakugaFx: true,
  glow: "full"
});

export const QUALITY = Object.freeze({
  performance: Object.freeze({ fps: 36, dpr: 0.9, particles: 8, contour: 88 }),
  balanced: Object.freeze({ fps: 48, dpr: 1.0, particles: 14, contour: 128 }),
  high: Object.freeze({ fps: 60, dpr: 1.2, particles: 22, contour: 176 })
});

export function clamp(value, min = 0, max = 1) {
  const number = Number(value);
  return Math.max(min, Math.min(max, Number.isFinite(number) ? number : 0));
}

export function loadSettings() {
  const restore = (value) => {
    if (!value || typeof value !== "object") return null;
    const {
      sakuraFx: _obsoleteSakuraFx,
      audioImpactFx: _removedAudioImpactFx,
      ...saved
    } = value;
    const requestedBars = Number(saved.spectrumBars);
    return {
      ...DEFAULTS,
      ...saved,
      spectrumBars: SPECTRUM_BAR_OPTIONS.includes(requestedBars) ? requestedBars : DEFAULTS.spectrumBars,
      reduceMotion: saved.reduceMotion === true,
      sakugaFx: saved.sakugaFx !== false,
      // Older saves stored a boolean.
      glow: saved.glow === false || saved.glow === "off" ? "off" : saved.glow === "light" ? "light" : "full"
    };
  };
  try {
    const storage = globalThis.localStorage;
    const current = restore(JSON.parse(storage?.getItem(SETTINGS_KEY) || "null"));
    if (current) return current;
    for (const key of LEGACY_SETTINGS_KEYS) {
      const legacy = restore(JSON.parse(storage?.getItem(key) || "null"));
      if (legacy) return legacy;
    }
  } catch (_error) {
    // Browser storage can be disabled; defaults remain fully functional.
  }
  return { ...DEFAULTS };
}
