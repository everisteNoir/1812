/* SPDX-License-Identifier: GPL-3.0-only */
import { BAND_COUNT, SPECTRUM_BAR_OPTIONS, WAVE_COUNT, SETTINGS_KEY, DEFAULTS, QUALITY, clamp, loadSettings } from "../core/config.mjs";
import { isLocalPageExtensionHost } from "../core/origin.mjs";
import { YouTubeWebRtcReceiver } from "../audio/YouTubeWebRtcReceiver.mjs";
import { ANALYSER_FFT_SIZE, createLogBandMap, normalizeFrequencyData, fillLogSpectrumTargets, extractMacroEnergies, extractAudioFeatures } from "../audio/AudioFeatures.mjs";
import { BackgroundRenderer } from "../render/BackgroundRenderer.mjs";
import { HeartVisualizer } from "../visualizers/heart/HeartVisualizer.mjs";
import { drawSpectrum } from "../visualizers/spectrum/SpectrumVisualizer.mjs";
import { bindSakugaInteractions } from "../effects/SakugaInteractionFX.mjs";
import { VisualizerRegistry } from "../visualizers/registry.mjs";

const IS_LOOPBACK_PAGE = isLocalPageExtensionHost(location.hostname);
const ANIME_MODULE_URL = "https://cdn.jsdelivr.net/npm/animejs@5.0.1/dist/modules/index.js";
let animeEngine = null;
let animePromise = null;

