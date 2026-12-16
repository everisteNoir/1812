/* SPDX-License-Identifier: GPL-3.0-only */
/**
 * Page-side WebRTC receiver for the Firefox Share-Tab adapter.
 * The extension provides a MediaStream; this page owns analysis and rendering.
 */
export const YOUTUBE_WEBRTC_CHANNEL = "__1812_WEBRTC_PAGE_BRIDGE_V1__";
export const YOUTUBE_WEBRTC_EVENT = "1812:webrtc-page-bridge:v1";

export class YouTubeWebRtcReceiver {
  constructor({
    target = globalThis.window,
    documentTarget = globalThis.document,
    origin = globalThis.location?.origin,
    onStart,
    onStream,
    onState,
    onMetadata,
    onStop
  } = {}) {
    if (!target?.addEventListener || !target?.removeEventListener || !target?.postMessage) {
      throw new TypeError("A window-like message target is required.");
    }
    if (!documentTarget?.addEventListener || !documentTarget?.removeEventListener) {
      throw new TypeError("A document-like event target is required.");
    }
    if (typeof origin !== "string" || !origin) throw new TypeError("A page origin is required.");

    this.target = target;
    this.documentTarget = documentTarget;
    this.origin = origin;
    this.onStart = onStart;
    this.onStream = onStream;
    this.onState = onState;
    this.onMetadata = onMetadata;
    this.onStop = onStop;
    this.sessionId = "";
    this.peer = null;
    this.pendingCandidates = [];
    this.remoteDescriptionReady = false;
    this.stream = null;
    this.remoteAudioTrack = null;
    this.streamDelivered = false;
    this.destroyed = false;

    this.handlePageEvent = this.handlePageEvent.bind(this);
    this.documentTarget.addEventListener(YOUTUBE_WEBRTC_EVENT, this.handlePageEvent);
  }

  post(type, payload = {}) {
    if (!this.sessionId) return false;
    this.target.postMessage({
      channel: YOUTUBE_WEBRTC_CHANNEL,
      sessionId: this.sessionId,
      type,
      ...payload
    }, this.origin);
    return true;
  }

  setState(state, message = "") {
    this.onState?.(state, message);
    this.post("PAGE_STATE", { state, message });
  }

  closePeer() {
    const peer = this.peer;
    this.peer = null;
    this.remoteDescriptionReady = false;
    this.pendingCandidates = [];
    this.stream = null;
    this.remoteAudioTrack = null;
    this.streamDelivered = false;
    if (peer) {
      peer.ontrack = null;
      peer.onicecandidate = null;
      peer.onconnectionstatechange = null;
      peer.oniceconnectionstatechange = null;
      try { peer.close(); } catch (_error) { /* already closed */ }
    }
  }

  async startSession(message) {
    const nextSessionId = message.sessionId;
    if (this.sessionId === nextSessionId && this.peer) return;
    this.closePeer();
    this.sessionId = nextSessionId;

    try {
      // Finish releasing a previous local source before announcing readiness.
      await this.onStart?.({
        title: String(message.title || ""),
        artist: String(message.artist || "")
      });
      if (this.destroyed || this.sessionId !== nextSessionId) return;
      if (typeof RTCPeerConnection !== "function") {
        throw new Error("WebRTC is unavailable in this browser context.");
      }

      const peer = new RTCPeerConnection({ iceServers: [] });
      this.peer = peer;
      peer.onicecandidate = (event) => {
        if (this.peer !== peer || this.sessionId !== nextSessionId || !event.candidate) return;
        const candidate = event.candidate.toJSON ? event.candidate.toJSON() : event.candidate;
        this.post("ICE_CANDIDATE", { candidate });
      };
      peer.ontrack = (event) => {
        if (this.peer !== peer || this.sessionId !== nextSessionId || event.track?.kind !== "audio") return;
        const stream = new MediaStream([event.track]);
        this.stream = stream;
        this.remoteAudioTrack = event.track;
        if (!this.streamDelivered) {
          this.streamDelivered = true;
          Promise.resolve(this.onStream?.(stream)).then(() => {
            if (this.peer !== peer || this.sessionId !== nextSessionId) return;
            this.post("MEDIA_READY", { audioTracks: stream.getAudioTracks().length });
            if (event.track.muted) {
              this.setState("waiting-track", "The local peer is connected; waiting for YouTube audio packets…");
            } else {
              this.setState("connected", "YouTube audio is arriving. Analysis runs in this 1812 page.");
            }
          }).catch((error) => {
            this.setState("error", `Could not start local audio analysis: ${error?.name || "Error"}: ${error?.message || String(error)}`);
          });
        }
        event.track.addEventListener("mute", () => {
          if (this.peer === peer && this.sessionId === nextSessionId) {
            this.setState("waiting-track", "The YouTube audio track is temporarily silent. Waiting for audio to resume…");
          }
        });
        event.track.addEventListener("unmute", () => {
          if (this.peer === peer && this.sessionId === nextSessionId) {
            this.setState("connected", "YouTube audio is arriving. Analysis runs in this 1812 page.");
          }
        });
        event.track.addEventListener("ended", () => {
          if (this.peer === peer && this.sessionId === nextSessionId) {
            this.setState("waiting-track", "The YouTube audio track ended. Waiting for the next track…");
          }
        }, { once: true });
      };
      peer.onconnectionstatechange = () => {
        if (this.peer !== peer || this.sessionId !== nextSessionId) return;
        const connectionState = peer.connectionState || "closed";
        if (connectionState === "connected") {
          if (this.streamDelivered && this.remoteAudioTrack && !this.remoteAudioTrack.muted) {
            this.setState("connected", "Local WebRTC audio transport is connected.");
          } else {
            this.setState("connecting", "Local WebRTC transport is connected; waiting for audio samples…");
          }
        } else if (connectionState === "connecting") {
          this.setState("connecting", "Establishing the local audio connection…");
        } else if (connectionState === "disconnected") {
          this.setState("reconnecting", "The local peer connection was interrupted. Waiting for recovery…");
        } else if (connectionState === "failed") {
          this.setState("error", "The local WebRTC connection failed. Keep the localhost page open and try again.");
        }
      };
      peer.oniceconnectionstatechange = () => {
        if (this.peer === peer && this.sessionId === nextSessionId && peer.iceConnectionState === "failed") {
          this.setState("error", "No local WebRTC network path could be established.");
        }
      };

      this.setState("connecting", "Waiting for the Firefox extension to provide the YouTube audio stream…");
      this.post("PAGE_READY");
    } catch (error) {
      this.setState("error", `Could not initialize the local WebRTC receiver: ${error?.name || "Error"}: ${error?.message || String(error)}`);
    }
  }

