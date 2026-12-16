/* SPDX-License-Identifier: GPL-3.0-only */
/*
 * 1812 Firefox Share-Tab replacement.
 * One toolbar click captures the active YouTube media stream and forwards it
 * to an already-open 1812 localhost page. This extension never opens a tab.
 */
"use strict";

const SOURCE_PORT = "1812-youtube-webrtc-source-v1";
const RECEIVER_PORT = "1812-local-webrtc-receiver-v1";
const YOUTUBE_HOSTS = new Set(["youtube.com", "www.youtube.com", "music.youtube.com", "m.youtube.com"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1"]);
const HANDSHAKE_TIMEOUT_MS = 9000;
const MEDIA_TIMEOUT_MS = 18000;

let activeSession = null;
let startInProgress = false;

function randomToken() {
  const bytes = new Uint8Array(24);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (value) => value.toString(16).padStart(2, "0")).join("");
}

function isYouTube(urlText) {
  try {
    const url = new URL(urlText);
    return url.protocol === "https:" && YOUTUBE_HOSTS.has(url.hostname);
  } catch (_error) {
    return false;
  }
}

function setTabStatus(tabId, text, title) {
  if (!Number.isInteger(tabId)) return;
  try {
    void browser.action.setBadgeText({ tabId, text }).catch(() => {});
    void browser.action.setBadgeBackgroundColor({ tabId, color: text === "!" ? "#b42318" : "#16865b" }).catch(() => {});
    void browser.action.setTitle({ tabId, title }).catch(() => {});
  } catch (_error) { /* browser or tab may be closing */ }
}

function setSessionStatus(session, text, title) {
  if (!session) return;
  setTabStatus(session.sourceTabId, text, title);
  setTabStatus(session.receiverTabId, text, title);
}

async function findReadyLocalPage(excludeTabId) {
  // Firefox requires the broad "tabs" permission for tabs.query({ url: ... }).
  // Query without URL criteria instead; host_permissions expose Tab.url only
  // for localhost/127.0.0.1, which is all this adapter needs to inspect.
  const allTabs = await browser.tabs.query({});
  const candidates = allTabs.filter((tab) => {
    if (!Number.isInteger(tab.id) || tab.id === excludeTabId || typeof tab.url !== "string") return false;
    try {
      const url = new URL(tab.url);
      return (url.protocol === "http:" || url.protocol === "https:") && LOOPBACK_HOSTS.has(url.hostname);
    } catch (_error) {
      return false;
    }
  });
  candidates.sort((a, b) => Number(b.lastAccessed || 0) - Number(a.lastAccessed || 0));

  for (const candidate of candidates) {
    try {
      const response = await browser.tabs.sendMessage(candidate.id, {
        type: "1812_WEBRTC_RECEIVER_PING",
        protocol: 1
      }, { frameId: 0 });
      if (response?.type === "1812_WEBRTC_RECEIVER_PONG"
        && response.protocol === 1
        && response.pageReady === true) {
        return candidate.id;
      }
    } catch (_error) {
      // Not an 1812 page, permission missing, or receiver not registered yet.
    }
  }
  return null;
}

function post(port, sessionId, type, payload = {}) {
  if (!port) return false;
  try {
    port.postMessage({ type, sessionId, ...payload });
    return true;
  } catch (_error) {
    return false;
  }
}

function clearSessionTimers(session) {
  clearTimeout(session?.handshakeTimer);
  clearTimeout(session?.mediaTimer);
  if (session) {
    session.handshakeTimer = 0;
    session.mediaTimer = 0;
  }
}

function stopSession(reason = "Sharing stopped.", { updateBadge = true, notify = true } = {}) {
  const session = activeSession;
  if (!session || session.stopping) return;
  session.stopping = true;
  activeSession = null;
  clearSessionTimers(session);

  if (notify) {
    post(session.sourcePort, session.id, "STOP", { message: reason });
    post(session.receiverPort, session.id, "STOP", { message: reason });
  }
  try { session.sourcePort?.disconnect(); } catch (_error) {}
  try { session.receiverPort?.disconnect(); } catch (_error) {}

  if (updateBadge) {
    setTabStatus(session.sourceTabId, "", "1812 — Click to share this YouTube tab with the open 1812 website");
    setTabStatus(session.receiverTabId, "", "1812 — Waiting for a YouTube source");
  }
}

function failSession(session, message) {
  if (activeSession !== session) return;
  setSessionStatus(session, "!", `1812 — ${String(message || "Share Tab Audio failed.").slice(0, 180)}`);
  post(session.receiverPort, session.id, "SOURCE_STATE", { state: "error", message: String(message || "Share Tab Audio failed.") });
  clearSessionTimers(session);
}

function beginCaptureIfReady(session) {
  if (activeSession !== session || session.startSent) return;
  if (!session.sourceReady || !session.receiverReady || !session.pageReady) return;

  session.startSent = true;
  if (!post(session.sourcePort, session.id, "START_CAPTURE")) {
    failSession(session, "Could not start YouTube capture. Click the extension again.");
    return;
  }
  setSessionStatus(session, "…", "1812 — Connecting YouTube audio to the open 1812 page");
  session.mediaTimer = setTimeout(() => {
    if (activeSession === session && !session.mediaReady) {
      failSession(session, "No audio track reached the 1812 page. Check whether YouTube is playing and whether the media is protected.");
    }
  }, MEDIA_TIMEOUT_MS);
}

function handleSourceMessage(session, message) {
  if (activeSession !== session || !message || message.sessionId !== session.id) return;

  if (message.type === "SOURCE_READY") {
    session.sourceReady = true;
    session.sourceMetadata = message.metadata || {};
    if (session.receiverReady && !session.beginSent) {
      session.beginSent = true;
      post(session.receiverPort, session.id, "BEGIN_SESSION", session.sourceMetadata);
    }
    beginCaptureIfReady(session);
    return;
  }

  if (message.type === "OFFER") {
    if (!post(session.receiverPort, session.id, "OFFER", { description: message.description })) {
      failSession(session, "Could not send the WebRTC offer to the localhost receiver.");
    }
  } else if (message.type === "ICE_CANDIDATE") {
    post(session.receiverPort, session.id, "ICE_CANDIDATE", { candidate: message.candidate });
  } else if (message.type === "SOURCE_STATE") {
    post(session.receiverPort, session.id, "SOURCE_STATE", { state: message.state, message: message.message });
    if (message.state === "error") failSession(session, message.message);
  } else if (message.type === "SOURCE_ERROR") {
    const error = String(message.message || "YouTube capture failed.");
    post(session.receiverPort, session.id, "SOURCE_STATE", { state: "error", message: error });
    failSession(session, error);
  } else if (message.type === "SOURCE_STOPPED") {
    stopSession(String(message.message || "YouTube sharing stopped."));
  }
}

function handleReceiverMessage(session, message) {
  if (activeSession !== session || !message || message.sessionId !== session.id) return;

  if (message.type === "RECEIVER_READY") {
    session.receiverReady = true;
    if (session.sourceReady && !session.beginSent) {
      session.beginSent = true;
      post(session.receiverPort, session.id, "BEGIN_SESSION", session.sourceMetadata || {});
    }
    beginCaptureIfReady(session);
  } else if (message.type === "PAGE_READY") {
    session.pageReady = true;
    beginCaptureIfReady(session);
  } else if (message.type === "ANSWER") {
    post(session.sourcePort, session.id, "ANSWER", { description: message.description });
  } else if (message.type === "ICE_CANDIDATE") {
    post(session.sourcePort, session.id, "ICE_CANDIDATE", { candidate: message.candidate });
  } else if (message.type === "PAGE_STATE") {
    const state = String(message.state || "connecting");
    if (state === "connected") {
      setSessionStatus(session, "ON", "1812 — YouTube audio is connected to the open 1812 website. Click again to stop.");
    } else if (state === "error") {
      failSession(session, message.message || "The localhost receiver reported an error.");
    } else if (state === "waiting-track" || state === "reconnecting" || state === "connecting" || state === "waiting-gesture") {
      setSessionStatus(session, "…", `1812 — ${String(message.message || state).slice(0, 180)}`);
    }
  } else if (message.type === "MEDIA_READY") {
    session.mediaReady = true;
    clearTimeout(session.mediaTimer);
    setSessionStatus(session, "ON", "1812 — Localhost is receiving YouTube audio. Click again to stop.");
  } else if (message.type === "STOP_REQUEST") {
    stopSession(String(message.message || "Sharing stopped from the 1812 website."));
  } else if (message.type === "RECEIVER_ERROR") {
    failSession(session, message.message || "The localhost receiver reported an error.");
  }
}

async function startSession(sourceTab) {
  const receiverTabId = await findReadyLocalPage(sourceTab.id);
  if (!Number.isInteger(receiverTabId)) {
    setTabStatus(sourceTab.id, "!", "1812 — Open the 1812 website at http://localhost:8000 first, then click again.");
    return;
  }

  // Inject the source adapter only after an explicit toolbar click on YouTube.
  await browser.scripting.executeScript({
    target: { tabId: sourceTab.id, frameIds: [0] },
    files: ["capture/youtube-webrtc-source.js"]
  });

  const session = {
    id: randomToken(),
    sourceTabId: sourceTab.id,
    receiverTabId,
    sourcePort: null,
    receiverPort: null,
    sourceReady: false,
    receiverReady: false,
    pageReady: false,
    beginSent: false,
    startSent: false,
    mediaReady: false,
    sourceMetadata: {},
    handshakeTimer: 0,
    mediaTimer: 0,
    stopping: false
  };
  activeSession = session;

  try {
    session.sourcePort = browser.tabs.connect(sourceTab.id, { name: SOURCE_PORT, frameId: 0 });
    session.receiverPort = browser.tabs.connect(receiverTabId, { name: RECEIVER_PORT, frameId: 0 });
  } catch (error) {
    stopSession("Could not connect the Share Tab Audio ports.");
    setTabStatus(sourceTab.id, "!", `1812 — ${String(error?.message || error).slice(0, 180)}`);
    return;
  }

  session.sourcePort.onMessage.addListener((message) => handleSourceMessage(session, message));
  session.receiverPort.onMessage.addListener((message) => handleReceiverMessage(session, message));
  session.sourcePort.onDisconnect.addListener(() => {
    if (activeSession === session) stopSession("The YouTube source controller disconnected.", { notify: false });
  });
  session.receiverPort.onDisconnect.addListener(() => {
    if (activeSession === session) stopSession("The localhost 1812 page disconnected.", { notify: false });
  });

  setTabStatus(sourceTab.id, "…", "1812 — Preparing YouTube audio for the open 1812 page");
  setTabStatus(receiverTabId, "…", "1812 — Waiting for YouTube audio");
  post(session.sourcePort, session.id, "HELLO");
  post(session.receiverPort, session.id, "HELLO");

  session.handshakeTimer = setTimeout(() => {
    if (activeSession !== session || session.startSent) return;
    failSession(session, "The YouTube source or localhost receiver did not complete the handshake. Reload the 1812 page and try again.");
  }, HANDSHAKE_TIMEOUT_MS);
}

browser.action.onClicked.addListener(async (tab) => {
  if (!tab || !Number.isInteger(tab.id)) return;
  if (activeSession?.sourceTabId === tab.id) {
    stopSession("Sharing stopped from the Firefox toolbar.");
    return;
  }
  if (!isYouTube(tab.url || tab.pendingUrl || "")) {
    setTabStatus(tab.id, "!", "1812 — Switch to a YouTube tab, then click this button to share its audio with the open 1812 page.");
    return;
  }
  if (startInProgress) return;
  startInProgress = true;
  try {
    if (activeSession) stopSession("A different YouTube tab was selected for sharing.");
    await startSession(tab);
  } catch (error) {
    setTabStatus(tab.id, "!", `1812 — ${error?.name || "Error"}: ${String(error?.message || error).slice(0, 170)}`);
  } finally {
    startInProgress = false;
  }
});

browser.tabs.onRemoved.addListener((removedTabId) => {
  if (activeSession && (activeSession.sourceTabId === removedTabId || activeSession.receiverTabId === removedTabId)) {
    stopSession("The YouTube source or 1812 website tab was closed.", { updateBadge: false, notify: false });
  }
});

