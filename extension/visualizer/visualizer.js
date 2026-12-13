/* SPDX-License-Identifier: GPL-3.0-only */

(() => {
  "use strict";

  const canvas = document.getElementById("visualizer");
  const context = canvas.getContext("2d", { alpha: false });
  const statusPill = document.getElementById("status-pill");
  const eyebrow = document.getElementById("eyebrow");
  const subline = document.getElementById("subline");
  const sourceLabel = document.getElementById("source-label");
  const sourceDetail = document.getElementById("source-detail");
  const stopButton = document.getElementById("stop-button");
  const previewButton = document.getElementById("preview-button");
  const readoutElements = {
    bass: { value: document.getElementById("bass-value"), meter: document.getElementById("bass-meter") },
    mid: { value: document.getElementById("mid-value"), meter: document.getElementById("mid-meter") },
    treble: { value: document.getElementById("treble-value"), meter: document.getElementById("treble-meter") }
  };

  const SPECTRUM_SIZE = 96;
  const WAVEFORM_SIZE = 64;
  const spectrum = new Array(SPECTRUM_SIZE).fill(0);
  const waveform = new Array(WAVEFORM_SIZE).fill(128);
  const stars = Array.from({ length: 105 }, () => ({
    x: Math.random(),
    y: Math.random(),
    radius: 0.4 + Math.random() * 1.25,
    phase: Math.random() * Math.PI * 2,
    speed: 0.4 + Math.random() * 1.2
  }));

  let width = 0;
  let height = 0;
  let pixelRatio = 1;
  let bass = 0;
  let mid = 0;
  let treble = 0;
  let rms = 0;
  let beatPulse = 0;
  let connected = false;
  let previewEnabled = false;
  let previewStartedAt = 0;
  let lastFrameAt = 0;
  let visualizerPort;
  let captureState = "idle";
  let lastStateMessage = "Open YouTube, play a track, then click the 1812 toolbar button.";

  function setStatus(state, message) {
    captureState = state;
    lastStateMessage = message || "";
    statusPill.dataset.state = state;

    const labels = {
      idle: "WAITING FOR YOUTUBE",
      connecting: "CONNECTING",
      connected: "YOUTUBE CONNECTED",
      stopping: "STOPPING",
      stopped: "CAPTURE STOPPED",
      error: "CAPTURE ERROR",
      unsupported: "YOUTUBE ONLY"
    };

    statusPill.textContent = labels[state] || "LOCAL VISUALIZER";
    sourceLabel.textContent = previewEnabled && state !== "connected"
      ? "LOCAL PREVIEW"
      : state === "connected" ? "YOUTUBE AUDIO" : "NO SOURCE";
    sourceDetail.textContent = previewEnabled && state !== "connected"
      ? "Generated motion · no audio capture"
      : message || "Waiting for a local YouTube connection";

    if (state === "connected") {
      eyebrow.textContent = "SIGNAL RECEIVED / LOCAL ANALYSIS";
      subline.textContent = "Audio features are being processed on this device.";
    } else if (state === "error" || state === "unsupported") {
      eyebrow.textContent = state === "unsupported" ? "SOURCE NOT SUPPORTED" : "AUDIO INPUT UNAVAILABLE";
      subline.textContent = message;
    } else if (state === "connecting") {
      eyebrow.textContent = "ESTABLISHING LOCAL AUDIO";
      subline.textContent = message;
    } else if (previewEnabled) {
      eyebrow.textContent = "LOCAL VISUAL PREVIEW";
      subline.textContent = "Synthetic motion only — no audio source is being read.";
    } else {
      eyebrow.textContent = "AUDIO VISUAL SYSTEM";
      subline.textContent = message || "Open YouTube, play a track, then click the 1812 toolbar button.";
    }
  }

  function resize() {
    const rect = canvas.getBoundingClientRect();
    width = Math.max(1, rect.width);
    height = Math.max(1, rect.height);
    pixelRatio = Math.min(window.devicePixelRatio || 1, 1.75);
    canvas.width = Math.round(width * pixelRatio);
    canvas.height = Math.round(height * pixelRatio);
    context.setTransform(pixelRatio, 0, 0, pixelRatio, 0, 0);
  }

  function updateReadouts() {
    for (const [key, value] of [["bass", bass], ["mid", mid], ["treble", treble]]) {
      readoutElements[key].value.textContent = `${Math.round(value * 100)}%`;
      readoutElements[key].meter.style.width = `${Math.max(0, Math.min(100, value * 100))}%`;
    }
  }

  function drawBackground(time) {
    const background = context.createLinearGradient(0, 0, width, height);
    background.addColorStop(0, "#080b16");
    background.addColorStop(0.52, "#0b0b1a");
    background.addColorStop(1, "#080912");
    context.fillStyle = background;
    context.fillRect(0, 0, width, height);

    const glow = context.createRadialGradient(width * 0.5, height * 0.47, 12, width * 0.5, height * 0.47, Math.min(width, height) * 0.48);
    glow.addColorStop(0, `rgba(91, 67, 155, ${0.11 + rms * 0.08})`);
    glow.addColorStop(0.48, "rgba(42, 105, 127, 0.055)");
    glow.addColorStop(1, "rgba(8, 9, 18, 0)");
    context.fillStyle = glow;
    context.fillRect(0, 0, width, height);

    for (const star of stars) {
      const twinkle = 0.24 + (Math.sin(time * 0.0005 * star.speed + star.phase) + 1) * 0.20;
      context.globalAlpha = twinkle + treble * 0.18;
      context.fillStyle = star.phase > 3.3 ? "#8cefe3" : "#c8baff";
      context.beginPath();
      context.arc(star.x * width, star.y * height, star.radius, 0, Math.PI * 2);
      context.fill();
    }
    context.globalAlpha = 1;
  }

  function drawSpectrumRing(cx, cy, time, scale) {
    const count = 80;
    const baseRadius = scale * 20.8;

    for (let index = 0; index < count; index += 1) {
      const angle = (index / count) * Math.PI * 2 - Math.PI / 2;
      const band = spectrum[Math.floor(index / count * SPECTRUM_SIZE)] / 255;
      const idleWave = 0.12 + (Math.sin(time * 0.0015 + index * 0.22) + 1) * 0.035;
      const strength = Math.max(band, previewEnabled ? idleWave : idleWave * 0.5);
      const length = 5 + strength * (19 + bass * 30) + (beatPulse * 8);
      const inner = baseRadius + 8;
      const outer = inner + length;
      const x1 = cx + Math.cos(angle) * inner;
      const y1 = cy + Math.sin(angle) * inner;
      const x2 = cx + Math.cos(angle) * outer;
      const y2 = cy + Math.sin(angle) * outer;
      const hue = 166 + (index / count) * 105;

      context.beginPath();
      context.moveTo(x1, y1);
      context.lineTo(x2, y2);
      context.lineWidth = 1.4 + strength * 1.7;
      context.lineCap = "round";
      context.strokeStyle = `hsla(${hue}, 92%, ${66 + strength * 10}%, ${0.42 + strength * 0.48})`;
      context.shadowColor = `hsla(${hue}, 95%, 68%, 0.55)`;
      context.shadowBlur = strength > 0.25 ? 9 : 3;
      context.stroke();
    }
    context.shadowBlur = 0;
  }

  function heartPoint(angle, scale, cx, cy, pulse) {
    const sine = Math.sin(angle);
    const cosine = Math.cos(angle);
    const x = 16 * sine * sine * sine;
    const y = -(13 * cosine - 5 * Math.cos(2 * angle) - 2 * Math.cos(3 * angle) - Math.cos(4 * angle));
    return {
      x: cx + x * scale * pulse,
      y: cy + y * scale * pulse
    };
  }

  function drawHeart(cx, cy, scale, pulse) {
    const samples = 260;
    const gradient = context.createLinearGradient(cx - scale * 18, cy - scale * 15, cx + scale * 18, cy + scale * 16);
    gradient.addColorStop(0, "#75f1e2");
    gradient.addColorStop(0.52, "#a78bfa");
    gradient.addColorStop(1, "#f08bc7");

    context.beginPath();
    for (let index = 0; index <= samples; index += 1) {
      const point = heartPoint((index / samples) * Math.PI * 2, scale, cx, cy, pulse);
      if (index === 0) context.moveTo(point.x, point.y);
      else context.lineTo(point.x, point.y);
    }
    context.closePath();

    const fill = context.createRadialGradient(cx, cy - scale * 3, scale * 2, cx, cy, scale * 19);
    fill.addColorStop(0, `rgba(135, 106, 210, ${0.085 + bass * 0.07})`);
    fill.addColorStop(1, "rgba(55, 42, 97, 0.015)");
    context.fillStyle = fill;
    context.fill();

    context.lineWidth = 2.2 + bass * 1.4;
    context.strokeStyle = gradient;
    context.shadowColor = "rgba(123, 204, 245, 0.76)";
    context.shadowBlur = 18 + bass * 22 + beatPulse * 18;
    context.stroke();
    context.shadowBlur = 0;

    // A small pulse trace crosses the heart, driven by the captured time-domain samples.
    context.beginPath();
    const traceWidth = scale * 21;
    for (let index = 0; index < waveform.length; index += 1) {
      const x = cx - traceWidth / 2 + (index / (waveform.length - 1)) * traceWidth;
      const sample = (waveform[index] - 128) / 128;
      const y = cy + sample * (scale * 2.45) * (0.22 + rms * 1.8);
      if (index === 0) context.moveTo(x, y);
      else context.lineTo(x, y);
    }
    context.lineWidth = 1.25;
    context.strokeStyle = "rgba(229, 250, 255, 0.84)";
    context.shadowColor = "rgba(115, 242, 226, 0.9)";
    context.shadowBlur = 12;
    context.stroke();
    context.shadowBlur = 0;

    // Tiny center spark.
    const sparkRadius = 2.2 + rms * 2.8 + beatPulse * 2;
    context.beginPath();
    context.arc(cx, cy, sparkRadius, 0, Math.PI * 2);
    context.fillStyle = "#d8fff8";
    context.shadowColor = "#73f2e2";
    context.shadowBlur = 18;
    context.fill();
    context.shadowBlur = 0;
  }

  function drawBottomBars() {
    const count = 56;
    const totalWidth = Math.min(680, width - 72);
    const gap = 4;
    const barWidth = Math.max(2, (totalWidth - gap * (count - 1)) / count);
    const startX = (width - totalWidth) / 2;
    const baseY = height * 0.84;
    const availableHeight = Math.min(54, height * 0.09);

    for (let index = 0; index < count; index += 1) {
      const bandIndex = Math.floor(index / count * SPECTRUM_SIZE);
      const level = spectrum[bandIndex] / 255;
      const idle = previewEnabled ? (Math.sin(performance.now() * 0.002 + index * 0.38) + 1) * 0.07 : 0.025;
      const barHeight = 3 + Math.max(level, idle) * availableHeight;
      const hue = 166 + (index / count) * 105;
      const x = startX + index * (barWidth + gap);
      const gradient = context.createLinearGradient(x, baseY - barHeight, x, baseY);
      gradient.addColorStop(0, `hsla(${hue}, 93%, 76%, 0.94)`);
      gradient.addColorStop(1, `hsla(${hue}, 83%, 51%, 0.16)`);
      context.fillStyle = gradient;
      context.fillRect(x, baseY - barHeight, barWidth, barHeight);
    }
  }

  function updatePreview(time) {
    if (!previewEnabled) return;
    const elapsed = (time - previewStartedAt) / 1000;
    for (let index = 0; index < SPECTRUM_SIZE; index += 1) {
      const bassWave = Math.sin(elapsed * 2.1 + index * 0.1);
      const highWave = Math.sin(elapsed * 5.8 + index * 0.29);
      spectrum[index] = Math.max(0, Math.min(255, Math.round(35 + (bassWave + 1) * 26 + (highWave + 1) * 20)));
    }
    for (let index = 0; index < WAVEFORM_SIZE; index += 1) {
      waveform[index] = Math.round(128 + Math.sin(elapsed * 4.5 + index * 0.31) * 34 + Math.sin(elapsed * 8 + index * 0.13) * 12);
    }
    bass = 0.25 + (Math.sin(elapsed * 2.1) + 1) * 0.12;
    mid = 0.2 + (Math.sin(elapsed * 1.4 + 0.7) + 1) * 0.13;
    treble = 0.18 + (Math.sin(elapsed * 4.7) + 1) * 0.16;
    rms = 0.1 + (Math.sin(elapsed * 2.1) + 1) * 0.045;
    if (Math.sin(elapsed * 2.1) > 0.985) beatPulse = 1;
  }

  function draw(time) {
    if (time - lastFrameAt > 1000 / 25) {
      lastFrameAt = time;
      updatePreview(time);
      beatPulse *= 0.91;
      drawBackground(time);

      const cx = width * 0.5;
      const cy = height * 0.49;
      const scale = Math.max(5.5, Math.min(width * 0.0105, height * 0.012));
      const pulse = 1 + bass * 0.055 + beatPulse * 0.042;

      drawSpectrumRing(cx, cy, time, scale);
      drawHeart(cx, cy, scale, pulse);
      drawBottomBars();
      updateReadouts();
    }
    requestAnimationFrame(draw);
  }

  function handleMessage(message) {
    if (!message || typeof message !== "object") return;

    if (message.type === "CAPTURE_STATE") {
      setStatus(message.state, message.message);
      if (message.state === "connected") {
        connected = true;
        previewEnabled = false;
        previewButton.textContent = "Preview";
      }
      if (message.state === "stopped" || message.state === "error" || message.state === "unsupported") {
        connected = false;
        bass = 0;
        mid = 0;
        treble = 0;
        rms = 0;
        spectrum.fill(0);
        waveform.fill(128);
      }
      return;
    }

    if (message.type === "AUDIO_FRAME" && message.data) {
      const data = message.data;
      if (Array.isArray(data.spectrum) && data.spectrum.length === SPECTRUM_SIZE) {
        for (let index = 0; index < SPECTRUM_SIZE; index += 1) spectrum[index] = data.spectrum[index];
      }
      if (Array.isArray(data.waveform) && data.waveform.length === WAVEFORM_SIZE) {
        for (let index = 0; index < WAVEFORM_SIZE; index += 1) waveform[index] = data.waveform[index];
      }
      bass = data.bass;
      mid = data.mid;
      treble = data.treble;
      rms = data.rms;
      if (data.beat) beatPulse = 1;
    }
  }

  stopButton.addEventListener("click", () => {
    previewEnabled = false;
    previewButton.textContent = "Preview";
    if (visualizerPort) {
      visualizerPort.postMessage({ type: "STOP_CAPTURE" });
      setStatus("stopping", "Stopping the local audio graph…");
    } else {
      setStatus("stopped", "No active capture session.");
    }
  });

  previewButton.addEventListener("click", () => {
    previewEnabled = !previewEnabled;
    if (previewEnabled && captureState === "connected" && visualizerPort) {
      visualizerPort.postMessage({ type: "STOP_CAPTURE" });
    }
    previewStartedAt = performance.now();
    previewButton.textContent = previewEnabled ? "Exit preview" : "Preview";
    if (previewEnabled) {
      connected = false;
      setStatus("idle", "Synthetic motion only — no audio source is being read.");
      sourceLabel.textContent = "LOCAL PREVIEW";
      sourceDetail.textContent = "Generated motion · no audio capture";
    } else if (captureState === "connected") {
      setStatus("connected", lastStateMessage);
    } else {
      setStatus(captureState, lastStateMessage);
    }
  });

  window.addEventListener("resize", resize, { passive: true });
  window.addEventListener("beforeunload", () => {
    try { visualizerPort?.disconnect(); } catch (_error) { /* Ignore during unload. */ }
  });

  if (typeof browser !== "undefined" && browser.runtime) {
    visualizerPort = browser.runtime.connect({ name: "visualizer" });
    visualizerPort.onMessage.addListener(handleMessage);
    visualizerPort.onDisconnect.addListener(() => {
      connected = false;
      setStatus("stopped", "The extension connection closed. Reopen 1812 from YouTube.");
    });
  } else {
    setStatus("unsupported", "Open this page through the 1812 Firefox extension.");
  }

  const query = new URLSearchParams(window.location.search);
  if (query.get("source") === "unsupported") {
    setStatus("unsupported", "Open a YouTube tab first, then click the 1812 toolbar button.");
  }

  resize();
  requestAnimationFrame(draw);
})();