function loadAnimeEngine() {
  if (animeEngine) return Promise.resolve(animeEngine);
  if (!animePromise) {
    animePromise = import(ANIME_MODULE_URL)
      .then((module) => {
        animeEngine = module;
        document.documentElement.classList.add("has-anime");
        return module;
      })
      .catch(() => null);
  }
  return animePromise;
}
  const $ = (id) => document.getElementById(id);
  const canvas = $("visualizer");
  const ctx = canvas.getContext("2d", { alpha: false, desynchronized: true });
  const state = {
    settings: loadSettings(), mode: "heart", status: "idle", connected: false, preview: false,
    rawBands: new Float32Array(BAND_COUNT), targetBands: new Float32Array(BAND_COUNT),
    smoothBands: new Float32Array(BAND_COUNT),
    macroEnergyTargets: new Float32Array(3),
    waveform: new Float32Array(WAVE_COUNT), energy: 0, rms: 0, peak: 0,
    spectralCentroidHz: 0, spectralRolloffHz: 0, spectralFlatness: 0, spectralFlux: 0, zeroCrossingRate: 0,
    crestFactor: 0, tempoBpm: 0, beatTimes: [],
    sampleRate: 48000,
    beat: false, beatPulse: 0, bassEnergy: 0, lastMacroBass: 0, lastBassAccent: 0,
    width: 0, height: 0, centerX: 0, centerY: 0, dpr: 1, lastRender: 0, lastFrame: 0,
    remoteSource: "", remoteTitle: "", remoteArtist: "", siteContext: null, siteSource: null, siteStream: null, siteAudio: null,
    siteAnalyser: null, spectrumAnalyser: null, spectrumDb: null, siteMuteSink: null, siteFrameTimer: 0, siteObjectUrl: null, siteSourceLabel: "", siteGestureHandler: null, toastTimer: 0, previewStart: 0,
    siteFluxAverage: 0, siteLastBeat: 0
  };

  const youtubeWebRtcReceiver = IS_LOOPBACK_PAGE
    ? new YouTubeWebRtcReceiver({
      target: window,
      documentTarget: document,
      origin: location.origin,
      onStart: async ({ title, artist }) => {
        state.remoteSource = "YOUTUBE";
        state.remoteTitle = title;
        state.remoteArtist = artist;
        state.preview = false;
        $("preview").textContent = "PREVIEW";
        await closeWebsiteSource();
        setStatus("connecting", "Waiting for the experimental Firefox adapter to provide an audio stream…");
        $("source-label").textContent = "YOUTUBE · FIREFOX";
        if (title) $("message").textContent = `NOW PLAYING · ${title}${artist ? ` — ${artist}` : ""}`;
      },
      onStream: async (stream) => {
        try {
          await startStreamSource(stream, "YOUTUBE · FIREFOX");
          state.remoteSource = "YOUTUBE";
          $("source-label").textContent = "YOUTUBE · FIREFOX";
          if (state.remoteTitle) $("message").textContent = `NOW PLAYING · ${state.remoteTitle}${state.remoteArtist ? ` — ${state.remoteArtist}` : ""}`;
        } catch (error) {
          setStatus("error", `Could not analyze the received YouTube stream: ${error?.name || "Error"}: ${error?.message || String(error)}`);
        }
      },
      onState: (kind, message) => {
        // A remote track can arrive before Firefox allows this page's AudioContext
        // to resume. Do not overwrite the explicit user-gesture requirement.
        if (state.siteContext && state.siteContext.state !== "running" && !["error", "stopped"].includes(kind)) {
          setStatus("waiting-gesture", "The audio stream has arrived. Click this visualizer page once to enable Firefox audio analysis.");
          return;
        }
        setStatus(kind, message || undefined);
        if (state.remoteSource === "YOUTUBE") $("source-label").textContent = "YOUTUBE · FIREFOX";
      },
      onMetadata: ({ title, artist }) => {
        state.remoteTitle = title || state.remoteTitle;
        state.remoteArtist = artist || state.remoteArtist;
        if (state.remoteTitle) $("message").textContent = `NOW PLAYING · ${state.remoteTitle}${state.remoteArtist ? ` — ${state.remoteArtist}` : ""}`;
      },
      onStop: async (message) => {
        await closeWebsiteSource();
        state.remoteSource = "";
        state.remoteTitle = "";
        state.remoteArtist = "";
        resetAnalysisState();
        setStatus("idle", message || "Firefox audio session stopped.");
      }
    })
    : null;

  if (youtubeWebRtcReceiver) {
    // The experimental Firefox receiver accepts WebRTC only after this page bridge is initialized.
    document.documentElement.setAttribute("data-1812-webrtc-ready", "true");
  }

  const controls = {
    sensitivity: { input: $("sensitivity"), output: $("sensitivity-value"), fmt: (v) => `${v.toFixed(1)}×` },
    beatImpact: { input: $("beat-impact"), output: $("beat-impact-value"), fmt: (v) => `${v.toFixed(1)}×` },
    beatSensitivity: { input: $("beat-sensitivity"), output: $("beat-sensitivity-value"), fmt: (v) => `${v.toFixed(1)}×` },
    smoothing: { input: $("smoothing"), output: $("smoothing-value"), fmt: (v) => `${Math.round(v * 100)}%` }
  };
  const previewBands = new Float32Array(BAND_COUNT);
  const previewWave = new Float32Array(WAVE_COUNT);
  const previewDb = new Float32Array(ANALYSER_FFT_SIZE / 2);
  const backgroundRenderer = new BackgroundRenderer(ctx);
  const heartVisualizer = new HeartVisualizer(ctx);
  const visualizers = new VisualizerRegistry()
    .register("heart", heartVisualizer)
    .register("spectrum", { draw: (renderState, _cx, _cy, _scale, time, deltaSeconds) => drawSpectrum(ctx, renderState, time, deltaSeconds) });

  function showToast(message, duration = 4200) {
    const toast = $("toast");
    toast.textContent = message;
    toast.classList.add("visible");
    clearTimeout(state.toastTimer);
    if (duration > 0) state.toastTimer = setTimeout(() => toast.classList.remove("visible"), duration);
  }

  function setStatus(kind, text) {
    state.status = kind;
    state.connected = kind === "connected";
    const labels = {
      idle: "READY FOR AUDIO",
      connecting: "CONNECTING", reconnecting: "TRACK CHANGED · RECONNECTING",
      "waiting-track": "WAITING FOR NEXT TRACK", "waiting-gesture": "WAITING FOR PAGE CLICK",
      connected: state.remoteSource === "YOUTUBE" ? "YOUTUBE CONNECTED" : "AUDIO CONNECTED",
      error: "CAPTURE ERROR", stopped: "CAPTURE STOPPED", stopping: "STOPPING"
    };
    const status = $("status");
    status.dataset.state = kind;
    status.innerHTML = `<i></i>${labels[kind] || kind.toUpperCase()}`;
    $("source-label").textContent = state.remoteSource === "YOUTUBE"
      ? "YOUTUBE · FIREFOX"
      : (kind === "connected" ? "AUDIO INPUT · CONNECTED" : "BROWSER INPUT");
    $("eyebrow").textContent = kind === "connected" ? "SIGNAL RECEIVED / ON-DEVICE ANALYSIS" : kind === "error" ? "AUDIO INPUT UNAVAILABLE" : "AUDIO VISUAL SYSTEM";
    $("message").textContent = text || (kind === "connected"
      ? "Audio is analyzed on this device. No audio is uploaded."
      : "Choose a file, microphone or shared browser tab.");
    $("stop").disabled = !["connected", "connecting", "reconnecting", "waiting-track", "waiting-gesture", "stopping"].includes(kind);
    if (kind === "connected") {
      state.preview = false;
      $("preview").textContent = "PREVIEW";
    }
  }

  function resetAnalysisState() {
    state.targetBands.fill(0);
    state.rawBands.fill(0);
    state.smoothBands.fill(0);
    state.macroEnergyTargets.fill(0);
    state.spectrumDb = null;
    state.waveform.fill(0);
    state.lastMacroBass = 0;
    state.bassEnergy = 0;
    state.energy = state.rms = state.peak = 0;
    state.spectralCentroidHz = state.spectralRolloffHz = state.spectralFlatness = state.spectralFlux = state.zeroCrossingRate = 0;
    state.crestFactor = state.tempoBpm = 0;
    state.beatTimes.length = 0;
    state.siteFluxAverage = 0;
    state.siteLastBeat = 0;
  }

  function applyFeatureFrame(bands, waveform, features, beat) {
    for (let i = 0; i < BAND_COUNT; i += 1) {
      const value = state.rawBands[i] = clamp(bands[i]);
      state.targetBands[i] = value;
    }
    for (let i = 0; i < WAVE_COUNT; i += 1) state.waveform[i] = clamp(waveform[i], -1, 1);

    state.rms = clamp(features.rms);
    state.energy = clamp(features.rms * 3.4);
    state.peak = clamp(features.peak);
    state.spectralCentroidHz = Math.max(0, features.spectralCentroidHz || 0);
    state.spectralRolloffHz = Math.max(0, features.spectralRolloffHz || 0);
    state.spectralFlatness = clamp(features.spectralFlatness || 0);
    state.spectralFlux = clamp((features.spectralFlux || 0) * 22);
    state.zeroCrossingRate = clamp(features.zeroCrossingRate || 0);
    state.crestFactor = Math.min(12, Math.max(0, features.crestFactor || 0));

    // The small UI brand accent now uses the same bass macro as Spectrum;
    // noisy upper FFT bins no longer generate independent accent triggers.
    const bassNow = state.macroEnergyTargets[0];
    const bassRise = Math.max(0, bassNow - state.lastMacroBass);
    state.bassEnergy = bassNow;
    if (bassNow > 0.20 && bassRise > 0.045) triggerBassAccent(clamp(bassRise * 5.5));
    state.lastMacroBass = bassNow;

    if (beat) {
      const now = performance.now();
      state.beat = true;
      state.beatTimes.push(now);
      while (state.beatTimes.length > 9 || (state.beatTimes.length && now - state.beatTimes[0] > 12000)) state.beatTimes.shift();
      if (state.beatTimes.length >= 3) {
        const intervals = [];
        for (let i = 1; i < state.beatTimes.length; i += 1) intervals.push(state.beatTimes[i] - state.beatTimes[i - 1]);
        intervals.sort((a, b) => a - b);
        const median = intervals[Math.floor(intervals.length / 2)];
        const bpm = 60000 / median;
        if (bpm >= 40 && bpm <= 220) state.tempoBpm = Math.round(bpm);
      }
      triggerBeatAccent();
    }
    state.lastFrame = performance.now();
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    const stageRect = $("top").getBoundingClientRect();
    const width = Math.max(1, rect.width);
    const height = Math.max(1, rect.height);
    // Place the Heart at the centre of the actual stage between header/footer.
    state.centerX = stageRect.left + stageRect.width * 0.5 - rect.left;
    state.centerY = stageRect.top + stageRect.height * 0.5 - rect.top;
    const quality = QUALITY[state.settings.quality] || QUALITY.balanced;
    const dpr = Math.min(window.devicePixelRatio || 1, quality.dpr);
    const sizeChanged = width !== state.width || height !== state.height || dpr !== state.dpr;
    if (sizeChanged) {
      state.width = width;
      state.height = height;
      state.dpr = dpr;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    // Quality changes rebuild contour detail even when the canvas dimensions stay fixed.
    visualizers.resize(quality.contour);
  }

  function previewFrame(time) {
    const t = (time - state.previewStart) * .001;
    let transient = Math.max(0, Math.sin(t * 5.1) - 0.86) * 1.4;

    for (let i = 0; i < BAND_COUNT; i += 1) {
      const position = i / BAND_COUNT;
      previewBands[i] = clamp(0.17 + 0.13 * Math.sin(t * 2.2 + i * 0.13) + 0.11 * Math.sin(t * 5.4 - i * 0.19) + transient * 0.32);
    }
    for (let i = 0; i < WAVE_COUNT; i += 1) {
      const phase = i / WAVE_COUNT * Math.PI * 2;
      previewWave[i] = Math.sin(phase * 5 + t * 5) * (0.16 + transient * 0.18) + Math.sin(phase * 11 - t * 3) * 0.045;
    }
    const energy = 0.18 + 0.06 * Math.sin(t * 2.1) + transient * 0.12;
    const features = {
      rms: energy / 3.4,
      peak: clamp(energy * 1.9),
      zeroCrossingRate: 0.035 + 0.045 * (0.5 + 0.5 * Math.sin(t * 2.7)),
      spectralCentroidHz: 900 + 900 * (0.5 + 0.5 * Math.sin(t * 1.35)),
      spectralRolloffHz: 4200 + 2400 * (0.5 + 0.5 * Math.sin(t * 0.8)),
      spectralFlatness: 0.18 + 0.36 * (0.5 + 0.5 * Math.sin(t * 1.8)),
      spectralFlux: transient * 0.015
    };
    state.macroEnergyTargets[0] = clamp(0.20 + transient * 0.46 + 0.05 * (0.5 + 0.5 * Math.sin(t * 1.8)));
    state.macroEnergyTargets[1] = clamp(0.22 + 0.13 * (0.5 + 0.5 * Math.sin(t * 2.2)) + transient * 0.08);
    state.macroEnergyTargets[2] = clamp(state.macroEnergyTargets[0] * 0.56 + state.macroEnergyTargets[1] * 0.44);
    applyFeatureFrame(previewBands, previewWave, features, transient > 0.68);
    fillPreviewSpectrum(t);
  }

  // Synthetic dBFS spectrum: a 126 BPM kick, a wandering melody and off-beat hats.
  function fillPreviewSpectrum(t) {
    const beat = t * 2.1;
    const kick = Math.exp(-(beat % 1) * 7);
    const hat = Math.exp(-((beat + 0.5) % 1) * 12);
    const binHz = 48000 / ANALYSER_FFT_SIZE;
    const peaks = [
      [55, -68 + kick * 46, 0.7],
      [330 + 180 * Math.sin(t * 1.7), -46, 0.25],
      [1100 + 500 * Math.sin(t * 2.9), -54 + 6 * Math.sin(t * 5), 0.3],
      [2800 + 900 * Math.sin(t * 1.1), -60, 0.4],
      [9000, -78 + hat * 26, 0.8]
    ];
    for (let bin = 1; bin < previewDb.length; bin += 1) {
      const frequency = bin * binHz;
      let db = -82 - 3 * Math.log2(Math.max(1, frequency / 100)) + 5 * Math.sin(bin * 0.37 + t * 6);
      for (const [hz, level, octaves] of peaks) {
        db = Math.max(db, level - 12 * (Math.log2(frequency / hz) / octaves) ** 2);
      }
      previewDb[bin] = db;
    }
    state.sampleRate = 48000;
    state.spectrumDb = previewDb;
  }

  function render(time) {
    if (document.hidden) {
      state.lastRender = time;
      requestAnimationFrame(render);
      return;
    }
    const quality = QUALITY[state.settings.quality] || QUALITY.balanced;
    // The tolerance keeps a 48 fps preset from skipping every other frame on 60 Hz screens.
    if (time - state.lastRender >= (1000 / quality.fps) * 0.75) {
      const deltaSeconds = Math.max(0.001, Math.min(0.08, (time - (state.lastRender || time)) / 1000));
      state.lastRender = time;
      if (state.preview) previewFrame(time);
      const smoothing = state.settings.smoothing;
      const bandAttack = 1 - Math.exp(-(deltaSeconds * 1000) / 12);
      const bandRelease = 1 - Math.exp(-(deltaSeconds * 1000) / (55 + smoothing * 145));
      for (let i = 0; i < BAND_COUNT; i += 1) {
        const target = state.targetBands[i];
        const current = state.smoothBands[i];
        const rate = target > current ? bandAttack : bandRelease;
        state.smoothBands[i] = current + (target - current) * rate;
      }
      if (state.beat) state.beatPulse = 1;
      state.beatPulse *= Math.exp(-deltaSeconds / 0.165);
      state.beat = false;

      // Read per rendered frame: this analyser does its own smoothing-free capture.
      if (state.spectrumAnalyser) state.spectrumAnalyser.getFloatFrequencyData(state.spectrumDb);
      backgroundRenderer.draw(state, time);
      const cx = Number.isFinite(state.centerX) ? state.centerX : state.width * .5;
      const cy = Number.isFinite(state.centerY) ? state.centerY : state.height * .5;
      const scale = Math.max(4.8, Math.min(state.width * .017, state.height * .0155));
      visualizers.draw(state.mode, state, cx, cy, scale, time, deltaSeconds);
      if (state.connected && state.lastFrame && performance.now() - state.lastFrame > 4500 && state.status === "connected") {
        setStatus("waiting-track", "No new audio frame yet. Waiting for the source to provide audio.");
      }
    }
    requestAnimationFrame(render);
  }

  function saveSettings() {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(state.settings)); }
    catch (_error) { showToast("Settings storage is unavailable; changes remain active for this session."); }
  }

  function setSettingsPanel(open) {
    const panel = $("settings-panel");
    panel.setAttribute("aria-hidden", open ? "false" : "true");
    $("settings-open").setAttribute("aria-expanded", open ? "true" : "false");
    $("settings-scrim").classList.toggle("visible", open);
    panel.classList.toggle("open", open);
    if (state.settings.reduceMotion) {
      // Anime.js may have left inline transforms on the drawer. Clear them so
      // the CSS open/closed state remains immediate while Reduce Motion is on.
      panel.style.removeProperty("transform");
      panel.style.removeProperty("opacity");
      panel.querySelectorAll(".slider-row, .select-row, .switch-row, .settings-actions").forEach((row) => {
        row.style.removeProperty("transform");
        row.style.removeProperty("opacity");
      });
      if (!open) $("settings-open").focus();
      return;
    }
    if (animeEngine?.createTimeline && animeEngine?.stagger) {
      const rows = panel.querySelectorAll(".slider-row, .select-row, .switch-row, .settings-actions");
      const springEase = animeEngine.spring ? animeEngine.spring({ bounce: 0.16, duration: 500 }) : "out(3)";
      const timeline = animeEngine.createTimeline({
        defaults: { duration: 500, ease: springEase },
        onComplete: () => {
          if (!open) {
            panel.classList.remove("open");
            panel.style.removeProperty("transform");
            panel.style.removeProperty("opacity");
            $("settings-open").focus();
          }
        }
      });
      timeline.add(panel, {
        x: open ? ["105%", "0%"] : ["0%", "105%"],
        opacity: open ? [0.72, 1] : [1, 0.72]
      }, 0);
      if (open) timeline.add(rows, {
        opacity: [0, 1], x: [16, 0],
        delay: animeEngine.stagger(34, { start: 95 }),
        duration: 390, ease: "out(3)"
      }, 80);
    } else if (animeEngine?.animate) {
      animeEngine.animate(panel, {
        x: open ? ["105%", "0%"] : ["0%", "105%"],
        opacity: open ? [0.72, 1] : [1, 0.72],
        duration: 500, ease: "out(3)",
        onComplete: () => {
          if (!open) {
            panel.classList.remove("open");
            panel.style.removeProperty("transform");
            $("settings-open").focus();
          }
        }
      });
    }
  }

  function openSettings() { setSettingsPanel(true); }
  function closeSettings() { setSettingsPanel(false); }

  function triggerBeatAccent() {
    if (!animeEngine?.animate || state.settings.reduceMotion) return;
    const springEase = animeEngine.spring ? animeEngine.spring({ bounce: 0.26, duration: 390 }) : "out(3)";
    const logo = document.querySelector(".brand-symbol");
    if (logo) animeEngine.animate(logo, {
      scale: [1, 1.24, 1],
      rotate: ["0deg", "-8deg", "0deg"],
      duration: 420,
      ease: springEase
    });
  }

  function triggerBassAccent(strength) {
    if (!animeEngine?.animate || state.settings.reduceMotion || strength < 0.42) return;
    const now = performance.now();
    if (now - state.lastBassAccent < 180) return;
    state.lastBassAccent = now;
    const springEase = animeEngine.spring ? animeEngine.spring({ bounce: 0.24, duration: 330 }) : "out(3)";
    const logo = document.querySelector(".brand-symbol");
    if (logo) animeEngine.animate(logo, {
      scale: [1, 1.14, 0.985, 1],
      rotate: ["0deg", "-4.5deg", "1.5deg", "0deg"],
      duration: 350,
      ease: springEase
    });
  }

  // Standalone GitHub Pages inputs. All audio remains in this tab's memory.
  async function closeWebsiteSource() {
    clearInterval(state.siteFrameTimer);
    state.siteFrameTimer = 0;
    if (state.siteGestureHandler) {
      document.removeEventListener("pointerdown", state.siteGestureHandler, true);
      document.removeEventListener("keydown", state.siteGestureHandler, true);
      state.siteGestureHandler = null;
    }
    try { state.siteAudio?.pause(); } catch (_error) { /* ignore */ }
    if (state.siteStream) for (const track of state.siteStream.getTracks()) { try { track.stop(); } catch (_error) {} }
    try { state.siteSource?.disconnect(); } catch (_error) {}
    try { state.siteAnalyser?.disconnect(); } catch (_error) {}
    state.spectrumAnalyser = null;
    try { state.siteMuteSink?.disconnect(); } catch (_error) {}
    if (state.siteContext && state.siteContext.state !== "closed") await state.siteContext.close().catch(() => {});
    state.siteAudio?.remove();
    state.siteAudio = state.siteStream = state.siteSource = state.siteAnalyser = state.siteMuteSink = state.siteContext = null;
    state.siteSourceLabel = "";
    if (state.siteObjectUrl) URL.revokeObjectURL(state.siteObjectUrl);
    state.siteObjectUrl = null;
    state.connected = false;
    resetAnalysisState();
  }

  function attachAudioGestureUnlock() {
    if (state.siteGestureHandler) return;
    const handler = (event) => {
      if (!event.isTrusted || !state.siteContext || state.siteContext.state === "running") return;
      void resumeWebsiteAudioContext();
    };
    state.siteGestureHandler = handler;
    document.addEventListener("pointerdown", handler, true);
    document.addEventListener("keydown", handler, true);
  }

  async function resumeWebsiteAudioContext() {
    const context = state.siteContext;
    if (!context || context.state === "closed") return false;
    try { await context.resume(); }
    catch (error) {
      setStatus("waiting-gesture", `Firefox has paused audio analysis. Click this page once to resume it (${error?.name || "AudioContext"}).`);
      attachAudioGestureUnlock();
      return false;
    }
    if (state.siteContext !== context || context.state !== "running") {
      attachAudioGestureUnlock();
      return false;
    }
    if (state.siteGestureHandler) {
      document.removeEventListener("pointerdown", state.siteGestureHandler, true);
      document.removeEventListener("keydown", state.siteGestureHandler, true);
      state.siteGestureHandler = null;
    }
    runAnalyserLoop();
    setStatus("connected", `${state.siteSourceLabel || "Audio input"} connected. Analysis runs in this visualizer page.`);
    $("source-label").textContent = state.siteSourceLabel || "AUDIO INPUT";
    return true;
  }

  function configureAnalyser(context) {
    const analyser = context.createAnalyser();
    analyser.fftSize = ANALYSER_FFT_SIZE;
    analyser.smoothingTimeConstant = 0.85;
    analyser.minDecibels = -100;
    analyser.maxDecibels = -18;
    return analyser;
  }

  // Spectrum needs raw frames; the 0.85-smoothed analyser stays for Heart and beats.
  function attachSpectrumAnalyser() {
    const analyser = state.siteContext.createAnalyser();
    analyser.fftSize = ANALYSER_FFT_SIZE;
    analyser.smoothingTimeConstant = 0;
    state.siteSource.connect(analyser);
    state.spectrumAnalyser = analyser;
    state.spectrumDb = new Float32Array(analyser.frequencyBinCount).fill(-Infinity);
  }

  async function startFileSource(file) {
    youtubeWebRtcReceiver?.stop("A local audio file was selected.");
    state.remoteSource = "";
    state.remoteTitle = "";
    state.remoteArtist = "";
    await closeWebsiteSource();
    try {
      const audio = document.createElement("audio");
      audio.controls = true;
      audio.preload = "auto";
      audio.className = "file-audio-player";
      state.siteObjectUrl = URL.createObjectURL(file);
      audio.src = state.siteObjectUrl;
      $("website-inputs").appendChild(audio);
      state.siteAudio = audio;
      state.siteContext = new AudioContext({ latencyHint: "interactive" });
      state.siteAnalyser = configureAnalyser(state.siteContext);
      state.siteSource = state.siteContext.createMediaElementSource(audio);
      state.siteSource.connect(state.siteAnalyser);
      state.siteAnalyser.connect(state.siteContext.destination);
      attachSpectrumAnalyser();
      await state.siteContext.resume();
      await audio.play();
      runAnalyserLoop();
      setStatus("connected", `Playing local file: ${file.name}. Audio stays in this browser tab.`);
      $("source-label").textContent = "DEVICE FILE";
    } catch (error) {
      await closeWebsiteSource();
      setStatus("error", `Could not play this file: ${error.name}: ${error.message}`);
    }
  }

  async function startStreamSource(stream, label) {
    await closeWebsiteSource();
    state.siteStream = stream;
    state.siteSourceLabel = label;
    state.siteContext = new AudioContext({ latencyHint: "interactive" });
    state.siteAnalyser = configureAnalyser(state.siteContext);
    state.siteSource = state.siteContext.createMediaStreamSource(stream);
    state.siteMuteSink = state.siteContext.createGain();
    state.siteMuteSink.gain.value = 0;
    state.siteSource.connect(state.siteAnalyser);
    state.siteAnalyser.connect(state.siteMuteSink);
    state.siteMuteSink.connect(state.siteContext.destination);
    attachSpectrumAnalyser();
    for (const track of stream.getAudioTracks()) {
      track.addEventListener("ended", () => {
        if (state.siteStream === stream && state.remoteSource === "YOUTUBE") {
          setStatus("waiting-track", "YouTube changed its audio track. Waiting for the replacement stream…");
        }
      }, { once: true });
    }
    const resumed = await resumeWebsiteAudioContext();
    if (!resumed) {
      setStatus("waiting-gesture", "The YouTube audio stream arrived, but Firefox requires one click inside this page before audio analysis can run.");
      $("source-label").textContent = label;
      attachAudioGestureUnlock();
      showToast("Audio received. Click anywhere on this visualizer page once to enable analysis.", 9000);
    }
  }

  function runAnalyserLoop() {
    const analyser = state.siteAnalyser;
    if (!analyser) return;
    const dbData = new Float32Array(analyser.frequencyBinCount);
    const magnitude = new Float32Array(analyser.frequencyBinCount);
    const previousMagnitude = new Float32Array(analyser.frequencyBinCount);
    const timeDomain = new Float32Array(analyser.fftSize);
    const byteTimeDomain = typeof analyser.getFloatTimeDomainData === "function" ? null : new Uint8Array(analyser.fftSize);
    const sampleRate = state.siteContext.sampleRate;
    const heartMap = createLogBandMap(BAND_COUNT, sampleRate, analyser.fftSize, analyser.frequencyBinCount, 30, 12000);
    let hasPreviousSpectrum = false;
    state.sampleRate = sampleRate;
    clearInterval(state.siteFrameTimer);
    state.siteFrameTimer = setInterval(() => {
      if (state.siteAnalyser !== analyser) return;
      analyser.getFloatFrequencyData(dbData);
      if (byteTimeDomain) {
        analyser.getByteTimeDomainData(byteTimeDomain);
        for (let i = 0; i < timeDomain.length; i += 1) timeDomain[i] = (byteTimeDomain[i] - 128) / 128;
      } else {
        analyser.getFloatTimeDomainData(timeDomain);
      }

      // Do not pass AnalyserNode.maxDecibels as a dB range: it is an absolute
      // ceiling, not a width. The normalizer owns its dBFS display window.
      extractMacroEnergies(dbData, sampleRate, analyser.fftSize, state.macroEnergyTargets, state.settings.sensitivity);
      normalizeFrequencyData(dbData, magnitude, sampleRate, analyser.fftSize, state.settings.sensitivity);
      fillLogSpectrumTargets(magnitude, state.targetBands, heartMap);

      // The first FFT frame is only a baseline; it must not produce a fake beat.
      if (!hasPreviousSpectrum) {
        previousMagnitude.set(magnitude);
        hasPreviousSpectrum = true;
      }
      const features = extractAudioFeatures(timeDomain, magnitude, previousMagnitude, previewWave, sampleRate);
      const flux = features.spectralFlux;
      state.siteFluxAverage = state.siteFluxAverage * 0.94 + flux * 0.06;
      const threshold = Math.max(0.00075, state.siteFluxAverage * 1.22) / state.settings.beatSensitivity;
      const now = performance.now();
      const beat = flux > threshold && now - state.siteLastBeat > 115;
      if (beat) state.siteLastBeat = now;
      applyFeatureFrame(state.targetBands, previewWave, features, beat);
    }, 1000 / 50);
  }

  async function startMicrophone() {
    youtubeWebRtcReceiver?.stop("Microphone input was selected.");
    await closeWebsiteSource();
    try {
      if (!navigator.mediaDevices?.getUserMedia) throw new Error("Microphone input is unavailable in this browser.");
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
      await startStreamSource(stream, "MICROPHONE");
    } catch (error) {
      await closeWebsiteSource();
      setStatus("error", `Microphone was not connected: ${error.name}: ${error.message}`);
    }
  }

  async function startSharedTab() {
    youtubeWebRtcReceiver?.stop("Browser tab sharing was selected.");
    await closeWebsiteSource();
    if (!navigator.mediaDevices?.getDisplayMedia) {
      showToast("This browser does not support tab sharing. Use a local file or microphone.");
      return;
    }
    try {
      const display = await navigator.mediaDevices.getDisplayMedia({ video: true, audio: true });
      const audioTracks = display.getAudioTracks();
      for (const track of display.getVideoTracks()) track.stop();
      if (!audioTracks.length) {
        for (const track of display.getTracks()) track.stop();
        const message = /firefox/i.test(navigator.userAgent)
          ? "Firefox does not currently provide the selected tab audio to the website. Firefox audio sharing is being researched separately."
          : "The selected tab did not provide an audio track. Select a tab and enable audio sharing.";
        setStatus("error", message);
        showToast(message, 7600);
        return;
      }
      const stream = new MediaStream(audioTracks);
      for (const track of audioTracks) track.addEventListener("ended", () => closeWebsiteSource());
      await startStreamSource(stream, "SHARED TAB AUDIO");
    } catch (error) {
      await closeWebsiteSource();
      if (error.name !== "NotAllowedError") setStatus("error", `Tab audio was not connected: ${error.name}: ${error.message}`);
    }
  }

  function setupWebsiteInputs() {
    $("website-inputs").hidden = false;
    $("source-label").textContent = "BROWSER INPUT";
    const isFirefox = /firefox/i.test(navigator.userAgent);
    if (isFirefox) {
      $("share-button").textContent = "FIREFOX AUDIO · RESEARCH";
      $("share-button").disabled = true;
      $("share-button").title = "Firefox tab-audio sharing is an experimental research item and is not available in this release.";
    }
    $("file-button").addEventListener("click", () => $("file-input").click());
    $("file-input").addEventListener("change", (event) => {
      const file = event.target.files?.[0];
      if (file) startFileSource(file);
      event.target.value = "";
    });
    $("mic-button").addEventListener("click", startMicrophone);
    $("share-button").addEventListener("click", startSharedTab);
  }

  function bindControls() {
    bindSakugaInteractions(document, () => state.settings);
    for (const element of document.querySelectorAll(".source-button, .mode-button, .icon-button, .reset-button")) {
      element.addEventListener("pointerenter", () => {
        if (state.settings.reduceMotion) return;
        if (animeEngine?.animate && !element.disabled) animeEngine.animate(element, { y: -1.5, scale: 1.025, duration: 190, ease: "out(3)" });
      });
      element.addEventListener("pointerleave", () => {
        if (state.settings.reduceMotion) return;
        if (animeEngine?.animate) animeEngine.animate(element, { y: 0, scale: 1, duration: 230, ease: "out(3)" });
      });
    }
    $("settings-open").addEventListener("click", openSettings);
    $("settings-close").addEventListener("click", closeSettings);
    $("settings-scrim").addEventListener("click", closeSettings);
    window.addEventListener("keydown", (event) => { if (event.key === "Escape") closeSettings(); });

    for (const [key, control] of Object.entries(controls)) {
      control.input.addEventListener("input", () => {
        state.settings[key] = Number(control.input.value);
        control.output.value = control.fmt(state.settings[key]);
        saveSettings();
      });
    }
    $("quality").addEventListener("change", () => {
      state.settings.quality = $("quality").value;
      saveSettings();
      resize();
    });
    $("spectrum-bars").addEventListener("change", () => {
      const selected = Number($("spectrum-bars").value);
      state.settings.spectrumBars = SPECTRUM_BAR_OPTIONS.includes(selected) ? selected : DEFAULTS.spectrumBars;
      saveSettings();
    });
    $("glow-fx").addEventListener("change", () => {
      state.settings.glow = $("glow-fx").value;
      saveSettings();
    });
    $("sakuga-fx").addEventListener("change", () => {
      state.settings.sakugaFx = $("sakuga-fx").checked;
      saveSettings();
    });

    $("reduce-motion").addEventListener("change", () => {
      state.settings.reduceMotion = $("reduce-motion").checked;
      applyMotionPreference();
      saveSettings();
    });
    $("settings-reset").addEventListener("click", () => {
      state.settings = { ...DEFAULTS };
      syncSettingsUI();
      applyMotionPreference();
      saveSettings();
      resize();
      showToast("Visualizer settings restored to defaults.");
    });

    document.querySelectorAll("[data-mode]").forEach((button) => {
      button.addEventListener("click", () => {
        state.mode = button.dataset.mode;
        document.documentElement.dataset.visualMode = state.mode;
        document.querySelectorAll("[data-mode]").forEach((other) => other.classList.toggle("active", other === button));
        if (animeEngine?.createTimeline && !state.settings.reduceMotion) {
          const timeline = animeEngine.createTimeline({ defaults: { duration: 460, ease: "out(3)" } });
          timeline.add(button, { scale: [0.94, 1.055, 1] }, 0)
            .add(".stage-label-left", { opacity: [0.58, 1], x: [-6, 0] }, 55)
            .add(".stage-label-right", { opacity: [0.68, 1], x: [6, 0] }, 85);
        } else if (animeEngine?.animate && !state.settings.reduceMotion) {
          animeEngine.animate(button, { scale: [0.94, 1.055, 1], duration: 460, ease: "out(3)" });
        }
      });
    });

    $("preview").addEventListener("click", () => {
      if (state.connected) return;
      state.preview = !state.preview;
      state.previewStart = performance.now();
      $("preview").textContent = state.preview ? "EXIT PREVIEW" : "PREVIEW";
      setStatus("idle", state.preview ? "Synthetic animation only; no audio source is being read." : "Preview stopped.");
      if (state.preview) $("source-label").textContent = "SIGNAL PREVIEW";
      else resetAnalysisState();
    });

    $("stop").addEventListener("click", async () => {
      youtubeWebRtcReceiver?.stop("Sharing stopped from the visualizer website.");
      await closeWebsiteSource();
      state.remoteSource = "";
      state.remoteTitle = "";
      state.remoteArtist = "";
      state.connected = false;
      state.preview = false;
      resetAnalysisState();
      $("preview").textContent = "PREVIEW";
      setStatus("stopped", "Capture stopped. No audio is being processed.");
    });

    $("fullscreen").addEventListener("click", async () => {
      try {
        if (!document.fullscreenElement) await document.documentElement.requestFullscreen();
        else await document.exitFullscreen();
      } catch (_error) { showToast("Fullscreen is not available in this window."); }
    });
  }

  function syncSettingsUI() {
    for (const [key, control] of Object.entries(controls)) {
      control.input.value = String(state.settings[key]);
      control.output.value = control.fmt(state.settings[key]);
    }
    $("quality").value = state.settings.quality;
    $("spectrum-bars").value = String(state.settings.spectrumBars);
    $("glow-fx").value = state.settings.glow;
    $("sakuga-fx").checked = state.settings.sakugaFx;
    $("reduce-motion").checked = state.settings.reduceMotion;
    applyMotionPreference();
  }

  function applyMotionPreference() {
    document.documentElement.classList.toggle("reduce-ui-motion", state.settings.reduceMotion);
    const sakuga = globalThis.SakugaFX;
    if (sakuga) {
      // Sakuga controls are interface motion; audio-reactive Canvas effects are separate.
      sakuga.paused = state.settings.reduceMotion;
      if (!state.sakugaThemeApplied && sakuga.tune) {
        sakuga.tune.accent = "#ff78b8";
        sakuga.applyTune?.();
        state.sakugaThemeApplied = true;
      }
    }
    // Anime.js only owns interface choreography; pausing it never pauses the
    // requestAnimationFrame audio renderer or any canvas-driven music effects.
    if (state.settings.reduceMotion) animeEngine?.engine?.pause?.();
    else {
      animeEngine?.engine?.resume?.();
      // A session may have started with Reduce Motion enabled, in which case
      // the optional animation module was never requested at page startup.
      if (!animeEngine) void loadAnimeEngine();
    }
  }

  async function playEntranceSequence() {
    if (state.settings.reduceMotion) return;
    const engine = await loadAnimeEngine();
    if (engine?.createTimeline && engine?.stagger) {
      const spectrumMode = state.mode === "spectrum";
      engine.createTimeline({ defaults: { duration: 600, ease: "out(3)" } })
        .add(".brand", { opacity: [0, 1], y: [16, 0], scale: [0.96, 1] }, 0)
        .add(".top-actions", { opacity: [0, 1], y: [12, 0] }, 90)
        .add(".stage-label", { opacity: [0, 1], y: [9, 0], delay: engine.stagger(84) }, 160)
        .add(".stage-message", { opacity: [0, spectrumMode ? 0 : 1], y: [8, 0] }, 245)
        .add(".website-inputs .source-button", { opacity: [0, 1], y: [10, 0], delay: engine.stagger(70) }, 435)
        .add(".controlbar", { opacity: [0, 1], y: [14, 0] }, 520);
      return;
    }

    // If the CDN is unavailable, retain a native browser animation fallback.
    if (!Element.prototype.animate) return;
    const selectors = [".brand", ".top-actions", ".stage-label-left", ".stage-label-right", ".stage-message", ".website-inputs", ".controlbar"];
    let order = 0;
    for (const selector of selectors) {
      for (const element of document.querySelectorAll(selector)) {
        element.animate(
          [{ opacity: 0, translate: "0 10px" }, { opacity: 1, translate: "0 0" }],
          { duration: 620, delay: order * 48, easing: "cubic-bezier(.16, 1, .3, 1)", fill: "both" }
        );
        order += 1;
      }
    }
  }

  function init() {
    syncSettingsUI();
    bindControls();
    resize();
    window.addEventListener("resize", resize, { passive: true });
    window.addEventListener("beforeunload", () => {
      youtubeWebRtcReceiver?.destroy();
      void closeWebsiteSource();
    });

    setupWebsiteInputs();
    document.documentElement.dataset.visualMode = state.mode;
    setStatus("idle", "Choose an audio source to begin.");
    void playEntranceSequence();
    requestAnimationFrame(render);
  }

  init();
