import assert from 'node:assert/strict';
import { YouTubeWebRtcReceiver, YOUTUBE_WEBRTC_CHANNEL, YOUTUBE_WEBRTC_EVENT } from '../src/audio/YouTubeWebRtcReceiver.mjs';

class EventTargetMock {
  listeners = new Map();
  addEventListener(type, fn) { const set = this.listeners.get(type) || new Set(); set.add(fn); this.listeners.set(type, set); }
  removeEventListener(type, fn) { this.listeners.get(type)?.delete(fn); }
  dispatch(type, event = {}) { for (const fn of this.listeners.get(type) || []) fn(event); }
}
class FakeMediaStream {
  constructor(tracks) { this.tracks = tracks; }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
  getTracks() { return this.tracks.slice(); }
}
class FakeTrack extends EventTargetMock {
  constructor() { super(); this.kind = 'audio'; this.readyState = 'live'; this.muted = false; }
}
class FakePeer {
  constructor() { this.connectionState = 'new'; this.iceConnectionState = 'new'; this.localDescription = null; this.remoteDescription = null; this.added = []; this.closed = false; }
  async setRemoteDescription(description) { this.remoteDescription = description; }
  async createAnswer() { return { type: 'answer', sdp: 'local-answer' }; }
  async setLocalDescription(description) { this.localDescription = { ...description, toJSON() { return { type: this.type, sdp: this.sdp }; } }; }
  async addIceCandidate(candidate) { this.added.push(candidate); }
  close() { this.closed = true; this.connectionState = 'closed'; }
}

const originalPeer = globalThis.RTCPeerConnection;
const originalStream = globalThis.MediaStream;
const peers = [];
globalThis.RTCPeerConnection = class extends FakePeer { constructor(config) { super(); this.config = config; peers.push(this); } };
globalThis.MediaStream = FakeMediaStream;

try {
  const target = new EventTargetMock();
  const outgoing = [];
  target.postMessage = (message, origin) => outgoing.push({ message, origin });
  const doc = new EventTargetMock();
  const states = [];
  let deliveredStream = null;
  let started = 0;
  let stopped = 0;
  const receiver = new YouTubeWebRtcReceiver({
    target,
    documentTarget: doc,
    origin: 'http://localhost:8000',
    onStart: async () => { started += 1; },
    onStream: async (stream) => { deliveredStream = stream; },
    onState: (state) => states.push(state),
    onStop: () => { stopped += 1; }
  });

  const sessionId = 'b'.repeat(48);
  doc.dispatch(YOUTUBE_WEBRTC_EVENT, {
    detail: JSON.stringify({ channel: YOUTUBE_WEBRTC_CHANNEL, type: 'START_SESSION', sessionId, title: 'Track', artist: 'Artist' })
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, 1);
  assert.ok(outgoing.some((entry) => entry.message.type === 'PAGE_READY'));
  assert.deepEqual(peers[0].config.iceServers, []);

  doc.dispatch(YOUTUBE_WEBRTC_EVENT, {
    detail: JSON.stringify({ channel: YOUTUBE_WEBRTC_CHANNEL, type: 'OFFER', sessionId, description: { type: 'offer', sdp: 'remote-offer' } })
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(outgoing.some((entry) => entry.message.type === 'ANSWER'));

  const track = new FakeTrack();
  peers[0].ontrack({ track, streams: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.ok(deliveredStream instanceof FakeMediaStream);
  assert.equal(deliveredStream.getAudioTracks().length, 1);
  assert.ok(outgoing.some((entry) => entry.message.type === 'MEDIA_READY'));

  doc.dispatch(YOUTUBE_WEBRTC_EVENT, {
    detail: JSON.stringify({ channel: YOUTUBE_WEBRTC_CHANNEL, type: 'STOP_SESSION', sessionId, message: 'stopped' })
  });
  assert.equal(stopped, 1);
  assert.equal(peers[0].closed, true);
  assert.ok(states.length > 0);
  receiver.destroy();
  console.log('1812 localhost page-side WebRTC receiver tests: PASS');
  console.log('- receiver answers the source offer and forwards a real audio track to the website');
  console.log('- ICE server list is empty: no external signaling/relay service is configured');
  console.log('- STOP closes the peer and releases the website audio source');
} finally {
  if (originalPeer === undefined) delete globalThis.RTCPeerConnection; else globalThis.RTCPeerConnection = originalPeer;
  if (originalStream === undefined) delete globalThis.MediaStream; else globalThis.MediaStream = originalStream;
}
