/* SPDX-License-Identifier: GPL-3.0-only */
/* Runs only after an explicit toolbar click on an approved YouTube tab. */

(() => {
  "use strict";

  const APPROVED_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "music.youtube.com",
    "m.youtube.com"
  ]);

  if (!APPROVED_HOSTS.has(window.location.hostname)) return;

  const GLOBAL_KEY = "__1812_LOCAL_CAPTURE__";
  const previousCapture = globalThis[GLOBAL_KEY];
  if (previousCapture && typeof previousCapture.stop === "function") {
    previousCapture.stop("Replaced by a new 1812 capture session.");
  }

  const FRAME_SIZE = 2048;
  const FRAME_RATE_LIMIT = 1000 / 24;
  const SPECTRUM_BANDS = 96;
  const WAVEFORM_POINTS = 64;

  let port;
  let mediaElement;
  let capturedStream;
  let audioStream;
  let audioContext;
  let sourceNode;
  let workletNode;
  let silentGain;
  let stopped = false;
  let lastFrameTime = 0;
  let playerMonitor = 0;
  let resumeGestureHandler = null;
  let lastBeatTime = 0;
  let averageFlux = 0;
  let previousBands = new Float32Array(SPECTRUM_BANDS);

  function sendState(state, message) {
    try {
      port?.postMessage({ type: "CAPTURE_STATE", state, message });
    } catch (_error) {
      // The extension context may have been closed.
    }
  }

  function findYouTubePlayer() {
    return document.querySelector("#movie_player video.html5-main-video")
      || document.querySelector("video.html5-main-video")
      || document.querySelector("video");
  }

  function waitForPlayer(timeoutMs = 10000) {
    return new Promise((resolve) => {
      const immediate = findYouTubePlayer();
      if (immediate) {
        resolve(immediate);
        return;
      }

      const startedAt = Date.now();
      const observer = new MutationObserver(() => {
        const player = findYouTubePlayer();
        if (player) finish(player);
        else if (Date.now() - startedAt >= timeoutMs) finish(null);
      });
      const timeout = window.setTimeout(() => finish(findYouTubePlayer()), timeoutMs);

      function finish(player) {
        observer.disconnect();
        window.clearTimeout(timeout);
        resolve(player);
      }

      observer.observe(document.documentElement, { childList: true, subtree: true });
    });
  }

  function toByteLevel(magnitude) {
    const decibels = 20 * Math.log10(Math.max(1e-7, magnitude));
    return Math.max(0, Math.min(255, Math.round(((decibels + 90) / 84) * 255)));
  }

  function calculateSpectrum(samples, sampleRate) {
    const size = samples.length;
    const real = new Float32Array(size);
    const imaginary = new Float32Array(size);

    // Hann window reduces spectral leakage before the in-place radix-2 FFT.
    for (let index = 0; index < size; index += 1) {
      const window = 0.5 - 0.5 * Math.cos((2 * Math.PI * index) / (size - 1));
      real[index] = samples[index] * window;
    }

    // Bit-reversal permutation.
    let reversed = 0;
    for (let index = 1; index < size; index += 1) {
      let bit = size >> 1;
      while (reversed & bit) {
        reversed ^= bit;
        bit >>= 1;
      }
      reversed ^= bit;
      if (index < reversed) {
        const realValue = real[index];
        real[index] = real[reversed];
        real[reversed] = realValue;
      }
    }

    // Cooley–Tukey radix-2 FFT.
    for (let blockSize = 2; blockSize <= size; blockSize <<= 1) {
      const halfSize = blockSize >> 1;
      const angle = (-2 * Math.PI) / blockSize;
      const stepReal = Math.cos(angle);
      const stepImaginary = Math.sin(angle);

      for (let blockStart = 0; blockStart < size; blockStart += blockSize) {
        let twiddleReal = 1;
        let twiddleImaginary = 0;

        for (let offset = 0; offset < halfSize; offset += 1) {
          const evenIndex = blockStart + offset;
          const oddIndex = evenIndex + halfSize;
          const oddReal = real[oddIndex] * twiddleReal - imaginary[oddIndex] * twiddleImaginary;
          const oddImaginary = real[oddIndex] * twiddleImaginary + imaginary[oddIndex] * twiddleReal;
          const evenReal = real[evenIndex];
          const evenImaginary = imaginary[evenIndex];

          real[evenIndex] = evenReal + oddReal;
          imaginary[evenIndex] = evenImaginary + oddImaginary;
          real[oddIndex] = evenReal - oddReal;
          imaginary[oddIndex] = evenImaginary - oddImaginary;

          const nextTwiddleReal = twiddleReal * stepReal - twiddleImaginary * stepImaginary;
          twiddleImaginary = twiddleReal * stepImaginary + twiddleImaginary * stepReal;
          twiddleReal = nextTwiddleReal;
        }
      }
    }

    const half = size >> 1;
    const magnitudes = new Float32Array(half);
    const scale = 4 / size;
    for (let index = 1; index < half; index += 1) {
      magnitudes[index] = Math.hypot(real[index], imaginary[index]) * scale;
    }

    const bands = new Array(SPECTRUM_BANDS);
    const minHz = 28;
    const maxHz = Math.min(16000, sampleRate / 2);
    const ratio = maxHz / minHz;
    const hzPerBin = sampleRate / size;

    for (let band = 0; band < SPECTRUM_BANDS; band += 1) {
      const lowHz = minHz * Math.pow(ratio, band / SPECTRUM_BANDS);
      const highHz = minHz * Math.pow(ratio, (band + 1) / SPECTRUM_BANDS);
      const start = Math.max(1, Math.floor(lowHz / hzPerBin));
      const end = Math.min(half, Math.max(start + 1, Math.ceil(highHz / hzPerBin)));
      let peak = 0;

      for (let bin = start; bin < end; bin += 1) {
        peak = Math.max(peak, magnitudes[bin]);
      }

      bands[band] = toByteLevel(peak);
    }

    function bandAverage(lowHz, highHz) {
      const start = Math.max(1, Math.floor(lowHz / hzPerBin));
      const end = Math.min(half, Math.max(start + 1, Math.ceil(highHz / hzPerBin)));
      let total = 0;
      let count = 0;
      for (let bin = start; bin < end; bin += 1) {
        total += toByteLevel(magnitudes[bin]) / 255;
        count += 1;
      }
      return total / Math.max(1, count);
    }

    return {
      bands,
      bass: bandAverage(35, 180),
      mid: bandAverage(180, 2500),
      treble: bandAverage(2500, 11000)
    };
  }

  function calculateRms(samples) {
    let sum = 0;
    for (let index = 0; index < samples.length; index += 1) {
      sum += samples[index] * samples[index];
    }
    return Math.min(1, Math.sqrt(sum / samples.length));
  }

  function buildWaveform(samples) {
    const waveform = new Array(WAVEFORM_POINTS);
    for (let point = 0; point < WAVEFORM_POINTS; point += 1) {
      const index = Math.round(point * (samples.length - 1) / (WAVEFORM_POINTS - 1));
      waveform[point] = Math.max(0, Math.min(255, Math.round(128 + samples[index] * 127)));
    }
    return waveform;
  }

  function processPcm(samples) {
    if (stopped || !port) return;
    const now = performance.now();
    if (now - lastFrameTime < FRAME_RATE_LIMIT) return;
    lastFrameTime = now;

    const analysis = calculateSpectrum(samples, audioContext.sampleRate);
    let flux = 0;

    for (let index = 0; index < SPECTRUM_BANDS; index += 1) {
      const current = analysis.bands[index] / 255;
      flux += Math.max(0, current - previousBands[index]);
      previousBands[index] = current;
    }
    flux /= SPECTRUM_BANDS;

    averageFlux = averageFlux * 0.92 + flux * 0.08;
    const beat = flux > Math.max(0.018, averageFlux * 1.65)
      && now - lastBeatTime > 190;
    if (beat) lastBeatTime = now;

    try {
      port.postMessage({
        type: "AUDIO_FRAME",
        data: {
          spectrum: analysis.bands,
          waveform: buildWaveform(samples),
          bass: Number(analysis.bass.toFixed(4)),
          mid: Number(analysis.mid.toFixed(4)),
          treble: Number(analysis.treble.toFixed(4)),
          rms: Number(calculateRms(samples).toFixed(4)),
          beat
        }
      });
    } catch (_error) {
      stop("Could not deliver local analysis data.");
    }
  }

  function stop(reason = "Capture stopped.", announce = true) {
    if (stopped) return;
    stopped = true;

    if (playerMonitor) window.clearInterval(playerMonitor);
    if (resumeGestureHandler) {
      document.removeEventListener("pointerdown", resumeGestureHandler, true);
      document.removeEventListener("keydown", resumeGestureHandler, true);
      resumeGestureHandler = null;
    }

    if (workletNode) {
      try {
        workletNode.port.postMessage({ type: "STOP" });
        workletNode.port.close();
        workletNode.disconnect();
      } catch (_error) {
        // The audio graph may already be disconnected.
      }
    }
    if (sourceNode) {
      try { sourceNode.disconnect(); } catch (_error) { /* Already disconnected. */ }
    }
    if (silentGain) {
      try { silentGain.disconnect(); } catch (_error) { /* Already disconnected. */ }
    }
    if (audioContext && audioContext.state !== "closed") {
      audioContext.close().catch(() => {});
    }

    if (capturedStream) {
      for (const track of capturedStream.getTracks()) track.stop();
    }
    if (audioStream) {
      for (const track of audioStream.getTracks()) track.stop();
    }

    if (announce) sendState("stopped", reason);
    try { port?.disconnect(); } catch (_error) { /* Already disconnected. */ }
    if (globalThis[GLOBAL_KEY]) delete globalThis[GLOBAL_KEY];
  }

  let captureStarted = false;

  function beginCapture() {
    if (captureStarted || stopped) return;
    captureStarted = true;
    runCapture().catch(() => {
      sendState("error", "Unexpected capture error. Reload YouTube and try again.");
      stop("Unexpected capture error.", false);
    });
  }

  function initializeBridge() {
    port = browser.runtime.connect({ name: "capture" });
    port.onMessage.addListener((message) => {
      if (message && message.type === "START_CAPTURE") beginCapture();
      if (message && message.type === "STOP_CAPTURE") stop("Capture stopped from the visualizer.");
    });
    port.onDisconnect.addListener(() => stop("Capture bridge disconnected.", false));

    globalThis[GLOBAL_KEY] = { stop };
    sendState("connecting", "Waiting for the local visualizer to connect…");
  }

  async function runCapture() {
    sendState("connecting", "Looking for the active YouTube player…");
    mediaElement = await waitForPlayer();
    if (stopped) return;

    if (!mediaElement) {
      sendState("error", "No YouTube video player was found. Open a video and try again.");
      stop("No YouTube player found.", false);
      return;
    }

    if (typeof mediaElement.captureStream !== "function") {
      sendState("error", "HTMLMediaElement.captureStream() is unavailable. Use Firefox 149 or newer.");
      stop("captureStream() is unavailable.", false);
      return;
    }

    try {
      capturedStream = mediaElement.captureStream();
      const audioTracks = capturedStream.getAudioTracks();

      // Discard captured video immediately. The original YouTube playback is untouched.
      for (const track of capturedStream.getVideoTracks()) track.stop();

      if (audioTracks.length === 0) {
        sendState("error", "YouTube did not expose an audio track. Start playback, then click 1812 again.");
        stop("No audio track was exposed.", false);
        return;
      }

      audioStream = new MediaStream(audioTracks);
      const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
      if (!AudioContextConstructor || typeof AudioWorkletNode !== "function") {
        sendState("error", "AudioWorklet is unavailable in this Firefox context.");
        stop("AudioWorklet unavailable.", false);
        return;
      }

      audioContext = new AudioContextConstructor({ latencyHint: "interactive" });
      if (!audioContext.audioWorklet) {
        sendState("error", "AudioWorklet is unavailable in this Firefox context.");
        stop("AudioWorklet unavailable.", false);
        return;
      }
      await audioContext.audioWorklet.addModule(browser.runtime.getURL("capture/analyzer-worklet.js"), { credentials: "omit" });
      if (stopped) return;

      sourceNode = audioContext.createMediaStreamSource(audioStream);
      workletNode = new AudioWorkletNode(audioContext, "1812-audio-tap", {
        numberOfInputs: 1,
        numberOfOutputs: 1,
        outputChannelCount: [1],
        channelCount: 2,
        channelCountMode: "max",
        processorOptions: { frameSize: FRAME_SIZE }
      });

      // The worklet's output is zeroed. A silent gain keeps the audio graph active
      // without replaying the captured audio to the speakers.
      silentGain = audioContext.createGain();
      silentGain.gain.value = 0;

      workletNode.port.onmessage = (event) => {
        if (event.data && event.data.type === "PCM_FRAME" && event.data.samples instanceof Float32Array) {
          processPcm(event.data.samples);
        }
      };

      sourceNode.connect(workletNode);
      workletNode.connect(silentGain);
      silentGain.connect(audioContext.destination);

      await audioContext.resume();
      if (stopped) return;
      if (audioContext.state === "running") {
        sendState("connected", "Connected to YouTube. Only local audio features are sent to 1812.");
      } else {
        // Some Firefox autoplay policies require a trusted gesture in the source tab.
        // Keep the local graph ready and resume only after the user interacts with YouTube.
        sendState("connecting", "The local analyzer is ready. Click or press a key on the YouTube page once to resume it.");
        resumeGestureHandler = async (event) => {
          if (!event.isTrusted || stopped || !audioContext) return;
          try {
            await audioContext.resume();
            if (audioContext.state === "running") {
              document.removeEventListener("pointerdown", resumeGestureHandler, true);
              document.removeEventListener("keydown", resumeGestureHandler, true);
              resumeGestureHandler = null;
              sendState("connected", "Connected to YouTube. Only local audio features are sent to 1812.");
            }
          } catch (_error) {
            // Wait for another trusted gesture; never fall back to microphone or screen capture.
          }
        };
        document.addEventListener("pointerdown", resumeGestureHandler, true);
        document.addEventListener("keydown", resumeGestureHandler, true);
      }

      // Do not silently attach to a different player after YouTube navigation.
      playerMonitor = window.setInterval(() => {
        const currentPlayer = findYouTubePlayer();
        if (currentPlayer !== mediaElement) {
          window.clearInterval(playerMonitor);
          stop("YouTube replaced its player. Click 1812 again to reconnect.");
        }
      }, 1500);

      const primaryTrack = audioTracks[0];
      primaryTrack.addEventListener("ended", () => stop("YouTube audio track ended."), { once: true });
    } catch (_error) {
      sendState("error", "Audio capture could not start. Try playing the YouTube video and reconnect.");
      stop("Audio capture failed.", false);
    }
  }


  initializeBridge();
})();
