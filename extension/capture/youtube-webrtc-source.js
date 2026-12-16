/* SPDX-License-Identifier: GPL-3.0-only */
/*
 * 1812 Firefox Share-Tab source adapter.
 * Injected only after the user clicks the toolbar button on YouTube.
 * Captures the active HTMLMediaElement audio track and sends it to the
 * already-open 1812 localhost page through a local WebRTC peer connection.
 * It never changes the source element's play, pause, muted, or volume state.
 */
(() => {
  "use strict";

  const KEY = "__1812_YOUTUBE_WEBRTC_SOURCE_V1__";
  const PORT_NAME = "1812-youtube-webrtc-source-v1";
  const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "music.youtube.com", "m.youtube.com"]);
  if (location.protocol !== "https:" || !YOUTUBE_HOSTS.has(location.hostname)) return;
  if (globalThis[KEY]) return;

  const TRACK_WAIT_MS = 5000;
  const REBIND_DELAYS = [300, 600, 1000, 1600, 2400, 3600];

  let port = null;
  let sessionId = "";
  let generation = 0;
  let peer = null;
  let video = null;
  let captureStream = null;
  let audioTrack = null;
  const pendingStreams = new Set();
  const pendingWaitCancels = new Set();
  let audioSender = null;
  let playerObserver = null;
  let playerListeners = [];
  let metadataTimer = 0;
  let rebindTimer = 0;
  let rebindIndex = 0;
  let rebindBusy = false;
  let queuedRebind = false;
  let localDescriptionSent = false;
  let pendingLocalCandidates = [];
  let pendingRemoteCandidates = [];
  let lastMetadata = { title: "", artist: "" };
  let sourceStopped = true;

  function isCurrent(expectedGeneration) {
    return !sourceStopped && generation === expectedGeneration && Boolean(sessionId);
  }

  function send(type, payload = {}) {
    if (!port || !sessionId) return false;
    try {
      port.postMessage({ type, sessionId, ...payload });
      return true;
    } catch (_error) {
      return false;
    }
  }

  function report(state, message) {
    send("SOURCE_STATE", { state, message: String(message || "") });
  }

  function readMetadata() {
    const text = (selector) => document.querySelector(selector)?.textContent?.trim() || "";
    const title = text("h1.ytd-watch-metadata")
      || text("h1.title")
      || text(".ytp-title-text")
      || String(document.title || "").replace(/\s*[-–]\s*YouTube\s*$/i, "").trim();
    const artist = text("#owner #channel-name a")
      || text("ytd-channel-name a")
      || text(".ytp-title-link");
    return { title: title.slice(0, 240), artist: artist.slice(0, 160) };
  }

  function publishMetadata(force = false) {
    const next = readMetadata();
    if (!force && next.title === lastMetadata.title && next.artist === lastMetadata.artist) return;
    lastMetadata = next;
    send("METADATA", next);
  }

  function findVideo() {
    return document.querySelector("video.html5-main-video")
      || document.querySelector("#movie_player video")
      || document.querySelector("ytd-player video")
      || document.querySelector("video");
  }

  function waitForAudioTrack(stream, timeoutMs, expectedGeneration) {
    const hasLiveAudio = () => stream.getAudioTracks().some((track) => track.readyState === "live");
    if (hasLiveAudio()) return Promise.resolve(true);
    return new Promise((resolve) => {
      let settled = false;
      let timer = 0;
      const finish = (value) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        stream.removeEventListener("addtrack", onAddTrack);
        pendingWaitCancels.delete(cancel);
        resolve(Boolean(value) && isCurrent(expectedGeneration));
      };
      const onAddTrack = (event) => {
        if (event.track?.kind === "audio" && event.track.readyState === "live") finish(true);
      };
      const cancel = () => finish(false);
      pendingWaitCancels.add(cancel);
      timer = setTimeout(() => finish(hasLiveAudio()), timeoutMs);
      stream.addEventListener("addtrack", onAddTrack);
      if (!isCurrent(expectedGeneration)) finish(false);
    });
  }

  function stopCaptureStream(stream) {
    if (!stream) return;
    // These are tracks from captureStream(), not the YouTube element's own track.
    for (const track of stream.getTracks()) {
      try { track.stop(); } catch (_error) { /* already ended */ }
    }
  }

  function closePeer() {
    const currentPeer = peer;
    peer = null;
    if (currentPeer) {
      currentPeer.onicecandidate = null;
      currentPeer.onconnectionstatechange = null;
      currentPeer.oniceconnectionstatechange = null;
      currentPeer.onicecandidateerror = null;
      try { currentPeer.close(); } catch (_error) { /* already closed */ }
    }
    audioSender = null;
    localDescriptionSent = false;
    pendingLocalCandidates = [];
    pendingRemoteCandidates = [];
  }

  function removePlayerListeners() {
    for (const remove of playerListeners) {
      try { remove(); } catch (_error) { /* ignore */ }
    }
    playerListeners = [];
  }

  function bindPlayer(nextVideo) {
    if (video === nextVideo) return;
    removePlayerListeners();
    video = nextVideo;
    if (!video) return;
    const currentVideo = video;
    const schedule = () => scheduleRebind("YouTube changed its media element or track.");
    for (const eventName of ["emptied", "loadstart", "loadedmetadata", "playing", "durationchange"]) {
      currentVideo.addEventListener(eventName, schedule);
      playerListeners.push(() => currentVideo.removeEventListener(eventName, schedule));
    }
  }

  async function createInitialPeer(expectedGeneration) {
    const nextVideo = findVideo();
    if (!nextVideo) throw new Error("YouTube's video element was not found. Start a video and click the 1812 toolbar button again.");
    bindPlayer(nextVideo);

    if (typeof nextVideo.captureStream !== "function") {
      throw new Error("HTMLMediaElement.captureStream() is unavailable. Update Firefox and try again.");
    }
    if (typeof RTCPeerConnection !== "function") throw new Error("WebRTC is unavailable in this Firefox tab.");

    report("connecting", "Capturing the YouTube media track without changing playback…");
    const nextStream = nextVideo.captureStream();
    pendingStreams.add(nextStream);
    let ready = false;
    try {
      ready = await waitForAudioTrack(nextStream, TRACK_WAIT_MS, expectedGeneration);
    } finally {
      pendingStreams.delete(nextStream);
    }
    if (!isCurrent(expectedGeneration)) {
      stopCaptureStream(nextStream);
      return;
    }
    const tracks = nextStream.getAudioTracks().filter((track) => track.readyState === "live");
    if (!ready || !tracks.length) {
      stopCaptureStream(nextStream);
      throw new Error("YouTube exposed no live audio track. DRM/protected media or an unsupported player source cannot be shared.");
    }

    const nextPeer = new RTCPeerConnection({ iceServers: [] });
    const nextTrack = tracks[0];
    const nextSender = nextPeer.addTrack(nextTrack, nextStream);
    captureStream = nextStream;
    audioTrack = nextTrack;
    peer = nextPeer;
    audioSender = nextSender;

    nextPeer.onicecandidate = (event) => {
      if (peer !== nextPeer || !isCurrent(expectedGeneration)) return;
      if (!event.candidate) {
        send("ICE_COMPLETE");
        return;
      }
      const candidate = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
      if (!localDescriptionSent) pendingLocalCandidates.push(candidate);
      else send("ICE_CANDIDATE", { candidate });
    };
    nextPeer.onconnectionstatechange = () => {
      if (peer !== nextPeer || !isCurrent(expectedGeneration)) return;
      const connectionState = nextPeer.connectionState || "closed";
      if (connectionState === "connected") report("connected", "YouTube is sharing audio with the open 1812 page.");
      else if (connectionState === "failed") report("error", "The local audio connection failed. Keep 1812 open and try again.");
      else if (connectionState === "disconnected") report("reconnecting", "The local audio connection was interrupted; waiting for recovery…");
    };
    nextPeer.oniceconnectionstatechange = () => {
      if (peer === nextPeer && isCurrent(expectedGeneration) && nextPeer.iceConnectionState === "failed") {
        report("error", "Firefox could not establish a local WebRTC connection to 1812.");
      }
    };
    nextPeer.onicecandidateerror = (event) => {
      if (peer === nextPeer && isCurrent(expectedGeneration)) {
        report("warning", `A local ICE candidate failed (${event.errorCode || "unknown"}).`);
      }
    };

    nextTrack.addEventListener("ended", () => {
      if (peer === nextPeer && isCurrent(expectedGeneration)) scheduleRebind("YouTube replaced its audio track.");
    }, { once: true });

    const offer = await nextPeer.createOffer();
    if (peer !== nextPeer || !isCurrent(expectedGeneration)) return;
    await nextPeer.setLocalDescription(offer);
    if (peer !== nextPeer || !isCurrent(expectedGeneration)) return;
    const description = nextPeer.localDescription?.toJSON
      ? nextPeer.localDescription.toJSON()
      : nextPeer.localDescription;
    send("OFFER", { description });
    localDescriptionSent = true;
    for (const candidate of pendingLocalCandidates.splice(0)) send("ICE_CANDIDATE", { candidate });
    publishMetadata(true);
    observePlayer();
    startMetadataWatch();
    report("offering", "YouTube audio captured. Connecting directly to the open 1812 page…");
  }

  function observePlayer() {
    if (playerObserver || !document.documentElement) return;
    playerObserver = new MutationObserver(() => {
      const next = findVideo();
      if (next && next !== video) {
        bindPlayer(next);
        scheduleRebind("YouTube replaced its video element.");
      }
    });
    playerObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  function scheduleRebind(reason) {
    if (sourceStopped || !peer || !audioSender) return;
    clearTimeout(rebindTimer);
    report("reconnecting", reason || "Waiting for YouTube's next audio track…");
    const expectedGeneration = generation;
    const delay = REBIND_DELAYS[Math.min(rebindIndex, REBIND_DELAYS.length - 1)];
    rebindIndex = Math.min(rebindIndex + 1, REBIND_DELAYS.length - 1);
    rebindTimer = setTimeout(() => void rebindTrack(expectedGeneration), delay);
  }

  async function rebindTrack(expectedGeneration) {
    if (!isCurrent(expectedGeneration) || !peer || !audioSender) return;
    if (rebindBusy) {
      queuedRebind = true;
      return;
    }
    rebindBusy = true;
    try {
      const nextVideo = findVideo();
      if (!nextVideo) throw new Error("YouTube's player is temporarily unavailable.");
      bindPlayer(nextVideo);
      if (typeof nextVideo.captureStream !== "function") throw new Error("captureStream() is unavailable on the replacement player.");

      const nextStream = nextVideo.captureStream();
      pendingStreams.add(nextStream);
      let ready = false;
      try {
        ready = await waitForAudioTrack(nextStream, 2600, expectedGeneration);
      } finally {
        pendingStreams.delete(nextStream);
      }
      const nextTrack = nextStream.getAudioTracks().find((track) => track.readyState === "live");
      if (!isCurrent(expectedGeneration)) {
        stopCaptureStream(nextStream);
        return;
      }
      if (!ready || !nextTrack) {
        stopCaptureStream(nextStream);
        throw new Error("The next YouTube audio track is not ready yet.");
      }

      const sender = audioSender;
      await sender.replaceTrack(nextTrack);
      if (!isCurrent(expectedGeneration) || audioSender !== sender) {
        stopCaptureStream(nextStream);
        return;
      }
      const previousStream = captureStream;
      captureStream = nextStream;
      audioTrack = nextTrack;
      nextTrack.addEventListener("ended", () => {
        if (isCurrent(expectedGeneration)) scheduleRebind("YouTube ended the replacement audio track.");
      }, { once: true });
      if (previousStream && previousStream !== nextStream) stopCaptureStream(previousStream);
      rebindIndex = 0;
      publishMetadata(true);
      report("connected", "YouTube's next audio track is connected. Playback controls remain untouched.");
    } catch (error) {
      if (isCurrent(expectedGeneration)) {
        report("reconnecting", error?.message || "Waiting for the next YouTube audio track…");
        scheduleRebind("Retrying the YouTube audio track connection…");
      }
    } finally {
      rebindBusy = false;
      if (queuedRebind) {
        queuedRebind = false;
        if (isCurrent(expectedGeneration)) scheduleRebind("Applying a queued YouTube track change…");
      }
    }
  }

  function startMetadataWatch() {
    clearInterval(metadataTimer);
    metadataTimer = setInterval(() => publishMetadata(false), 900);
  }

  async function applyRemoteCandidate(candidate, expectedGeneration) {
    const currentPeer = peer;
    if (!currentPeer || !candidate || !isCurrent(expectedGeneration)) return;
    if (!currentPeer.remoteDescription) {
      pendingRemoteCandidates.push(candidate);
      return;
    }
    try { await currentPeer.addIceCandidate(candidate); }
    catch (error) { report("warning", `An ICE candidate was ignored: ${error?.message || String(error)}`); }
  }

  async function receiveAnswer(description, expectedGeneration) {
    const currentPeer = peer;
    if (!currentPeer || !description || !isCurrent(expectedGeneration)) return;
    try {
      await currentPeer.setRemoteDescription(description);
      if (peer !== currentPeer || !isCurrent(expectedGeneration)) return;
      for (const candidate of pendingRemoteCandidates.splice(0)) {
        try { await currentPeer.addIceCandidate(candidate); }
        catch (error) { report("warning", `A queued ICE candidate was ignored: ${error?.message || String(error)}`); }
      }
      report("connecting", "The 1812 page answered. Finishing the local audio connection…");
    } catch (error) {
      report("error", `Could not apply the 1812 answer: ${error?.name || "Error"}: ${error?.message || String(error)}`);
    }
  }

  function stopSession(reason = "Sharing stopped from 1812.") {
    const hadSession = Boolean(sessionId || peer || captureStream);
    sourceStopped = true;
    generation += 1;
    clearTimeout(rebindTimer);
    clearInterval(metadataTimer);
    playerObserver?.disconnect();
    playerObserver = null;
    removePlayerListeners();
    for (const cancel of [...pendingWaitCancels]) cancel();
    pendingWaitCancels.clear();
    for (const pendingStream of [...pendingStreams]) stopCaptureStream(pendingStream);
    pendingStreams.clear();
    closePeer();
    stopCaptureStream(captureStream);
    captureStream = null;
    audioTrack = null;
    video = null;
    rebindBusy = false;
    queuedRebind = false;
    rebindIndex = 0;
    if (hadSession) send("SOURCE_STOPPED", { message: reason });
    sessionId = "";
  }

  async function begin(nextSessionId) {
    if (typeof nextSessionId !== "string" || nextSessionId.length < 32) return;
    if (sessionId && sessionId !== nextSessionId) stopSession("A new YouTube share session replaced the previous one.");
    generation += 1;
    const expectedGeneration = generation;
    sessionId = nextSessionId;
    sourceStopped = false;
    try {
      await createInitialPeer(expectedGeneration);
    } catch (error) {
      if (!isCurrent(expectedGeneration)) return;
      report("error", error?.message || String(error));
      send("SOURCE_ERROR", { message: error?.message || String(error) });
    }
  }

  function onPortMessage(message) {
    if (!message || typeof message !== "object") return;
    if (message.type === "HELLO" && typeof message.sessionId === "string" && message.sessionId.length >= 32) {
      if (sessionId && sessionId !== message.sessionId) stopSession("A new YouTube share session replaced the previous one.");
      sessionId = message.sessionId;
      sourceStopped = true;
      send("SOURCE_READY", { metadata: readMetadata() });
      return;
    }
    if (message.type === "START_CAPTURE" && typeof message.sessionId === "string" && message.sessionId === sessionId) {
      void begin(message.sessionId);
    } else if (!message.sessionId || message.sessionId !== sessionId) {
      return;
    } else if (message.type === "ANSWER") {
      void receiveAnswer(message.description, generation);
    } else if (message.type === "ICE_CANDIDATE") {
      void applyRemoteCandidate(message.candidate, generation);
    } else if (message.type === "STOP") {
      stopSession(String(message.message || "Sharing stopped."));
    }
  }

  function onConnect(nextPort) {
    if (nextPort.name !== PORT_NAME) return;
    if (nextPort.sender?.id !== browser.runtime.id) {
      try { nextPort.disconnect(); } catch (_error) {}
      return;
    }
    if (port && port !== nextPort) {
      stopSession("The YouTube source controller was replaced.");
      try { port.disconnect(); } catch (_error) {}
    }
    port = nextPort;
    nextPort.onMessage.addListener(onPortMessage);
    nextPort.onDisconnect.addListener(() => {
      if (port !== nextPort) return;
      stopSession("The 1812 extension connection closed.");
      port = null;
    });
  }

  browser.runtime.onConnect.addListener(onConnect);
  globalThis[KEY] = {
    get connected() { return Boolean(peer && peer.connectionState === "connected"); },
    stop: stopSession,
    destroy() {
      stopSession("The YouTube capture controller was unloaded.");
      try { port?.disconnect(); } catch (_error) {}
      port = null;
      browser.runtime.onConnect.removeListener(onConnect);
      delete globalThis[KEY];
    }
  };
})();
