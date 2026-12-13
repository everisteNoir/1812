/* SPDX-License-Identifier: GPL-3.0-only */
/* 1812 background broker. No network APIs and no persistent storage. */

"use strict";

const visualizerPorts = new Set();
let capturePort = null;
let viewerWasClosed = false;
let viewerOpenTimeout = 0;
let lastState = {
  type: "CAPTURE_STATE",
  state: "idle",
  message: "Open a YouTube tab, start playback, then click the 1812 toolbar button."
};

const YOUTUBE_HOSTS = new Set([
  "youtube.com",
  "www.youtube.com",
  "music.youtube.com",
  "m.youtube.com"
]);

function isYouTubeUrl(rawUrl) {
  if (typeof rawUrl !== "string") return false;

  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === "https:" && YOUTUBE_HOSTS.has(parsed.hostname);
  } catch (_error) {
    return false;
  }
}

function sendToVisualizers(message) {
  for (const port of [...visualizerPorts]) {
    try {
      port.postMessage(message);
    } catch (_error) {
      visualizerPorts.delete(port);
    }
  }
}

function setState(state, message) {
  lastState = {
    type: "CAPTURE_STATE",
    state,
    message: message || ""
  };
  sendToVisualizers(lastState);
}

function stopCapture(reason) {
  if (!capturePort) {
    setState("stopped", reason || "Capture is stopped.");
    return;
  }

  try {
    capturePort.postMessage({ type: "STOP_CAPTURE" });
  } catch (_error) {
    // The capture tab may already have closed.
  }

  if (reason) setState("stopping", reason);
}

function validFrame(message) {
  if (!message || message.type !== "AUDIO_FRAME" || !message.data) return false;

  const { spectrum, waveform, bass, mid, treble, rms, beat } = message.data;
  return Array.isArray(spectrum)
    && spectrum.length <= 128
    && Array.isArray(waveform)
    && waveform.length <= 96
    && [bass, mid, treble, rms].every((value) => Number.isFinite(value) && value >= 0 && value <= 1)
    && typeof beat === "boolean"
    && spectrum.every((value) => Number.isInteger(value) && value >= 0 && value <= 255)
    && waveform.every((value) => Number.isInteger(value) && value >= 0 && value <= 255);
}

browser.runtime.onConnect.addListener((port) => {
  if (port.name === "visualizer") {
    visualizerPorts.add(port);
    viewerWasClosed = false;
    if (viewerOpenTimeout) clearTimeout(viewerOpenTimeout);
    port.postMessage(lastState);

    if (capturePort) {
      try { capturePort.postMessage({ type: "START_CAPTURE" }); } catch (_error) { /* Not ready. */ }
    }

    port.onMessage.addListener((message) => {
      if (message && message.type === "STOP_CAPTURE") {
        stopCapture("Stopping capture at your request.");
      }
    });

    port.onDisconnect.addListener(() => {
      visualizerPorts.delete(port);
      if (visualizerPorts.size === 0) {
        viewerWasClosed = true;
        stopCapture("Visualizer closed. Capture stopped.");
      }
    });
    return;
  }

  if (port.name !== "capture") {
    port.disconnect();
    return;
  }

  const senderUrl = port.sender && port.sender.url;
  const senderTabId = port.sender && port.sender.tab && port.sender.tab.id;

  // Defense in depth: never accept a capture bridge outside YouTube.
  if (!isYouTubeUrl(senderUrl) || !Number.isInteger(senderTabId)) {
    port.disconnect();
    return;
  }

  if (capturePort && capturePort !== port) {
    try {
      capturePort.postMessage({ type: "STOP_CAPTURE" });
      capturePort.disconnect();
    } catch (_error) {
      // Ignore a stale capture port.
    }
  }

  capturePort = port;
  setState("connecting", "YouTube audio bridge connected. Waiting for the local visualizer…");
  if (visualizerPorts.size > 0) {
    try { port.postMessage({ type: "START_CAPTURE" }); } catch (_error) { /* Port closed. */ }
  } else if (viewerWasClosed) {
    try { port.postMessage({ type: "STOP_CAPTURE" }); } catch (_error) { /* Port closed. */ }
  } else {
    viewerOpenTimeout = setTimeout(() => {
      if (capturePort === port && visualizerPorts.size === 0) {
        try { port.postMessage({ type: "STOP_CAPTURE" }); } catch (_error) { /* Port closed. */ }
        setState("stopped", "The visualizer did not open. No audio was captured.");
      }
    }, 15000);
  }

  port.onMessage.addListener((message) => {
    if (!message || typeof message !== "object") return;

    if (message.type === "CAPTURE_STATE") {
      const allowedStates = new Set(["connecting", "connected", "error", "stopped"]);
      if (allowedStates.has(message.state)) {
        setState(message.state, String(message.message || "").slice(0, 240));
      }
      return;
    }

    if (validFrame(message)) {
      sendToVisualizers(message);
    }
  });

  port.onDisconnect.addListener(() => {
    if (capturePort === port) {
      capturePort = null;
      // Preserve a useful failure message instead of immediately replacing it.
      if (lastState.state !== "error") {
        setState("stopped", "YouTube capture ended.");
      }
    }
  });
});

browser.action.onClicked.addListener(async (tab) => {
  const viewerUrl = browser.runtime.getURL("visualizer/index.html");

  if (!tab || !Number.isInteger(tab.id) || !isYouTubeUrl(tab.url)) {
    setState("unsupported", "Open a YouTube watch page first, then click 1812.");
    await browser.tabs.create({ url: `${viewerUrl}?source=unsupported` });
    return;
  }

  viewerWasClosed = false;
  setState("connecting", "Connecting to the active YouTube player…");

  // Open only a packaged extension page. No website or remote service is contacted.
  await browser.tabs.create({ url: viewerUrl });

  try {
    await browser.scripting.executeScript({
      target: { tabId: tab.id },
      files: ["capture/youtube-capture.js"]
    });
  } catch (_error) {
    setState(
      "error",
      "Could not inject the local capture script. Reload YouTube and try again."
    );
  }
});
