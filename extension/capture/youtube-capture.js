/* SPDX-License-Identifier: GPL-3.0-only */
/*
 * YouTube-only capture controller.
 * The visualizer connects directly with browser.tabs.connect(); no live frames
 * pass through the Firefox MV3 background event page.
 */
(() => {
  "use strict";

  const ALLOWED_HOSTS = new Set([
    "youtube.com",
    "www.youtube.com",
    "music.youtube.com",
    "m.youtube.com"
  ]);
  if (location.protocol !== "https:" || !ALLOWED_HOSTS.has(location.hostname)) return;

  const CONTROLLER_KEY = "__1812_DIRECT_CAPTURE_V013__";
  if (globalThis[CONTROLLER_KEY]) return;

  const FFT_MODULE = "capture/analyzer-worklet.js";
  const FRAME_TIMEOUT_MS = 900;
  const REBIND_RETRY_MS = [500, 1000, 2000, 3500, 5000];

  let viewerPort = null;
  let active = false;
  let generation = 0;
  let player = null;
  let playerSource = "";
  let capturedStream = null;
  let sourceNode = null;
  let audioContext = null;
  let workletNode = null;
  let playerMonitor = 0;
  let rebindTimer = 0;
  let streamEventCleanup = [];
  let playerEventCleanup = [];
  let gestureHandler = null;
  let rebindBusy = false;
  let queuedRebind = false;
  let retryIndex = 0;
  let beatSensitivity = 1.0;
  let latestState = {
    type: "CAPTURE_STATE",
    state: "idle",
    message: "Waiting for the 1812 visualizer to connect."
  };
  let latestFrame = null;

  function isTrustedViewer(port) {
    const sender = port.sender || {};
    const senderUrl = sender.url || "";
    const expectedPage = `${browser.runtime.getURL("visualizer/index.html")}?`;

    // tabs.connect() is initiated by the visualizer tab. sender.tab, when
    // present, describes that visualizer tab — not the YouTube destination
    // tab — so it must not be compared with the tabId query parameter.
    if (!senderUrl.startsWith(expectedPage)) return false;
    if (sender.id && sender.id !== browser.runtime.id) return false;

    try {
      const parsed = new URL(senderUrl);
      const claimedTabId = Number(parsed.searchParams.get("tabId"));
      return Number.isSafeInteger(claimedTabId) && claimedTabId >= 0;
    } catch (_error) {
      return false;
    }
  }

  function send(message) {
    if (!viewerPort) return;
    try {
      viewerPort.postMessage(message);
    } catch (_error) {
      // The viewer may be closing. Its port-disconnect handler performs cleanup.
    }
  }

  function sendState(state, message) {
    latestState = {
      type: "CAPTURE_STATE",
      state,
      message: String(message || "").slice(0, 700)
    };
    send(latestState);
  }

  function sendError(stage, error) {
    const name = error?.name || "Error";
    const detail = error?.message || String(error || "Unknown error");
    sendState("error", `${stage}: ${name}: ${detail}`);
  }

  function findPlayer() {
    return document.querySelector("video.html5-main-video")
      || document.querySelector("#movie_player video")
      || document.querySelector("ytd-player video")
      || document.querySelector("video");
  }

  function sourceSignature(video) {
    if (!video) return "";
    return video.currentSrc || video.getAttribute("src") || video.src || "";
  }

  function waitForAudioTrack(stream, timeoutMs = FRAME_TIMEOUT_MS) {
    if (stream.getAudioTracks().some((track) => track.readyState === "live")) {
      return Promise.resolve(true);
    }

    return new Promise((resolve) => {
      let settled = false;
      const finish = (hasAudio) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stream.removeEventListener("addtrack", onAddTrack);
        resolve(hasAudio);
      };
      const onAddTrack = (event) => {
        if (event.track?.kind === "audio" && event.track.readyState === "live") finish(true);
      };
      const timer = setTimeout(
        () => finish(stream.getAudioTracks().some((track) => track.readyState === "live")),
        timeoutMs
      );
      stream.addEventListener("addtrack", onAddTrack);
    });
  }

  async function createCapture(video) {
    const attempts = [];
    const methods = [];
    if (typeof video.captureStream === "function") methods.push(["captureStream()", video.captureStream]);
    if (typeof video.mozCaptureStream === "function") methods.push(["mozCaptureStream()", video.mozCaptureStream]);

    for (const [name, method] of methods) {
      let stream = null;
      try {
        stream = method.call(video);
        const ready = await waitForAudioTrack(stream);
        if (ready) {
          // The visualizer does not need video frames. Stop them immediately.
          for (const track of stream.getVideoTracks()) track.stop();
          return { stream, method: name };
        }
        attempts.push(`${name} exposed no live audio track within ${FRAME_TIMEOUT_MS} ms`);
      } catch (error) {
        attempts.push(`${name}: ${error?.name || "Error"}: ${error?.message || String(error)}`);
      }
      if (stream) {
        for (const track of stream.getTracks()) {
          try { track.stop(); } catch (_error) { /* already ended */ }
        }
      }
    }

    throw new Error(attempts.join("; ") || "No supported media capture method is available.");
  }

  async function ensureAudioGraph() {
    if (audioContext && audioContext.state !== "closed" && workletNode) return;

    const AudioContextConstructor = window.AudioContext || window.webkitAudioContext;
    if (!AudioContextConstructor) throw new Error("Web Audio API is unavailable in this Firefox context.");

    sendState("connecting", "Preparing the local real-time audio analyzer…");
    audioContext = new AudioContextConstructor({ latencyHint: "interactive" });
    if (!audioContext.audioWorklet) throw new Error("AudioWorklet is unavailable on this AudioContext.");

    await audioContext.audioWorklet.addModule(browser.runtime.getURL(FFT_MODULE), { credentials: "omit" });
    if (!active) return;

    // No options object is passed: avoids cross-compartment structured-clone issues.
    workletNode = new AudioWorkletNode(audioContext, "1812-audio-analyzer");
    workletNode.port.onmessage = (event) => {
      if (!active || event.data?.type !== "AUDIO_FRAME") return;
      latestFrame = event.data;
      send(latestFrame);
    };
    workletNode.port.postMessage({ type: "SETTINGS", beatSensitivity });
    workletNode.onprocessorerror = () => {
      stopSession("AudioWorklet processor failed. Reconnect from YouTube.", "error");
    };
    // The worklet outputs zeros. Connecting it keeps processing alive without replaying audio.
    workletNode.connect(audioContext.destination);

    await resumeAudioContext();
  }

  async function resumeAudioContext() {
    if (!audioContext || audioContext.state === "closed") return false;
    try { await audioContext.resume(); } catch (_error) { /* gesture fallback below */ }
    if (audioContext.state === "running") {
      removeGestureHandler();
      return true;
    }

    sendState("waiting-gesture", "Audio graph is ready. Click once inside the YouTube page to let Firefox resume its audio context.");
    if (!gestureHandler) {
      gestureHandler = async (event) => {
        if (!event.isTrusted || !active || !audioContext) return;
        try {
          await audioContext.resume();
          if (audioContext.state === "running") {
            removeGestureHandler();
            sendState("connected", "YouTube audio is being analyzed locally.");
          }
        } catch (_error) {
          // Continue waiting for a trusted page gesture.
        }
      };
      document.addEventListener("pointerdown", gestureHandler, true);
      document.addEventListener("keydown", gestureHandler, true);
    }
    return false;
  }

  function removeGestureHandler() {
    if (!gestureHandler) return;
    document.removeEventListener("pointerdown", gestureHandler, true);
    document.removeEventListener("keydown", gestureHandler, true);
    gestureHandler = null;
  }

  function disconnectSource() {
    if (!sourceNode) return;
    try { sourceNode.disconnect(); } catch (_error) { /* already disconnected */ }
    sourceNode = null;
  }

  function detachStreamListeners() {
    for (const cleanup of streamEventCleanup) cleanup();
    streamEventCleanup = [];
  }

  function stopCapturedStream(stream) {
    if (!stream) return;
    for (const track of stream.getTracks()) {
      try { track.stop(); } catch (_error) { /* already ended */ }
    }
  }

  function rebuildSourceFromCurrentTracks(stream, reason) {
    if (!active || stream !== capturedStream || !audioContext || !workletNode) return false;
    const liveTracks = stream.getAudioTracks().filter((track) => track.readyState === "live");
    if (liveTracks.length === 0) {
      scheduleRebind(`No live audio track after ${reason}.`, 350);
      return false;
    }

    try {
      const audioOnly = new MediaStream(liveTracks);
      const nextSource = audioContext.createMediaStreamSource(audioOnly);
      nextSource.connect(workletNode);
      const previousSource = sourceNode;
      sourceNode = nextSource;
      if (previousSource) {
        try { previousSource.disconnect(); } catch (_error) { /* already disconnected */ }
      }
      if (audioContext.state === "running") {
        sendState("connected", `Local audio source active (${liveTracks.length} track${liveTracks.length === 1 ? "" : "s"}).`);
      } else {
        sendState("waiting-gesture", "Audio source is connected, but Firefox has suspended AudioContext. Click the YouTube page once.");
      }
      return true;
    } catch (error) {
      sendError(`Rebuilding audio source after ${reason}`, error);
      return false;
    }
  }

  function attachStreamListeners(stream) {
    detachStreamListeners();
    const onTrackChange = (event) => {
      if (stream !== capturedStream || !active) return;
      if (event.type === "addtrack" && event.track?.kind === "video") {
        event.track.stop();
        return;
      }
      setTimeout(() => rebuildSourceFromCurrentTracks(stream, event.type), 40);
    };

    stream.addEventListener("addtrack", onTrackChange);
    stream.addEventListener("removetrack", onTrackChange);
    streamEventCleanup.push(() => stream.removeEventListener("addtrack", onTrackChange));
    streamEventCleanup.push(() => stream.removeEventListener("removetrack", onTrackChange));

    for (const track of stream.getAudioTracks()) {
      const onEnded = () => {
        if (stream === capturedStream && active) {
          scheduleRebind("YouTube replaced or ended an audio track.", 250);
        }
      };
      track.addEventListener("ended", onEnded);
      streamEventCleanup.push(() => track.removeEventListener("ended", onEnded));
    }
  }

  function detachPlayerListeners() {
    for (const cleanup of playerEventCleanup) cleanup();
    playerEventCleanup = [];
  }

  function attachPlayerListeners(video) {
    detachPlayerListeners();
    if (!video) return;

    const events = ["emptied", "loadstart", "loadedmetadata", "canplay", "playing", "ended"];
    const handlers = new Map();
    for (const eventName of events) {
      const handler = () => {
        if (!active || video !== player) return;
        if (eventName === "emptied" || eventName === "loadstart") {
          scheduleRebind(`YouTube player event: ${eventName}.`, 500);
        } else if (eventName === "loadedmetadata" || eventName === "canplay" || eventName === "playing") {
          const nextSignature = sourceSignature(video);
          if (nextSignature !== playerSource || !hasLiveAudioTrack()) {
            scheduleRebind(`YouTube player event: ${eventName}.`, 180);
          }
        } else if (eventName === "ended") {
          // Do not tear down the session at track end; YouTube may autoplay the next item.
          sendState("waiting-track", "Current YouTube item ended. Waiting for the next item or audio track.");
          scheduleRebind("YouTube item ended; checking for the next item.", 900);
        }
      };
      handlers.set(eventName, handler);
      video.addEventListener(eventName, handler);
      playerEventCleanup.push(() => video.removeEventListener(eventName, handler));
    }
  }

  function hasLiveAudioTrack() {
    return Boolean(capturedStream?.getAudioTracks().some((track) => track.readyState === "live"));
  }

  function scheduleRebind(reason, delayMs = 450) {
    if (!active || rebindTimer) return;
    rebindTimer = setTimeout(() => {
      rebindTimer = 0;
      rebindToCurrentPlayer(reason).catch((error) => {
        sendError("Rebinding YouTube audio source", error);
      });
    }, delayMs);
  }

  async function rebindToCurrentPlayer(reason) {
    if (!active) return;
    if (rebindBusy) {
      queuedRebind = true;
      return;
    }
    rebindBusy = true;
    const sessionAtStart = generation;
    let candidateStream = null;

    try {
      const nextPlayer = findPlayer();
      if (!nextPlayer) {
        sendState("waiting-track", "Waiting for YouTube to create its next media player…");
        scheduleRetry(reason);
        return;
      }

      sendState("reconnecting", `Refreshing the YouTube audio source (${reason}).`);
      const capture = await createCapture(nextPlayer);
      candidateStream = capture.stream;
      if (!active || sessionAtStart !== generation) {
        stopCapturedStream(candidateStream);
        candidateStream = null;
        return;
      }

      const liveTracks = candidateStream.getAudioTracks().filter((track) => track.readyState === "live");
      if (!liveTracks.length) {
        stopCapturedStream(candidateStream);
        candidateStream = null;
        sendState("waiting-track", "YouTube has not exposed the next audio track yet. Waiting for playback.");
        scheduleRetry(reason);
        return;
      }

      const audioOnly = new MediaStream(liveTracks);
      const nextSource = audioContext.createMediaStreamSource(audioOnly);
      nextSource.connect(workletNode);

      const previousStream = capturedStream;
      const previousSource = sourceNode;
      detachStreamListeners();
      player = nextPlayer;
      playerSource = sourceSignature(nextPlayer);
      capturedStream = candidateStream;
      candidateStream = null;
      sourceNode = nextSource;
      attachStreamListeners(capturedStream);
      attachPlayerListeners(player);

      if (previousSource) {
        try { previousSource.disconnect(); } catch (_error) { /* ignored */ }
      }
      if (previousStream && previousStream !== capturedStream) stopCapturedStream(previousStream);

      retryIndex = 0;
      latestFrame = null;
      if (audioContext.state === "running") {
        sendState("connected", `YouTube audio reconnected using ${capture.method}. Local analysis is running.`);
      } else {
        sendState("waiting-gesture", `YouTube audio source is ready using ${capture.method}. Click the YouTube page once to resume analysis.`);
      }
    } catch (error) {
      if (candidateStream && candidateStream !== capturedStream) stopCapturedStream(candidateStream);
      if (active) {
        sendState("waiting-track", `Waiting for a usable YouTube audio track. ${error?.name || "Error"}: ${error?.message || String(error)}`);
        scheduleRetry(reason);
      }
    } finally {
      rebindBusy = false;
      if (queuedRebind && active) {
        queuedRebind = false;
        scheduleRebind("A newer YouTube source change was detected.", 120);
      }
    }
  }

  function scheduleRetry(reason) {
    if (!active || rebindTimer) return;
    const delay = REBIND_RETRY_MS[Math.min(retryIndex, REBIND_RETRY_MS.length - 1)];
    retryIndex = Math.min(retryIndex + 1, REBIND_RETRY_MS.length - 1);
    rebindTimer = setTimeout(() => {
      rebindTimer = 0;
      rebindToCurrentPlayer(`retry: ${reason}`).catch((error) => sendError("YouTube retry", error));
    }, delay);
  }

  function startPlayerMonitor() {
    if (playerMonitor) clearInterval(playerMonitor);
    playerMonitor = setInterval(() => {
      if (!active) return;
      const found = findPlayer();
      if (found && found !== player) {
        scheduleRebind("YouTube replaced the video element.", 100);
        return;
      }
      if (!found) {
        scheduleRebind("YouTube player is temporarily unavailable.", 500);
        return;
      }
      const signature = sourceSignature(found);
      if (signature && signature !== playerSource) {
        scheduleRebind("YouTube media source changed.", 250);
      } else if (!hasLiveAudioTrack()) {
        scheduleRebind("The captured audio track is no longer live.", 350);
      }
    }, 850);
  }

  function stopSession(reason = "Capture stopped.", finalState = "stopped") {
    if (!active && !audioContext && !capturedStream) {
      sendState(finalState, reason);
      return;
    }
    active = false;
    generation += 1;
    clearInterval(playerMonitor);
    playerMonitor = 0;
    clearTimeout(rebindTimer);
    rebindTimer = 0;
    rebindBusy = false;
    queuedRebind = false;
    retryIndex = 0;
    removeGestureHandler();
    detachPlayerListeners();
    detachStreamListeners();
    document.removeEventListener("yt-navigate-finish", onYouTubeNavigation, true);
    document.removeEventListener("yt-page-data-updated", onYouTubeNavigation, true);

    try { workletNode?.port.postMessage({ type: "STOP" }); } catch (_error) { /* ignored */ }
    try { workletNode?.port.close(); } catch (_error) { /* ignored */ }
    try { workletNode?.disconnect(); } catch (_error) { /* ignored */ }
    workletNode = null;
    disconnectSource();
    stopCapturedStream(capturedStream);
    capturedStream = null;
    player = null;
    playerSource = "";
    if (audioContext && audioContext.state !== "closed") audioContext.close().catch(() => {});
    audioContext = null;
    latestFrame = null;
    sendState(finalState, reason);
  }

  async function startSession() {
    if (active) {
      sendState("connected", "1812 is already capturing the current YouTube tab.");
      if (latestFrame) send(latestFrame);
      return;
    }

    active = true;
    generation += 1;
    retryIndex = 0;
    sendState("connecting", "Preparing the local YouTube audio capture…");

    try {
      await ensureAudioGraph();
      if (!active) return;
      await rebindToCurrentPlayer("initial connection");
      if (!active) return;
      startPlayerMonitor();
      document.addEventListener("yt-navigate-finish", onYouTubeNavigation, true);
      document.addEventListener("yt-page-data-updated", onYouTubeNavigation, true);
    } catch (error) {
      const detail = `${error?.name || "Error"}: ${error?.message || String(error)}`;
      stopSession(`Starting the local audio graph failed: ${detail}`, "error");
    }
  }

  function onYouTubeNavigation() {
    if (active) scheduleRebind("YouTube single-page navigation.", 500);
  }

  function onViewerConnect(port) {
    if (port.name !== "1812-viewer" || !isTrustedViewer(port)) {
      if (port.name === "1812-viewer") port.disconnect();
      return;
    }

    if (viewerPort && viewerPort !== port) {
      try { viewerPort.disconnect(); } catch (_error) { /* ignored */ }
    }
    viewerPort = port;
    send(latestState);
    if (latestFrame) send(latestFrame);

    port.onMessage.addListener((message) => {
      if (!message || typeof message !== "object") return;
      if (message.type === "START_CAPTURE") startSession();
      else if (message.type === "STOP_CAPTURE") stopSession("Capture stopped from the 1812 visualizer.");
      else if (message.type === "SET_ANALYSIS_SETTINGS" && Number.isFinite(message.beatSensitivity)) {
        beatSensitivity = Math.max(0.5, Math.min(2.5, message.beatSensitivity));
        try { workletNode?.port.postMessage({ type: "SETTINGS", beatSensitivity }); } catch (_error) { /* worklet not ready */ }
      }
    });

    port.onDisconnect.addListener(() => {
      if (viewerPort !== port) return;
      viewerPort = null;
      stopSession("Visualizer closed; local audio capture stopped.");
    });

    port.postMessage({ type: "CAPTURE_STATE", state: "connecting", message: "Direct local connection to the YouTube tab established." });
  }

  browser.runtime.onConnect.addListener(onViewerConnect);

  globalThis[CONTROLLER_KEY] = {
    stop: stopSession,
    isActive: () => active
  };
})();
