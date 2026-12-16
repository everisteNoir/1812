import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

const source = fs.readFileSync(new URL('../extension/capture/local-page-webrtc-receiver.js', import.meta.url), 'utf8');
class ListenerSet {
  listeners = [];
  addListener(listener) { this.listeners.push(listener); }
  removeListener(listener) { this.listeners = this.listeners.filter((entry) => entry !== listener); }
  emit(...args) { for (const listener of this.listeners) listener(...args); }
}
class MockPort {
  constructor() {
    this.name = '1812-local-webrtc-receiver-v1';
    this.sender = { id: '1812-test' };
    this.sent = [];
    this.onMessage = new ListenerSet();
    this.onDisconnect = new ListenerSet();
  }
  postMessage(message) { this.sent.push(structuredClone(message)); }
  emit(message) { this.onMessage.emit(message); }
  disconnect() { this.onDisconnect.emit(this); }
}
class MockCustomEvent {
  constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
}

const runtimeConnect = new ListenerSet();
const runtimeMessage = new ListenerSet();
const windowListeners = new Map();
const pageEvents = [];
const document = {
  body: { dataset: { appMode: 'web' } },
  documentElement: { getAttribute: (name) => name === 'data-1812-webrtc-ready' ? 'true' : null },
  getElementById: (id) => id === 'visualizer' ? {} : null,
  dispatchEvent(event) { pageEvents.push({ type: event.type, message: JSON.parse(event.detail) }); }
};
const window = {
  addEventListener(type, fn) { const set = windowListeners.get(type) || new Set(); set.add(fn); windowListeners.set(type, set); },
  removeEventListener(type, fn) { windowListeners.get(type)?.delete(fn); },
  emit(type, event) { for (const fn of windowListeners.get(type) || []) fn(event); }
};
const browser = { runtime: { id: '1812-test', onConnect: runtimeConnect, onMessage: runtimeMessage } };
const location = { origin: 'http://localhost:8000', href: 'http://localhost:8000/' };
vm.runInNewContext(source, { browser, document, window, location, CustomEvent: MockCustomEvent, setTimeout, clearTimeout, JSON, String, Number, Boolean });

const ping = runtimeMessage.listeners[0];
assert.ok(ping);
assert.deepEqual(ping({ type: '1812_WEBRTC_RECEIVER_PING', protocol: 1 }, { id: 'other-extension' }), undefined);
assert.equal(JSON.stringify(ping({ type: '1812_WEBRTC_RECEIVER_PING', protocol: 1 }, { id: '1812-test' })), JSON.stringify({
  type: '1812_WEBRTC_RECEIVER_PONG', protocol: 1, pageReady: true, href: location.href
}));

const port = new MockPort();
runtimeConnect.emit(port);
const sessionId = 'a'.repeat(48);
port.emit({ type: 'HELLO', sessionId });
assert.ok(port.sent.some((message) => message.type === 'RECEIVER_READY' && message.sessionId === sessionId));
port.emit({ type: 'BEGIN_SESSION', sessionId, title: 'Track', artist: 'Artist' });
assert.ok(pageEvents.some((entry) => entry.message.type === 'START_SESSION' && entry.message.title === 'Track'));

window.emit('message', {
  origin: location.origin,
  data: { channel: '__1812_WEBRTC_PAGE_BRIDGE_V1__', sessionId, type: 'PAGE_READY' }
});
assert.ok(port.sent.some((message) => message.type === 'PAGE_READY'));
port.emit({ type: 'OFFER', sessionId, description: { type: 'offer', sdp: 'offer' } });
assert.ok(pageEvents.some((entry) => entry.message.type === 'OFFER'));
port.emit({ type: 'ICE_CANDIDATE', sessionId, candidate: { candidate: 'candidate:local' } });
assert.ok(pageEvents.some((entry) => entry.message.type === 'ICE_CANDIDATE'));

window.emit('message', {
  origin: location.origin,
  data: { channel: '__1812_WEBRTC_PAGE_BRIDGE_V1__', sessionId, type: 'ANSWER', description: { type: 'answer', sdp: 'answer' } }
});
window.emit('message', {
  origin: 'https://attacker.invalid',
  data: { channel: '__1812_WEBRTC_PAGE_BRIDGE_V1__', sessionId, type: 'ANSWER', description: { type: 'answer', sdp: 'bad' } }
});
assert.equal(port.sent.filter((message) => message.type === 'ANSWER').length, 1);

port.emit({ type: 'STOP', sessionId, message: 'test stop' });
assert.ok(pageEvents.some((entry) => entry.message.type === 'STOP_SESSION'));
console.log('1812 persistent localhost WebRTC receiver tests: PASS');
console.log('- PING/PONG verifies the existing 1812 page only');
console.log('- persistent extension Port forwards WebRTC signaling');
console.log('- page replies are restricted by same-origin, channel and session ID');
console.log('- STOP is delivered to the website page bridge');
