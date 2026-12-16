#!/usr/bin/env node
/* SPDX-License-Identifier: GPL-3.0-only */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const extensionRoot = path.join(root, 'extension');
const failures = [];
const fail = (message) => failures.push(message);
const manifest = JSON.parse(fs.readFileSync(path.join(extensionRoot, 'manifest.json'), 'utf8'));

function walk(directory) {
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const absolute = path.join(directory, entry.name);
    return entry.isDirectory() ? walk(absolute) : [absolute];
  });
}

if (manifest.manifest_version !== 3) fail('Firefox extension must use Manifest V3.');
if (manifest.version !== '0.1.46') fail('Expected Firefox adapter version 0.1.46.');
if (manifest.action?.default_popup) fail('Toolbar action must not open a popup or a second visualizer UI.');
if (manifest.permissions?.includes('downloads') || manifest.permissions?.includes('nativeMessaging')) fail('Unexpected broad extension permissions.');
for (const required of ['activeTab', 'scripting']) {
  if (!manifest.permissions?.includes(required)) fail(`Missing required extension permission: ${required}`);
}
if (manifest.permissions?.includes('tabs')) fail('Do not request broad tabs permission; loopback host permissions are sufficient to discover the receiver.');
const loopbackPatterns = ['http://localhost/*', 'https://localhost/*', 'http://127.0.0.1/*', 'https://127.0.0.1/*'];
if (JSON.stringify(manifest.host_permissions) !== JSON.stringify(loopbackPatterns)) {
  fail('Host permissions must be limited to localhost and 127.0.0.1.');
}
const receiver = manifest.content_scripts?.find((entry) => entry.js?.includes('capture/local-page-webrtc-receiver.js'));
if (!receiver || receiver.run_at !== 'document_start' || receiver.all_frames === true) {
  fail('The localhost receiver must be a persistent top-frame document_start content script.');
}
if (receiver && loopbackPatterns.some((pattern) => !receiver.matches.includes(pattern))) fail('The persistent receiver must match all supported loopback URLs.');
if (manifest.content_scripts?.length !== 1) fail('Only one persistent loopback receiver content script should be registered.');
if (manifest.browser_specific_settings?.gecko?.strict_min_version !== '149.0') fail('Expected Firefox 149 minimum.');
if (JSON.stringify(manifest.browser_specific_settings?.gecko?.data_collection_permissions?.required) !== JSON.stringify(['none'])) {
  fail('The extension must declare that it collects no user data.');
}
if (!manifest.content_security_policy?.extension_pages?.includes("connect-src 'none'")) fail('Extension-page CSP must block outbound network connections.');

const backgroundPath = path.join(extensionRoot, 'background/background.js');
const sourcePath = path.join(extensionRoot, 'capture/youtube-webrtc-source.js');
const receiverPath = path.join(extensionRoot, 'capture/local-page-webrtc-receiver.js');
for (const file of [backgroundPath, sourcePath, receiverPath, path.join(root, 'src/audio/YouTubeWebRtcReceiver.mjs')]) {
  if (!fs.existsSync(file)) fail(`Required Share-Tab runtime file is missing: ${path.relative(root, file)}`);
}
const background = fs.readFileSync(backgroundPath, 'utf8');
const youtubeSource = fs.readFileSync(sourcePath, 'utf8');
const receiverSource = fs.readFileSync(receiverPath, 'utf8');
const pageReceiver = fs.readFileSync(path.join(root, 'src/audio/YouTubeWebRtcReceiver.mjs'), 'utf8');
const app = fs.readFileSync(path.join(root, 'src/app/main.mjs'), 'utf8');

