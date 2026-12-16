/* SPDX-License-Identifier: GPL-3.0-only */
/* Persistent isolated-world receiver for YouTube -> existing 1812 page sharing. */
(() => {
  "use strict";

  const KEY = "__1812_LOCAL_WEBRTC_RECEIVER_V1__";
  const PORT_NAME = "1812-local-webrtc-receiver-v1";
  const PAGE_CHANNEL = "__1812_WEBRTC_PAGE_BRIDGE_V1__";
  const PAGE_EVENT = "1812:webrtc-page-bridge:v1";
  if (globalThis[KEY]) return;

  let port = null;
  let sessionId = "";
  let pageReadyTimer = 0;
  let pageReady = false;

  const isExtensionPort = (candidate) => candidate?.sender?.id === browser.runtime.id;

  function postPort(type, payload = {}) {
    if (!port) return false;
    try {
      port.postMessage({ type, sessionId, ...payload });
      return true;
    } catch (_error) {
      return false;
    }
  }

  function dispatchPage(type, payload = {}) {
    if (!sessionId && type !== "START_SESSION") return false;
    const message = { channel: PAGE_CHANNEL, sessionId, type, ...payload };
    try {
      document.dispatchEvent(new CustomEvent(PAGE_EVENT, { detail: JSON.stringify(message) }));
      return true;
    } catch (error) {
      postPort("RECEIVER_ERROR", { message: `Could not notify the 1812 page: ${error?.message || String(error)}` });
      return false;
    }
  }

  function hasReadyPage() {
    return document.body?.dataset?.appMode === "web"
      && Boolean(document.getElementById("visualizer"))
      && document.documentElement?.getAttribute("data-1812-webrtc-ready") === "true";
  }

  function onRuntimeMessage(message, sender) {
    if (!message || message.type !== "1812_WEBRTC_RECEIVER_PING" || message.protocol !== 1) return undefined;
    if (sender?.id !== browser.runtime.id) return undefined;
    return {
      type: "1812_WEBRTC_RECEIVER_PONG",
      protocol: 1,
      pageReady: hasReadyPage(),
      href: location.href
    };
  }

  function onPageMessage(event) {
    if (event.origin !== location.origin) return;
    const message = event.data;
    if (!message || message.channel !== PAGE_CHANNEL || message.sessionId !== sessionId) return;

    if (message.type === "PAGE_READY") {
      pageReady = true;
      clearTimeout(pageReadyTimer);
      postPort("PAGE_READY");
    } else if (message.type === "ANSWER") {
      postPort("ANSWER", { description: message.description });
    } else if (message.type === "ICE_CANDIDATE") {
      postPort("ICE_CANDIDATE", { candidate: message.candidate });
    } else if (message.type === "PAGE_STATE") {
      postPort("PAGE_STATE", {
        state: String(message.state || "connecting"),
        message: String(message.message || "")
      });
    } else if (message.type === "MEDIA_READY") {
      postPort("MEDIA_READY", { audioTracks: Number(message.audioTracks) || 0 });
    } else if (message.type === "STOP_REQUEST") {
      postPort("STOP_REQUEST", { message: String(message.message || "Stopped from the 1812 website.") });
    }
  }

  function stop(reason) {
    clearTimeout(pageReadyTimer);
    if (sessionId) dispatchPage("STOP_SESSION", { message: String(reason || "YouTube sharing stopped.") });
    sessionId = "";
    pageReady = false;
  }

  function onPortMessage(message) {
    if (!message || typeof message !== "object") return;

    if (message.type === "HELLO" && typeof message.sessionId === "string" && message.sessionId.length >= 32) {
      if (sessionId && sessionId !== message.sessionId) stop("A new YouTube share session replaced the previous one.");
      sessionId = message.sessionId;
      pageReady = false;
      postPort("RECEIVER_READY", { protocol: 1 });
      return;
    }
    if (!sessionId || message.sessionId !== sessionId) return;

    if (message.type === "BEGIN_SESSION") {
      dispatchPage("START_SESSION", {
        title: String(message.title || ""),
        artist: String(message.artist || "")
      });
      clearTimeout(pageReadyTimer);
      pageReadyTimer = setTimeout(() => {
        if (sessionId && !pageReady) {
          postPort("RECEIVER_ERROR", { message: "The 1812 website did not acknowledge the session. Reload localhost and click the extension again." });
        }
      }, 7000);
    } else if (message.type === "OFFER") {
      dispatchPage("OFFER", { description: message.description });
    } else if (message.type === "ICE_CANDIDATE") {
      dispatchPage("ICE_CANDIDATE", { candidate: message.candidate });
    } else if (message.type === "METADATA") {
      dispatchPage("METADATA", { title: String(message.title || ""), artist: String(message.artist || "") });
    } else if (message.type === "SOURCE_STATE") {
      dispatchPage("SOURCE_STATE", {
        state: String(message.state || "connecting"),
        message: String(message.message || "")
      });
    } else if (message.type === "STOP") {
      stop(String(message.message || "YouTube sharing stopped."));
    }
  }

  function onConnect(nextPort) {
    if (nextPort.name !== PORT_NAME) return;
    if (!isExtensionPort(nextPort)) {
      try { nextPort.disconnect(); } catch (_error) {}
      return;
    }
    if (port && port !== nextPort) {
      stop("A newer 1812 connection replaced this one.");
      try { port.disconnect(); } catch (_error) {}
    }
    port = nextPort;
    nextPort.onMessage.addListener(onPortMessage);
    nextPort.onDisconnect.addListener(() => {
      if (port !== nextPort) return;
      stop("The 1812 extension connection closed.");
      port = null;
    });
  }

  browser.runtime.onMessage.addListener(onRuntimeMessage);
  browser.runtime.onConnect.addListener(onConnect);
  window.addEventListener("message", onPageMessage);

  globalThis[KEY] = {
    get active() { return Boolean(port && sessionId); },
    get pageReady() { return pageReady; },
    destroy() {
      stop("The 1812 receiver was unloaded.");
      try { port?.disconnect(); } catch (_error) {}
      port = null;
      browser.runtime.onMessage.removeListener(onRuntimeMessage);
      browser.runtime.onConnect.removeListener(onConnect);
      window.removeEventListener("message", onPageMessage);
      delete globalThis[KEY];
    }
  };
})();
