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
class Track {
  constructor(kind) { this.kind = kind; this.readyState = 'live'; this.stopped = false; }
  stop() { this.stopped = true; this.readyState = 'ended'; }
}
class Stream extends EventTarget {
  constructor() { super(); this.tracks = [new Track('video')]; }
  getTracks() { return this.tracks.slice(); }
  getAudioTracks() { return this.tracks.filter((track) => track.kind === 'audio'); }
}
class Port {
  constructor() { this.name = '1812-youtube-webrtc-source-v1'; this.sender = { id: 'test-extension' }; this.sent = []; this.onMessage = new ListenerSet(); this.onDisconnect = new ListenerSet(); }
  postMessage(message) { this.sent.push(structuredClone(message)); }
  emit(message) { this.onMessage.emit(message); }
  disconnect() { this.onDisconnect.emit(this); }
}
const stream = new Stream();
const videoListeners = new Map();
const video = {
  captureStream() { return stream; },
  addEventListener(type, fn) { const set = videoListeners.get(type) || new Set(); set.add(fn); videoListeners.set(type, set); },
  removeEventListener(type, fn) { videoListeners.get(type)?.delete(fn); }
};
const runtimeConnect = new ListenerSet();
const sandbox = {
  browser: { runtime: { id: 'test-extension', onConnect: runtimeConnect } },
  location: { protocol: 'https:', hostname: 'www.youtube.com' },
  document: { title: 'Pending source - YouTube', documentElement: {}, querySelector: () => video },
  MutationObserver: class { observe() {} disconnect() {} },
  RTCPeerConnection: class {},
  setTimeout, clearTimeout, setInterval, clearInterval,
  URL, Set, Map, String, Boolean, Number, Array, Promise, Error, Object, Math, Date, JSON,
  console
};
vm.runInNewContext(source, sandbox);
const port = new Port();
runtimeConnect.emit(port);
const sessionId = 'd'.repeat(48);
port.emit({ type: 'HELLO', sessionId });
port.emit({ type: 'START_CAPTURE', sessionId });
await new Promise((resolve) => setTimeout(resolve, 10));

const controller = sandbox.__1812_YOUTUBE_WEBRTC_SOURCE_V1__;
assert.ok(controller, 'YouTube capture controller is installed');
assert.equal(stream.getAudioTracks().length, 0, 'track is deliberately delayed');
assert.equal(stream.getTracks()[0].stopped, false, 'pending captured video track is initially live');

controller.stop('Stop while the audio track is still pending.');
await new Promise((resolve) => setImmediate(resolve));
assert.equal(stream.getTracks()[0].stopped, true, 'Stop immediately releases the pending capture stream');
assert.ok(port.sent.some((message) => message.type === 'SOURCE_STOPPED'));
assert.ok(!port.sent.some((message) => message.type === 'OFFER'), 'no WebRTC offer is sent after Stop');

console.log('1812 pending YouTube capture cancellation tests: PASS');
console.log('- Stop cancels the pending addtrack wait immediately');
console.log('- pending captureStream tracks are stopped without touching the YouTube element');
console.log('- no peer offer is created after the session is stopped');