  async acceptOffer(description) {
    const peer = this.peer;
    const sessionId = this.sessionId;
    if (!peer || !description) return;
    try {
      await peer.setRemoteDescription(description);
      if (this.peer !== peer || this.sessionId !== sessionId) return;
      this.remoteDescriptionReady = true;
      for (const candidate of this.pendingCandidates.splice(0)) {
        try { await peer.addIceCandidate(candidate); } catch (_error) { /* stale candidate */ }
      }
      const answer = await peer.createAnswer();
      await peer.setLocalDescription(answer);
      if (this.peer !== peer || this.sessionId !== sessionId) return;
      this.post("ANSWER", { description: peer.localDescription.toJSON() });
      this.setState("connecting", "YouTube audio offer accepted. Waiting for the local media track…");
    } catch (error) {
      this.setState("error", `WebRTC offer failed: ${error?.name || "Error"}: ${error?.message || String(error)}`);
    }
  }

  async acceptCandidate(candidate) {
    const peer = this.peer;
    if (!peer || !candidate) return;
    if (!this.remoteDescriptionReady) {
      this.pendingCandidates.push(candidate);
      return;
    }
    try { await peer.addIceCandidate(candidate); }
    catch (error) { this.onState?.("warning", `An ICE candidate was ignored: ${error?.message || String(error)}`); }
  }

  stopSession(message = "YouTube sharing stopped.", notifyExtension = false) {
    const hadSession = Boolean(this.sessionId);
    if (notifyExtension && hadSession) this.post("STOP_REQUEST", { message });
    this.closePeer();
    this.sessionId = "";
    if (hadSession) this.onStop?.(message);
  }

  handlePageEvent(event) {
    let message;
    try {
      if (typeof event.detail !== "string" || event.detail.length > 160000) return;
      message = JSON.parse(event.detail);
    } catch (_error) {
      return;
    }
    if (!message || message.channel !== YOUTUBE_WEBRTC_CHANNEL) return;

    if (message.type === "START_SESSION"
      && typeof message.sessionId === "string"
      && message.sessionId.length >= 32) {
      void this.startSession(message);
      return;
    }
    if (!this.sessionId || message.sessionId !== this.sessionId) return;

    if (message.type === "OFFER") {
      void this.acceptOffer(message.description);
    } else if (message.type === "ICE_CANDIDATE") {
      void this.acceptCandidate(message.candidate);
    } else if (message.type === "METADATA") {
      this.onMetadata?.({ title: String(message.title || ""), artist: String(message.artist || "") });
    } else if (message.type === "SOURCE_STATE") {
      this.onState?.(String(message.state || "connecting"), String(message.message || ""));
    } else if (message.type === "STOP_SESSION") {
      this.stopSession(String(message.message || "YouTube sharing stopped."));
    }
  }

  stop(message = "Stopped from the 1812 website.") {
    this.stopSession(message, true);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.stopSession("The 1812 page was closed.", true);
    this.documentTarget.removeEventListener(YOUTUBE_WEBRTC_EVENT, this.handlePageEvent);
  }
}