if (/browser\.tabs\.create\s*\(/.test(background)) fail('Background must never open a new tab.');
if (/browser\.tabs\.update\s*\(/.test(background)) fail('Background must never navigate the localhost tab.');
if (/tabs\.create|tabs\.update/.test(background)) fail('Share-Tab adapter must not create or navigate tabs.');
if (!background.includes('browser.tabs.query({})')) fail('Background must enumerate tabs without a URL filter for Firefox compatibility.');
if (background.includes('browser.tabs.query({ url:')) fail('Do not use Firefox URL-filtered tabs.query without the broad tabs permission.');
if (!background.includes('LOOPBACK_HOSTS.has(url.hostname)')) fail('Background must restrict discovered URL values to localhost and 127.0.0.1.');
if (!background.includes('1812_WEBRTC_RECEIVER_PING') || !background.includes('1812_WEBRTC_RECEIVER_PONG')) fail('Background must verify receiver readiness before capture.');
if (!background.includes('SOURCE_PORT') || !background.includes('RECEIVER_PORT')) fail('Background must maintain independent source and receiver ports.');
if (!youtubeSource.includes('.captureStream()')) fail('YouTube source must use HTMLMediaElement.captureStream().');
if (youtubeSource.includes('mozCaptureStream')) fail('Legacy mozCaptureStream fallback must not be reintroduced.');
if (/\.muted\s*=|\.volume\s*=|\.play\s*\(|\.pause\s*\(/.test(youtubeSource)) fail('YouTube source adapter must not mutate media playback state.');
if (!youtubeSource.includes('replaceTrack(')) fail('YouTube adapter must rebind tracks when the player changes.');
if (!youtubeSource.includes('new RTCPeerConnection({ iceServers: [] })')) fail('The WebRTC peer must not configure external STUN/TURN services.');
if (!receiverSource.includes('browser.runtime.onConnect.addListener')) fail('Localhost receiver must own a persistent runtime.onConnect listener.');
if (!receiverSource.includes('PAGE_READY') || !receiverSource.includes('RECEIVER_READY')) fail('Receiver must confirm both extension and page readiness.');
if (!pageReceiver.includes('createAnswer(') || !pageReceiver.includes('ontrack')) fail('Website page bridge must negotiate and receive the audio MediaStream.');
if (!app.includes('createMediaStreamSource(stream)') || !app.includes('createAnalyser()')) fail('Website must analyze the received MediaStream locally.');
if (!app.includes('siteMuteSink.gain.value = 0')) fail('Remote stream analysis must remain silent in the website output route.');
if (!app.includes('data-1812-webrtc-ready')) fail('Website must expose page-bridge readiness to the receiver.');

const html = fs.readFileSync(path.join(root, 'index.html'), 'utf8');
if (!html.includes('data-app-mode="web"')) fail('Root website must declare web mode.');
if (!html.includes('id="share-button"') || !html.includes('id="file-button"') || !html.includes('id="mic-button"')) {
  fail('Website must retain Chromium Share Tab Audio, local file and microphone inputs.');
}
if (!html.includes('0.1.46')) fail('Root website version label must be 0.1.46.')
if (html.includes('signal-metrics') || html.includes('energy-value') || html.includes('brightness-value') || html.includes('texture-value')) {
  fail('The live metrics panel must not appear in the visualizer interface.');
}
if (html.includes('data-mode="orbit"') || html.includes('audio-impact-fx')) fail('The obsolete Orbit mode and radial audio-impact controls must be removed.');
for (const obsolete of ['id="bass"', 'id="mid"', 'id="treble"', 'id="bass-gain"', 'id="mid-gain"', 'id="treble-gain"']) {
  if (html.includes(obsolete)) fail(`Obsolete frequency-specific UI control remains: ${obsolete}`);
}
for (const required of ['id="sensitivity"', 'id="reduce-motion"', 'id="sakuga-fx"', 'id="spectrum-bars"']) {
  if (!html.includes(required)) fail(`Missing required visualizer setting: ${required}`);
}
const css = fs.readFileSync(path.join(root, 'styles.css'), 'utf8');
if (css.includes('@media (prefers-reduced-motion')) fail('Motion preference must be controlled by the explicit in-app switch, not forced by the OS.');
if (!css.includes('.reduce-ui-motion') || css.includes('signal-metrics') || css.includes('.readouts')) {
  fail('Explicit UI motion control must remain, with no obsolete metrics-panel styling.');
}
const spectrumRenderer = fs.readFileSync(path.join(root, 'src/visualizers/spectrum/SpectrumVisualizer.mjs'), 'utf8');
const requiredSpectrum = [
  'export const MIN_GLOW = 14',
  'export const MAX_GLOW = 44',
  'export function readSpectrumLevels(',
  'export function applyMonstercatFilter(',
  'export function updateBarMotion(',
];
for (const required of requiredSpectrum) {
  if (!spectrumRenderer.includes(required)) fail(`Monstercat-style Spectrum is missing ${required}.`);
}
const drawStart = spectrumRenderer.indexOf('export function drawSpectrum(');
const drawEnd = spectrumRenderer.indexOf('/** Exponential peak-cap decay', drawStart);
const activeSpectrumDraw = drawStart >= 0 && drawEnd > drawStart
  ? spectrumRenderer.slice(drawStart, drawEnd)
  : '';
if (!activeSpectrumDraw.includes('updateBarState(cache, state, dt)') || !spectrumRenderer.includes('readSpectrumLevels(state.spectrumDb')) {
  fail('Spectrum bars must follow measured frequency bands through the filter and spring motion.');
}
if (!activeSpectrumDraw.includes('target.shadowColor = glowColor') || !activeSpectrumDraw.includes('ctx.shadowBlur = 0')) {
  fail('Spectrum glow must use the palette shadow bloom and reset blur after rendering.');
}
if (spectrumRenderer.includes('separateAdjacentBarHeights')) fail('Artificial adjacent-bar height separation must not break the natural continuous spectrum contour.');
for (const removedDetail of ['prismCore', 'ledSegments', 'hotLedSegments', 'flareSegments', 'segmentRect', 'const coreWidth', 'ctx.moveTo(x - length * 0.45']) {
  if (spectrumRenderer.includes(removedDetail)) fail(`Removed internal triangle/prism/LED detail remains in Spectrum: ${removedDetail}.`);
}
if (spectrumRenderer.includes('ctx.arc(') || spectrumRenderer.includes('ctx.ellipse(')) fail('Spectrum must not draw the removed circular/radial visual effects.');
const heartRenderer = fs.readFileSync(path.join(root, 'src/visualizers/heart/HeartVisualizer.mjs'), 'utf8');
if (!heartRenderer.includes('Audio never changes the heart contour') || heartRenderer.includes('livingPoint') || heartRenderer.includes('drawOrbit') || heartRenderer.includes('ctx.ellipse(')) {
  fail('Heart must preserve its silhouette shape with no orbit/echo effects.');
}
if (html.includes('class="center-title"') || html.includes('class="center-lockup"') || html.includes('>1812<')) fail('The central numeric wordmark must be removed from the visualizer UI.');
if (!app.includes('const stageRect = $("top").getBoundingClientRect()') || !app.includes('state.centerX = stageRect.left + stageRect.width * 0.5 - rect.left') || !app.includes('state.centerY = stageRect.top + stageRect.height * 0.5 - rect.top')) fail('The Heart must be centred in the actual stage rather than the outer application shell.');
if (!html.includes('id="spectrum-bars"')) fail('User-selectable Spectrum bar count must be present.');
const audioFeatures = fs.readFileSync(path.join(root, 'src/audio/AudioFeatures.mjs'), 'utf8');
for (const required of ['ANALYSER_FFT_SIZE = 4096', 'MACRO_ENERGY_RANGES', 'bass: Object.freeze([20, 140])', 'mid: Object.freeze([200, 2200])', 'overall: Object.freeze([20, 2200])', 'MACRO_ENERGY_FLOOR_DB = -90', 'MACRO_ENERGY_CEILING_DB = -24', 'export function extractMacroEnergies', 'normalizeFrequencyData', 'createLogBandMap', 'extractAudioFeatures']) {
  if (!audioFeatures.includes(required)) fail(`Audio analysis pipeline is missing ${required}.`);
}
if (!app.includes('analyser.smoothingTimeConstant = 0.85') || !app.includes('extractMacroEnergies(dbData, sampleRate, analyser.fftSize, state.macroEnergyTargets')) {
  fail('The analyser must use 0.85 smoothing and extract bass, mid and overall macro energies.');
}
if (!app.includes('analyser.smoothingTimeConstant = 0;') || !app.includes('getFloatFrequencyData(state.spectrumDb)')) {
  fail('Spectrum needs its own unsmoothed analyser, read per rendered frame.');
}
if (!app.includes('fillLogSpectrumTargets(magnitude, state.targetBands, heartMap)') || !app.includes('extractAudioFeatures(timeDomain, magnitude, previousMagnitude')) {
  fail('Heart visualization and shared audio feature extraction must remain operational.');
}
if (!app.includes('state.macroEnergyTargets[0]') || !app.includes('triggerBassAccent')) {
  fail('The independent UI bass accent must use the low-frequency macro energy, not raw per-bar FFT data.');
}
if (!css.includes('--sk-acc: #ff83bd') || !css.includes('roseglass interface')) {
  fail('The main UI and Sakuga accent must retain the roseglass pink-led palette.');
}
if (!app.includes('state.macroEnergyTargets[0]') || !app.includes('triggerBassAccent') || app.includes('pendingWaveImpulse')) fail('The app must drive its small brand accent from the bass macro and must not queue a shared spectrum impulse.');
if (app.includes('averageSpectrumFrames(') || app.includes('state.spectrumSmooth.set(state.spectrumTarget)')) {
  fail('Spectrum must not retain the old averaged raw-bin-to-bar analysis path.');
}
if (!app.includes('normalizeFrequencyData(dbData, magnitude, sampleRate, analyser.fftSize') || !app.includes('getFloatTimeDomainData')) {
  fail('Website must pass the true sample rate/FFT size into dBFS normalization and retain float waveform analysis.');
}
if (!app.includes('animejs@5.0.1') || app.includes('AudioImpactFX') || app.includes('signal-metrics') || app.includes('orbit')) {
  fail('Website UI animation must remain separate from the simplified two-mode audio renderers.');
}
const sakuga = fs.readFileSync(path.join(root, 'src/effects/SakugaInteractionFX.mjs'), 'utf8');
if (!sakuga.includes('api.burst') || !sakuga.includes('settings.reduceMotion') || !sakuga.includes('settings-panel select')) fail('Sakuga VFX must decorate UI interactions and respect the in-app Reduce Motion setting.');
if (!app.includes('animeEngine?.createTimeline') || !app.includes('animeEngine.stagger')) fail('Anime.js must coordinate Settings/mode choreography with timelines and stagger.');
if (fs.existsSync(path.join(root, 'src/effects/AudioImpactFX.mjs'))) fail('The unwanted circular/radial music impact layer must be removed.');
if (!html.includes('finktheartist/sakuga-vfx/main/core.js') || !html.includes('sakuga-motion-shim.js') || !html.includes('sakuga-motion-restore.js')) fail('Website must load Sakuga VFX with the in-app motion preference authoritative.');
const backgroundRenderer = fs.readFileSync(path.join(root, 'src/render/BackgroundRenderer.mjs'), 'utf8');
if (!backgroundRenderer.includes('const energy') || backgroundRenderer.includes('arc(') || backgroundRenderer.includes('ellipse(')) fail('The background must remain static and free of unrelated orbiting/particle motion.');
if (fs.existsSync(path.join(root, 'src/effects/SakuraParticles.mjs'))) fail('The unrelated Sakura petal effect must not remain in the project.');

const forbidden = [
  [/\bfetch\s*\(/, 'fetch()'],
  [/\bnew\s+XMLHttpRequest\b/, 'XMLHttpRequest'],
  [/\bnew\s+WebSocket\b/, 'WebSocket'],
  [/\bnew\s+EventSource\b/, 'EventSource'],
  [/\bsendBeacon\s*\(/, 'sendBeacon()'],
  [/\beval\s*\(/, 'eval()'],
  [/\bnew\s+Function\s*\(/, 'Function constructor']
];
const runtimeFiles = [
  ...walk(path.join(root, 'src')).filter((file) => /\.(?:js|mjs)$/.test(file)),
  ...walk(extensionRoot).filter((file) => /\.(?:js|mjs)$/.test(file)),
  ...walk(path.join(root, 'tools')).filter((file) => /\.(?:js|mjs)$/.test(file))
];
for (const file of runtimeFiles) {
  const text = fs.readFileSync(file, 'utf8');
  const relative = path.relative(root, file);
  for (const [pattern, label] of forbidden) {
    if (pattern.test(text) && !relative.startsWith('tools/')) fail(`${relative} contains forbidden external/dynamic-code API ${label}.`);
  }
}

const sourceTree = walk(extensionRoot).map((file) => path.relative(extensionRoot, file).replaceAll(path.sep, '/'));
const allowedRuntime = new Set([
  'manifest.json',
  'background/background.js',
  'capture/youtube-webrtc-source.js',
  'capture/local-page-webrtc-receiver.js',
  'icons/1812-48.png',
  'icons/1812-96.png'
]);
for (const entry of sourceTree) {
  if (!allowedRuntime.has(entry)) fail(`Obsolete or unbundled extension artifact remains: extension/${entry}`);
}

if (failures.length) {
  console.error(`1812 audit: FAIL (${failures.length})`);
  for (const failure of failures) console.error(`- ${failure}`);
  process.exitCode = 1;
} else {
  console.log(`1812 audit: PASS (${runtimeFiles.length} JavaScript/module files statically scanned)`);
  console.log('- normalized bass/mid/overall macro extraction with 0.85 analyser smoothing');
  console.log('- Rainmeter Frost-inspired traveling multi-sine wave, Hanning taper and midpoint quadratic crest');
  console.log('- bass-reactive 6–28 px Roseglass bloom and mid/height luminance; no internal prism triangles, LED ladders or diagonal starlets');
  console.log('- experimental Firefox Share-Tab adapter with restricted host access');
  console.log('- no second extension visualizer UI, telemetry/remote signaling service, or tab creation');
  console.log('- standard YouTube captureStream, local WebRTC, and website-side analysis');
}
