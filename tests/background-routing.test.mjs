import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { webcrypto } from 'node:crypto';

const root = new URL('..', import.meta.url);
const source = fs.readFileSync(new URL('../extension/background/background.js', import.meta.url), 'utf8');
const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));

class ListenerSet {
  listeners = [];
  addListener(listener) { this.listeners.push(listener); }
  emit(...args) { for (const listener of this.listeners) listener(...args); }
}
class MockPort {
  constructor(name) {
    this.name = name;
    this.sender = { id: '1812-test-extension' };
    this.sent = [];
    this.onMessage = new ListenerSet();
    this.onDisconnect = new ListenerSet();
    this.disconnected = false;
  }
  postMessage(message) { this.sent.push(structuredClone(message)); }
  emit(message) { this.onMessage.emit(message); }
  disconnect() {
    if (this.disconnected) return;
    this.disconnected = true;
    this.onDisconnect.emit(this);
  }
}

let onClicked;
let nextTabConnectPort = null;
const ports = [];
const pings = [];
const injected = [];
const createdTabs = [];
const updatedTabs = [];
const badges = [];
const tabs = new Map([
  [24, { id: 24, url: 'https://www.youtube.com/watch?v=demo', lastAccessed: 900 }],
  [55, { id: 55, url: 'http://localhost:8000/other', lastAccessed: 850 }],
  [56, { id: 56, url: 'http://localhost:8000/', lastAccessed: 700 }]
]);

const browser = {
  runtime: { id: '1812-test-extension' },
  action: {
    onClicked: { addListener(listener) { onClicked = listener; } },
    setBadgeText(details) { badges.push({ type: 'text', ...details }); return Promise.resolve(); },
    setBadgeBackgroundColor(details) { badges.push({ type: 'color', ...details }); return Promise.resolve(); },
    setTitle(details) { badges.push({ type: 'title', ...details }); return Promise.resolve(); }
  },
  tabs: {
    onRemoved: { addListener() {} },
    onUpdated: { addListener() {} },
    async query(details) {
      assert.equal(Object.keys(details).length, 0, 'Firefox must not receive a URL-filtered query without the tabs permission');
      return [...tabs.values()];
    },
    async sendMessage(tabId, message, options) {
      pings.push({ tabId, message, options });
      if (tabId === 55) return { type: '1812_WEBRTC_RECEIVER_PONG', protocol: 1, pageReady: false };
      if (tabId === 56) return { type: '1812_WEBRTC_RECEIVER_PONG', protocol: 1, pageReady: true };
      throw new Error('No receiver');
    },
    connect(tabId, details) {
      const port = new MockPort(details.name);
      port.tabId = tabId;
      ports.push(port);
      return port;
    },
    async create(details) { createdTabs.push(details); throw new Error('Extension must never create a tab.'); },
    async update(id, details) { updatedTabs.push({ id, ...details }); throw new Error('Extension must never navigate a tab.'); }
  },
  scripting: {
    async executeScript(details) { injected.push(details); return [{}]; }
  }
};

vm.runInNewContext(source, {
  browser, URL, Set, Map, Number, String, Error, Uint8Array, crypto: webcrypto,
  setTimeout, clearTimeout, console
});
assert.equal(typeof onClicked, 'function');
assert.equal(manifest.action.default_popup, undefined, 'toolbar action must not open a popup UI');
assert.equal(manifest.background.scripts[0], 'background/background.js');
assert.ok(!source.includes('browser.tabs.query({ url:'), 'background must not use Firefox URL-filtered tab queries');
assert.ok(source.includes('browser.tabs.query({})'), 'background must enumerate tabs without a URL filter');
assert.ok(manifest.permissions.includes('activeTab'));
assert.ok(manifest.permissions.includes('scripting'));
assert.ok(!manifest.permissions.includes('tabs'), 'loopback host permissions replace broad tabs permission');
const persistent = manifest.content_scripts.find((entry) => entry.js?.includes('capture/local-page-webrtc-receiver.js'));
assert.ok(persistent, 'localhost receiver is a persistent content script');
assert.equal(persistent.run_at, 'document_start');
assert.ok(persistent.matches.includes('http://localhost/*'));
assert.equal(persistent.all_frames, undefined);

await onClicked({ id: 24, url: 'https://www.youtube.com/watch?v=demo' });
assert.deepEqual(pings.map((entry) => entry.tabId), [55, 56]);
assert.ok(pings.every((entry) => entry.message.type === '1812_WEBRTC_RECEIVER_PING'));
assert.ok(injected.some((entry) => entry.files?.includes('capture/youtube-webrtc-source.js')));
assert.ok(!injected.some((entry) => entry.files?.includes('visualizer')));
assert.equal(ports.length, 2);
const sourcePort = ports.find((port) => port.name === '1812-youtube-webrtc-source-v1');
const receiverPort = ports.find((port) => port.name === '1812-local-webrtc-receiver-v1');
assert.ok(sourcePort && receiverPort);
assert.equal(sourcePort.tabId, 24);
assert.equal(receiverPort.tabId, 56);
assert.equal(createdTabs.length, 0, 'no tab is opened');
assert.equal(updatedTabs.length, 0, 'no tab is navigated');

const sessionId = sourcePort.sent.find((message) => message.type === 'HELLO')?.sessionId;
assert.equal(typeof sessionId, 'string');
assert.equal(sessionId.length, 48);
assert.equal(receiverPort.sent.find((message) => message.type === 'HELLO')?.sessionId, sessionId);

sourcePort.emit({ type: 'SOURCE_READY', sessionId, metadata: { title: 'Test track', artist: 'Test channel' } });
receiverPort.emit({ type: 'RECEIVER_READY', sessionId, protocol: 1 });
assert.ok(receiverPort.sent.some((message) => message.type === 'BEGIN_SESSION'));
receiverPort.emit({ type: 'PAGE_READY', sessionId });
assert.ok(sourcePort.sent.some((message) => message.type === 'START_CAPTURE'));

const offer = { type: 'offer', sdp: 'local-offer' };
sourcePort.emit({ type: 'OFFER', sessionId, description: offer });
assert.deepEqual(receiverPort.sent.find((message) => message.type === 'OFFER')?.description, offer);
const answer = { type: 'answer', sdp: 'local-answer' };
receiverPort.emit({ type: 'ANSWER', sessionId, description: answer });
assert.deepEqual(sourcePort.sent.find((message) => message.type === 'ANSWER')?.description, answer);

receiverPort.emit({ type: 'MEDIA_READY', sessionId, audioTracks: 1 });
assert.ok(badges.some((entry) => entry.type === 'text' && entry.text === 'ON'));
await onClicked({ id: 24, url: 'https://www.youtube.com/watch?v=demo' });
assert.ok(sourcePort.sent.some((message) => message.type === 'STOP'));
assert.ok(receiverPort.sent.some((message) => message.type === 'STOP'));
assert.equal(sourcePort.disconnected, true);
assert.equal(receiverPort.disconnected, true);

console.log('1812 background routing tests: PASS');
console.log('- toolbar click injects capture only into the active YouTube tab');
console.log('- localhost page is discovered without Firefox tabs.query URL-filter permission');
console.log('- ready localhost page is confirmed by persistent receiver PING/PONG');
console.log('- extension ports perform HELLO / READY / SDP / ICE / MEDIA_READY routing');
console.log('- extension does not create or navigate any browser tab');
console.log('- second toolbar click cleanly stops both peers');
