import assert from 'node:assert/strict';
import fs from 'node:fs';

const source = fs.readFileSync(new URL('../extension/capture/youtube-webrtc-source.js', import.meta.url), 'utf8');
const background = fs.readFileSync(new URL('../extension/background/background.js', import.meta.url), 'utf8');
const manifest = JSON.parse(fs.readFileSync(new URL('../extension/manifest.json', import.meta.url), 'utf8'));

assert.match(source, /\.captureStream\s*\(/, 'YouTube HTMLMediaElement captureStream is the media source');
assert.doesNotMatch(source, /mozCaptureStream/, 'legacy prefixed capture fallback is prohibited');
assert.doesNotMatch(source, /\.muted\s*=|\.volume\s*=|\.play\s*\(|\.pause\s*\(/, 'capture may not change YouTube playback controls');
assert.match(source, /replaceTrack\(/, 'next-track rebind must replace the sender track');
assert.match(source, /generation/, 'async capture/rebind operations are guarded against Stop races');
assert.match(source, /new RTCPeerConnection\(\{ iceServers: \[\] \}\)/, 'peer uses local host candidates only; no STUN/TURN service');
assert.doesNotMatch(background, /tabs\.create\s*\(/, 'extension must never open an extra tab');
assert.doesNotMatch(background, /tabs\.update\s*\(/, 'extension must never navigate the localhost tab');
assert.equal(manifest.action.default_popup, undefined, 'toolbar action is the Share Tab substitute, not a popup visualizer');
assert.equal(manifest.browser_specific_settings.gecko.strict_min_version, '149.0');
assert.ok(manifest.host_permissions.every((permission) => /localhost|127\.0\.0\.1/.test(permission)));
assert.ok(!manifest.permissions.includes('tabs'), 'loopback host permissions provide least-privilege tab URL access');

console.log('1812 YouTube playout safety tests: PASS');
console.log('- standard captureStream only; no legacy mute-prone fallback');
console.log('- no writes to media muted/volume/play/pause controls');
console.log('- track replacement preserves the source player; Stop invalidates pending capture work');
console.log('- toolbar action does not open or navigate tabs');
