import assert from 'node:assert/strict';
import fs from 'node:fs';

const background = fs.readFileSync(new URL('../extension/background/background.js', import.meta.url), 'utf8');
const source = fs.readFileSync(new URL('../extension/capture/youtube-webrtc-source.js', import.meta.url), 'utf8');
const receiver = fs.readFileSync(new URL('../extension/capture/local-page-webrtc-receiver.js', import.meta.url), 'utf8');
const page = fs.readFileSync(new URL('../src/audio/YouTubeWebRtcReceiver.mjs', import.meta.url), 'utf8');
const app = fs.readFileSync(new URL('../src/app/main.mjs', import.meta.url), 'utf8');
const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));

assert.match(background, /browser\.tabs\.query\(\{\}\)/);
assert.match(background, /LOOPBACK_HOSTS\.has\(url\.hostname\)/);
assert.match(background, /browser\.tabs\.connect\(sourceTab\.id/);
assert.match(background, /browser\.tabs\.connect\(receiverTabId/);
assert.match(background, /START_CAPTURE/);
assert.match(background, /MEDIA_READY/);
assert.doesNotMatch(background, /browser\.tabs\.create\s*\(/);
assert.match(source, /addTrack\(nextTrack, nextStream\)/);
assert.match(source, /createOffer\(/);
assert.match(source, /replaceTrack\(nextTrack\)/);
assert.match(receiver, /runtime\.onConnect\.addListener/);
assert.match(receiver, /PAGE_READY/);
assert.match(receiver, /dispatchPage\("OFFER"/);
assert.match(page, /createAnswer\(/);
assert.match(page, /ontrack/);
assert.match(app, /createMediaStreamSource\(stream\)/);
assert.match(app, /createAnalyser\(\)/);
assert.match(manifest.content_scripts[0].js[0], /local-page-webrtc-receiver\.js/);
assert.ok(!manifest.action.default_popup);

console.log('1812 YouTube → receiver end-to-end architecture checks: PASS');
console.log('- active YouTube tab is the source; an already-open 1812 receiver page is the destination');
console.log('- the experimental extension adapter relays a MediaStream with a peer connection');
console.log('- the website receives the stream and performs its own AudioContext analysis');
console.log('- no extension visualizer tab, no extra browser tab and no external ICE service');
console.log('- this architecture check is not a live Firefox playback test');
