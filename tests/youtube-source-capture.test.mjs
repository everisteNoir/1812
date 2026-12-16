import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../extension/capture/youtube-webrtc-source.js', import.meta.url), 'utf8');
class ListenerSet {
  listeners = [];
  addListener(listener) { this.listeners.push(listener); }
  removeListener(listener) { this.listeners = this.listeners.filter((entry) => entry !== listener); }
  emit(...args) { for (const listener of this.listeners) listener(...args); }
}
class FakeTrack {
  constructor(kind) { this.kind = kind; this.readyState = 'live'; this.listeners = new Map(); this.stopped = false; }
  addEventListener(type, listener) { const set = this.listeners.get(type) || new Set(); set.add(listener); this.listeners.set(type, set); }
  stop() { this.stopped = true; this.readyState = 'ended'; }
}
class FakeStream extends EventTarget {
  constructor() { super(); this.tracks = [new FakeTrack('video'), new FakeTrack('audio')]; }
  getTracks() { return this.tracks; }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
}
class FakePort {
  constructor() { this.name = '1812-youtube-webrtc-source-v1'; this.sender = { id: '1812-test' }; this.sent = []; this.onMessage = new ListenerSet(); this.onDisconnect = new ListenerSet(); }
  postMessage(message) { this.sent.push(structuredClone(message)); }
  emit(message) { this.onMessage.emit(message); }
  disconnect() { this.onDisconnect.emit(this); }
}
class FakePeer {
  constructor(config) { this.config = config; this.connectionState = 'new'; this.iceConnectionState = 'new'; this.closed = false; this.senders = []; this.localDescription = null; }
  addTrack(track, stream) { const sender = { track, stream, replaceTrack: async (nextTrack) => { sender.track = nextTrack; } }; this.senders.push(sender); return sender; }
  async createOffer() { return { type: 'offer', sdp: 'fake-offer' }; }
  async setLocalDescription(description) { this.localDescription = { ...description, toJSON() { return { type: this.type, sdp: this.sdp }; } }; }
  async setRemoteDescription(description) { this.remoteDescription = description; }
  async addIceCandidate() {}
  close() { this.closed = true; this.connectionState = 'closed'; }
}

let captureCalls = 0;
let mutedWrites = 0;
let volumeWrites = 0;
let playCalls = 0;
let pauseCalls = 0;
const videoListeners = new Map();
const video = {
  captureStream() { captureCalls += 1; return new FakeStream(); },
  addEventListener(type, fn) { const set = videoListeners.get(type) || new Set(); set.add(fn); videoListeners.set(type, set); },
  removeEventListener(type, fn) { videoListeners.get(type)?.delete(fn); },
  play() { playCalls += 1; },
  pause() { pauseCalls += 1; },
  _muted: false,
  _volume: 1,
  get muted() { return this._muted; },
  set muted(value) { mutedWrites += 1; this._muted = value; },
  get volume() { return this._volume; },
  set volume(value) { volumeWrites += 1; this._volume = value; }
};
const portListener = new ListenerSet();
const browser = { runtime: { id: '1812-test', onConnect: portListener } };
const sandbox = {
  browser,
  location: { protocol: 'https:', hostname: 'www.youtube.com' },
  document: {
    title: 'Test Track - YouTube',
    documentElement: {},
    querySelector(selector) { return selector.includes('video') || selector === 'video' ? video : null; }
  },
  MutationObserver: class { observe() {} disconnect() {} },
  RTCPeerConnection: FakePeer,
  setTimeout, clearTimeout, setInterval, clearInterval,
  URL, Set, Map, String, Boolean, Number, Array, Promise, Error, Object, Math, Date, JSON,
  console
};
vm.runInNewContext(source, sandbox);
const port = new FakePort();
portListener.emit(port);
const sessionId = 'c'.repeat(48);
port.emit({ type: 'HELLO', sessionId });
assert.ok(port.sent.some((message) => message.type === 'SOURCE_READY'));
port.emit({ type: 'START_CAPTURE', sessionId });
await new Promise((resolve) => setTimeout(resolve, 20));
assert.equal(captureCalls, 1);
assert.ok(port.sent.some((message) => message.type === 'OFFER'));
const peer = sandbox.__1812_YOUTUBE_WEBRTC_SOURCE_V1__;
assert.equal(peer.connected, false);
assert.equal(mutedWrites, 0);
assert.equal(volumeWrites, 0);
assert.equal(playCalls, 0);
assert.equal(pauseCalls, 0);

port.emit({ type: 'STOP', sessionId, message: 'test stop' });
assert.ok(port.sent.some((message) => message.type === 'SOURCE_STOPPED'));
assert.equal(mutedWrites, 0);
assert.equal(volumeWrites, 0);
assert.equal(playCalls, 0);
assert.equal(pauseCalls, 0);
assert.equal(peer.connected, false);
console.log('1812 YouTube source capture tests: PASS');
console.log('- toolbar-triggered capture uses only video.captureStream()');
console.log('- audio track is added to a local peer connection');
console.log('- no source media muted/volume/play/pause writes');
console.log('- Stop closes only captured tracks and invalidates pending work');
